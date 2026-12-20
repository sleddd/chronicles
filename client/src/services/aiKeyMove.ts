import { moveToAiKey, type AiKeyMoveProgress, type StoreHost } from '@chronicles/sam';
import { AI_STORE_KEY_SETTING } from '@shared/ai/aiStoreKey.js';
import { ASSISTANT_SETTING_KEY, parseAssistantSettings } from '@shared/ai/assistant.js';
import { arrayBufferToBase64 } from '@shared/crypto/encoding.js';
import { encryptionService } from '@shared/crypto/encryptionService.js';
import { aiStore as aiStoreApi, auth as authApi, settings as settingsApi } from './api.js';
import { importAiStoreKey, obtainAiStoreKeyValue } from './aiStoreKey.js';
import { aiRecordSealing, chroniclesRequester } from './samHost.js';
import { openSetting, sealSetting, type DecryptBytes, type EncryptBytes } from './settingCipher.js';

/*
 * The assistant's AI store at the start of a re-encryption (services/rekey.ts, its 'assistant' phase), loaded only
 * then (it brings Sam with it). The store has to be under the AI data key before anything moves to the new master
 * key: a record still under the old master key would be lost with it. So, with both master keys in hand:
 *  - no store (never made, or deleted): nothing to do;
 *  - the AI data key read (opened with the new master key or the old), or made now if the account has none yet
 *    (sealed with the new master key; another device's, if it made one first);
 *  - a store switched off with its data kept is switched on for the move and off again afterwards — and so is one
 *    left on while Extended is off in the person's settings (a move cut short here before) — so nothing is lost
 *    and nothing is left on that they turned off;
 *  - Sam's moveToAiKey over a host of just the store: requests to this app's AI routes (each write after the job's
 *    guard, so only the browser holding the job writes), sealing with the AI data key, opening with it, else with
 *    the new master key, else the old. Every record and turn is a request of its own, counted by the server's
 *    per-account limit like any other: a request refused for that (429) waits and is sent again (the app is shut
 *    meanwhile, so nothing else needs the allowance), rather than stopping the job;
 *  - every record moved: the key's setting notes it (sealed with the new master key; the settings phase then leaves
 *    it alone). The move is run whenever the store is on, done or not: it leaves what is already under the AI data
 *    key as it is, and so catches anything an older version of the app wrote with the master key since.
 * Anything short of that throws, and the re-encryption stops before anything else is touched.
 */

export interface AiStoreRekeyDeps {
  newKey: CryptoKey;
  oldKey: CryptoKey;
  /** The account's user id (the associated data's account) */
  accountUserId: string | null;
  /** The store as the server answered just before (GET /api/ai/enable) */
  status: { enabled: boolean; exists?: boolean };
  /** Before every write: throws when this browser no longer holds the re-encryption */
  guard: () => Promise<void>;
  onProgress?: (progress: AiKeyMoveProgress) => void;
  /** Tests: the AI store's requests */
  fetchFn?: typeof fetch;
  origin?: string;
  /** Tests: the wait before a request the server's rate limit refused is sent again */
  rateLimitWaitMs?: number;
}

/** A request refused by the server's rate limit (its window is 15 minutes) waits this long, this many times at most */
const RATE_LIMIT_WAIT_MS = 30_000;
const RATE_LIMIT_TRIES = 40;

const utf8 = new TextEncoder();

/** Opens with the first master key that does (the new one, then the old) */
const openWithEither = (keys: CryptoKey[]): DecryptBytes => async (ciphertext, iv, aad) => {
  let refusal: unknown = null;
  for (const key of keys) {
    try { return await encryptionService.decryptFile(key, ciphertext, iv, aad); } catch (error) { refusal = error; }
  }
  throw refusal;
};

/** Whether the person's assistant settings say Extended is off (unknown — none opens, none saved — counts as not off) */
async function extendedOffInSettings(openers: DecryptBytes[]): Promise<boolean> {
  const row = (await settingsApi.getSome([ASSISTANT_SETTING_KEY])).find(candidate => candidate.key === ASSISTANT_SETTING_KEY);
  if (!row) return false;
  for (const decrypt of openers) {
    try {
      return parseAssistantSettings(await openSetting(ASSISTANT_SETTING_KEY, row.value as never, decrypt)).mode !== 'extended';
    } catch { /* the other key */ }
  }
  return false;
}

export async function moveAiStoreForRekey(deps: AiStoreRekeyDeps): Promise<void> {
  const { status } = deps;
  // No store: nothing of the assistant's is sealed at all
  if (!status.enabled && status.exists !== true) return;
  // (Not known yet when a re-encryption resumes at sign-in: asked of the server)
  const accountUserId = deps.accountUserId ?? (await authApi.me()).user.userId;
  if (!accountUserId) throw new Error('The account’s id isn’t known yet.');
  const sealWithNew: EncryptBytes = (data, aad) => encryptionService.encryptFile(deps.newKey, data, aad);
  const openers: DecryptBytes[] = [
    (ciphertext, iv, aad) => encryptionService.decryptFile(deps.newKey, ciphertext, iv, aad),
    (ciphertext, iv, aad) => encryptionService.decryptFile(deps.oldKey, ciphertext, iv, aad),
  ];

  await deps.guard();
  const value = await obtainAiStoreKeyValue(sealWithNew, openers);
  const aiKey = await importAiStoreKey(value);

  const switchedOnHere = !status.enabled;
  if (switchedOnHere) {
    await deps.guard();
    await aiStoreApi.enable();
  }
  try {
    const send = deps.fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    const origin = deps.origin ?? (typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    const request = chroniclesRequester(send, origin);
    let lastProgress: AiKeyMoveProgress = { done: 0, total: 0 };
    const host: StoreHost = {
      async request(storeRequest) {
        for (let attempt = 1; ; attempt++) {
          if (storeRequest.method !== 'GET') await deps.guard();
          const response = await request(storeRequest);
          if (response.status !== 429 || attempt >= RATE_LIMIT_TRIES) return response;
          // Still working (it counts as someone here, so the idle sign-out leaves it be)
          deps.onProgress?.(lastProgress);
          await new Promise(resolve => setTimeout(resolve, deps.rateLimitWaitMs ?? RATE_LIMIT_WAIT_MS));
        }
      },
      now: () => new Date(),
      accountUserId: () => accountUserId,
      sha256: async text => arrayBufferToBase64(await crypto.subtle.digest('SHA-256', utf8.encode(text))),
      ...aiRecordSealing({
        sealingKey: async () => aiKey,
        openingKey: async () => aiKey,
        openWithMaster: openWithEither([deps.newKey, deps.oldKey]),
      }),
    };
    const result = await moveToAiKey(host, { onProgress: step => { lastProgress = step; deps.onProgress?.(step); } });
    if (!result.complete) throw new Error(result.problems.join('; ') || 'Some of the assistant’s records couldn’t be moved.');
    if (!value.moved) {
      await deps.guard();
      await settingsApi.upsert(AI_STORE_KEY_SETTING, await sealSetting(AI_STORE_KEY_SETTING, { ...value, moved: true }, sealWithNew));
    }
  } finally {
    // Back as the person left it: off again when it was off, or when Extended is off in their settings
    if (switchedOnHere || await extendedOffInSettings(openers).catch(() => false)) {
      await aiStoreApi.switchOff().catch(error => {
        console.warn('The assistant’s storage couldn’t be switched off again:', error instanceof Error ? error.message : 'unknown error');
      });
    }
  }
}
