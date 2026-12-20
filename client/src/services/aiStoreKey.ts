import { AI_STORE_KEY_SETTING, parseAiStoreKeyValue, type AiStoreKeyValue } from '@shared/ai/aiStoreKey.js';
import { arrayBufferToBase64, base64ToArrayBuffer } from '@shared/crypto/encoding.js';
import type { AiKeyMoveResult, Sam } from '@chronicles/sam';
import { settings as settingsApi } from './api.js';
import { isSealed, openSetting, sealSetting, type DecryptBytes, type EncryptBytes } from './settingCipher.js';

/*
 * The AI data key on this device (shared/src/ai/aiStoreKey.ts): the key the assistant's AI store
 * is sealed with, in place of the master key, so a password change that re-encrypts the journal
 * only has to seal this one key again (the re-encryption's settings phase does, with every other
 * sealed setting).
 *  - Kept in the sealed setting `aiStoreKey`, opened with the master key (the encryption
 *    context's decryptBytes: the master key never leaves it). Imported as a non-extractable
 *    AES-GCM key and held in memory for this session only; dropped with everything else
 *    decrypted when the session ends (`dropAiStoreKey`, from EncryptionContext's
 *    dropDecryptedState). Its bytes are zeroed once imported.
 *  - Made at most once per account: generated here and saved only if the account has none
 *    (`settings.createOnce`, the server's onlyIfAbsent under the account's lock). A device that
 *    finds one already there (made by another device a moment before) opens and uses that one.
 *    Two calls at once in one tab share one read or creation.
 *  - A key that is stored but doesn't open is never replaced: a new one would leave everything
 *    sealed with it unreadable. Opening the store fails instead.
 *  - `moved` says the records from before the key have all been moved to it (Sam's moveToAiKey,
 *    run once in the background after unlock while Extended is on, `runAiKeyMoveOnce`, and at the
 *    start of a re-encryption, services/aiKeyMove.ts).
 */

/** The master key's cipher, as the encryption context gives it. */
export interface MasterCipher { encryptBytes: EncryptBytes; decryptBytes: DecryptBytes }

/** The AI data key, imported, and whether the move to it is done. */
export interface AiStoreKey { key: CryptoKey; moved: boolean }

/** A stored value opened with the first of `openers` that opens it (a re-encryption has two master keys). */
async function openStoredValue(stored: unknown, openers: DecryptBytes[]): Promise<AiStoreKeyValue> {
  if (!isSealed(stored) || stored.v !== 2) throw new Error('The assistant’s data key isn’t stored sealed.');
  let failure: unknown = null;
  for (const decrypt of openers) {
    try {
      const value = parseAiStoreKeyValue(await openSetting(AI_STORE_KEY_SETTING, stored, decrypt));
      if (value) return value;
      failure = new Error('The assistant’s data key setting doesn’t hold a key.');
    } catch (error) {
      failure = error;
    }
  }
  throw failure instanceof Error ? failure : new Error('The assistant’s data key couldn’t be opened.');
}

/** The stored key's value, or null when the account has none. Throws when one is stored but doesn't open. */
export async function readAiStoreKeyValue(openers: DecryptBytes[]): Promise<AiStoreKeyValue | null> {
  const rows = await settingsApi.getSome([AI_STORE_KEY_SETTING]);
  const row = rows.find(candidate => candidate.key === AI_STORE_KEY_SETTING);
  return row ? openStoredValue(row.value, openers) : null;
}

/** The key for use: non-extractable, AES-GCM, encrypt and decrypt only. The bytes read are zeroed. */
export async function importAiStoreKey(value: AiStoreKeyValue): Promise<CryptoKey> {
  const raw = new Uint8Array(base64ToArrayBuffer(value.key));
  try {
    return await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally {
    raw.fill(0);
  }
}

/**
 * The account's key: the stored one, or a new one made now and saved only if there is still none (sealed with
 * `seal`, the master key). When another device saved one first, that one is answered.
 */
export async function obtainAiStoreKeyValue(seal: EncryptBytes, openers: DecryptBytes[]): Promise<AiStoreKeyValue> {
  const existing = await readAiStoreKeyValue(openers);
  if (existing) return existing;
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const value: AiStoreKeyValue = { v: 1, key: arrayBufferToBase64(raw.buffer as ArrayBuffer), moved: false };
  raw.fill(0);
  const { created, setting } = await settingsApi.createOnce(AI_STORE_KEY_SETTING, await sealSetting(AI_STORE_KEY_SETTING, value, seal));
  return created ? value : openStoredValue(setting.value, openers);
}

/** Notes the move done in the stored setting (the same key, `moved` set), sealed with `seal`. */
export async function markAiStoreKeyMoved(seal: EncryptBytes, openers: DecryptBytes[]): Promise<void> {
  const value = await readAiStoreKeyValue(openers);
  if (!value) throw new Error('There is no data key for the assistant to note the move on.');
  if (value.moved) return;
  await settingsApi.upsert(AI_STORE_KEY_SETTING, await sealSetting(AI_STORE_KEY_SETTING, { ...value, moved: true }, seal));
}

// ---- This session's key ----

/** Counts sessions ended: a read still on its way from before isn't kept. */
let generation = 0;
let held: AiStoreKey | null = null;
/** Read and found none (asked again with `fresh`, or once one is made). */
let knownAbsent = false;
let pending: { promise: Promise<AiStoreKey | null>; create: boolean } | null = null;

/**
 * This session's AI data key, read once and held. `create`: made if the account has none (sealing needs one).
 * `fresh`: when none was found before, look again (another device may have made one since).
 */
export function sessionAiStoreKey(cipher: MasterCipher, options: { create: boolean; fresh?: boolean }): Promise<AiStoreKey | null> {
  if (held) return Promise.resolve(held);
  if (!options.create && knownAbsent && !options.fresh) return Promise.resolve(null);
  if (pending && (pending.create || !options.create)) return pending.promise;
  const at = generation;
  const promise = (async (): Promise<AiStoreKey | null> => {
    const value = options.create
      ? await obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes])
      : await readAiStoreKeyValue([cipher.decryptBytes]);
    if (at !== generation) throw new Error('The session ended.');
    if (!value) {
      knownAbsent = true;
      return null;
    }
    const key: AiStoreKey = { key: await importAiStoreKey(value), moved: value.moved };
    if (at !== generation) throw new Error('The session ended.');
    held = key;
    knownAbsent = false;
    return key;
  })();
  const entry = { promise, create: options.create };
  pending = entry;
  const clear = () => { if (pending === entry) pending = null; };
  promise.then(clear, clear);
  return promise;
}

/** The session ended (sign-out, idle, a re-encryption under way): the key and anything read of it go. */
export function dropAiStoreKey(): void {
  generation++;
  held = null;
  knownAbsent = false;
  pending = null;
}

/**
 * The move to the AI data key, once: after unlock while Extended is on (AssistantSync), in the background. Makes the
 * key if the account has none yet, moves what is still under the master key (sam.moveToAiKey), and notes it done
 * when everything moved. Nothing when the move is already done. One tab at a time (a Web Lock; a tab finding it taken
 * leaves it to that one). A failure is the caller's to report quietly: the next unlock tries again.
 */
export async function runAiKeyMoveOnce(sam: Sam, cipher: MasterCipher): Promise<AiKeyMoveResult | null> {
  const work = async (): Promise<AiKeyMoveResult | null> => {
    const key = await sessionAiStoreKey(cipher, { create: true });
    if (!key || key.moved) return null;
    const result = await sam.moveToAiKey();
    if (result.complete) {
      await markAiStoreKeyMoved(cipher.encryptBytes, [cipher.decryptBytes]);
      if (held === key) held = { ...key, moved: true };
    }
    return result;
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) return work();
  return locks.request('chronicles-ai-key-move', { ifAvailable: true }, lock => (lock ? work() : null)) as Promise<AiKeyMoveResult | null>;
}
