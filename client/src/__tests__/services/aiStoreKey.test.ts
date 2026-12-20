import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { encryptionService } from '@shared/crypto/encryptionService.js';
import { generateMasterKey } from '@shared/crypto/primitives.js';
import { base64ToArrayBuffer } from '@shared/crypto/encoding.js';

// The AI data key: made once for the account (even by two devices at once), held for the session only

// An in-memory settings table with the server's onlyIfAbsent rule
const settingsTable = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  reads: 0,
  creations: 0,
  /** Held until released: two saves "at once" */
  holdCreations: null as Promise<void> | null,
}));
vi.mock('@/services/api', () => ({
  settings: {
    getSome: async (keys: string[]) => {
      settingsTable.reads++;
      return keys.filter(key => settingsTable.rows.has(key)).map(key => ({ key, value: settingsTable.rows.get(key), updatedAt: '' }));
    },
    upsert: async (key: string, value: unknown) => { settingsTable.rows.set(key, value); return { key, value, updatedAt: '' }; },
    createOnce: async (key: string, value: unknown) => {
      settingsTable.creations++;
      if (settingsTable.holdCreations) await settingsTable.holdCreations;
      // As the server: under the account's lock, stored only when there is none
      if (settingsTable.rows.has(key)) return { created: false, setting: { key, value: settingsTable.rows.get(key), updatedAt: '' } };
      settingsTable.rows.set(key, value);
      return { created: true, setting: { key, value, updatedAt: '' } };
    },
  },
}));

import {
  dropAiStoreKey, importAiStoreKey, markAiStoreKeyMoved, obtainAiStoreKeyValue, readAiStoreKeyValue, runAiKeyMoveOnce, sessionAiStoreKey,
} from '@/services/aiStoreKey';
import { aiRecordSealing } from '@/services/samHost';
import type { Sam } from '@chronicles/sam';

const enc = new TextEncoder();
const dec = new TextDecoder();

function cipherFor(key: CryptoKey) {
  return {
    encryptBytes: (data: ArrayBuffer, aad?: string) => encryptionService.encryptFile(key, data, aad),
    decryptBytes: (ciphertext: ArrayBuffer, iv: string, aad?: string) => encryptionService.decryptFile(key, ciphertext, iv, aad),
  };
}

/** Whether two AI data keys are the same key: what one seals, the other opens */
async function sameKey(first: CryptoKey, second: CryptoKey): Promise<boolean> {
  const sealed = await encryptionService.encryptFile(first, enc.encode('probe').buffer as ArrayBuffer, 'aad');
  try {
    return dec.decode(await encryptionService.decryptFile(second, sealed.ciphertext, sealed.iv, 'aad')) === 'probe';
  } catch {
    return false;
  }
}

let masterKey: CryptoKey;
beforeEach(async () => {
  settingsTable.rows.clear();
  settingsTable.reads = 0;
  settingsTable.creations = 0;
  settingsTable.holdCreations = null;
  dropAiStoreKey();
  masterKey = await generateMasterKey();
});

describe('Making the AI data key', () => {
  it('is stored sealed with the master key (never readable), as a 32-byte key not yet moved to', async () => {
    const cipher = cipherFor(masterKey);
    const value = await obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes]);
    expect(value.moved).toBe(false);
    expect(new Uint8Array(base64ToArrayBuffer(value.key))).toHaveLength(32);
    const stored = settingsTable.rows.get('aiStoreKey') as { ciphertext: string; iv: string; v: number };
    expect(stored.v).toBe(2);
    expect(JSON.stringify(stored)).not.toContain(value.key);
    expect(await readAiStoreKeyValue([cipher.decryptBytes])).toEqual(value);
    // Imported for use, it can't be taken out again
    const key = await importAiStoreKey(value);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('two devices making it at once end with one key, which both use', async () => {
    let release: () => void = () => {};
    settingsTable.holdCreations = new Promise<void>(resolve => { release = resolve; });
    const cipher = cipherFor(masterKey);
    // Two devices: no shared memory, the same account
    const first = obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes]);
    const second = obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes]);
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    const [firstValue, secondValue] = await Promise.all([first, second]);
    expect(settingsTable.creations).toBe(2);
    expect(firstValue.key).toBe(secondValue.key);
    expect(await sameKey(await importAiStoreKey(firstValue), await importAiStoreKey(secondValue))).toBe(true);
    expect((await readAiStoreKeyValue([cipher.decryptBytes]))!.key).toBe(firstValue.key);
  });

  it('a key stored but not opening is never replaced with a new one', async () => {
    const other = cipherFor(await generateMasterKey());
    await obtainAiStoreKeyValue(other.encryptBytes, [other.decryptBytes]);
    const stored = settingsTable.rows.get('aiStoreKey');
    const cipher = cipherFor(masterKey);
    await expect(obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes])).rejects.toThrow();
    expect(settingsTable.rows.get('aiStoreKey')).toBe(stored);
  });

  it('the move noted done keeps the same key', async () => {
    const cipher = cipherFor(masterKey);
    const value = await obtainAiStoreKeyValue(cipher.encryptBytes, [cipher.decryptBytes]);
    await markAiStoreKeyMoved(cipher.encryptBytes, [cipher.decryptBytes]);
    expect(await readAiStoreKeyValue([cipher.decryptBytes])).toEqual({ ...value, moved: true });
  });
});

describe('This session’s AI data key', () => {
  it('two calls at once in one tab make it once and share it', async () => {
    const cipher = cipherFor(masterKey);
    const [first, second] = await Promise.all([
      sessionAiStoreKey(cipher, { create: true }),
      sessionAiStoreKey(cipher, { create: true }),
    ]);
    expect(settingsTable.creations).toBe(1);
    expect(first).toBe(second);
    // Held: asked again, nothing is read
    const reads = settingsTable.reads;
    expect(await sessionAiStoreKey(cipher, { create: false })).toBe(first);
    expect(settingsTable.reads).toBe(reads);
  });

  it('is dropped when the session ends: nothing held, and a read on its way then isn’t kept', async () => {
    const cipher = cipherFor(masterKey);
    const held = await sessionAiStoreKey(cipher, { create: true });
    dropAiStoreKey();
    const reads = settingsTable.reads;
    const again = await sessionAiStoreKey(cipher, { create: false });
    expect(settingsTable.reads).toBe(reads + 1);
    expect(again).not.toBe(held);
    expect(await sameKey(again!.key, held!.key)).toBe(true);

    dropAiStoreKey();
    const onItsWay = sessionAiStoreKey(cipher, { create: false });
    dropAiStoreKey();
    await expect(onItsWay).rejects.toThrow('session ended');
    // The next one reads afresh
    expect(await sessionAiStoreKey(cipher, { create: false })).not.toBeNull();
  });

  it('none found: not read again on every open, unless asked for fresh (another device may have made it)', async () => {
    const cipher = cipherFor(masterKey);
    expect(await sessionAiStoreKey(cipher, { create: false })).toBeNull();
    const reads = settingsTable.reads;
    expect(await sessionAiStoreKey(cipher, { create: false })).toBeNull();
    expect(settingsTable.reads).toBe(reads);
    const elsewhere = cipherFor(masterKey);
    await obtainAiStoreKeyValue(elsewhere.encryptBytes, [elsewhere.decryptBytes]);
    expect(await sessionAiStoreKey(cipher, { create: false, fresh: true })).not.toBeNull();
  });

  it('the dropped hook is part of ending the session (EncryptionContext’s dropDecryptedState)', async () => {
    const source = readFileSync(resolve(__dirname, '../../contexts/EncryptionContext.tsx'), 'utf8');
    const dropping = source.slice(source.indexOf('function dropDecryptedState'), source.indexOf('export function EncryptionProvider'));
    expect(dropping).toContain('dropAiStoreKey();');
  });
});

describe('The AI store’s records in the browser host', () => {
  it('seal with the AI data key; open with it, or with the master key for a record from before it; and say which', async () => {
    const cipher = cipherFor(masterKey);
    const aiKey = (await sessionAiStoreKey(cipher, { create: true }))!.key;
    const sealing = aiRecordSealing({ sealingKey: async () => aiKey, openingKey: async () => aiKey, openWithMaster: cipher.decryptBytes });
    const aad = 'chronicles-ai:v1:acc:memories:m1:1';
    const sealed = await sealing.seal('a memory', aad);
    expect(await sealing.openWithKeyKind(sealed, aad)).toEqual({ plaintext: 'a memory', underAiKey: true });
    // Sealed with the AI data key, not the master key
    await expect(encryptionService.decryptFile(masterKey, base64ToArrayBuffer(sealed.ciphertext), sealed.iv, aad)).rejects.toThrow();
    // An older record, the master key's
    const older = await cipher.encryptBytes(enc.encode('an older memory').buffer as ArrayBuffer, aad);
    const olderSealed = { ciphertext: btoa(String.fromCharCode(...new Uint8Array(older.ciphertext))), iv: older.iv };
    expect(await sealing.openWithKeyKind(olderSealed, aad)).toEqual({ plaintext: 'an older memory', underAiKey: false });
    expect(await sealing.open(olderSealed, aad)).toBe('an older memory');
    // Associated data as given: another record's fails, with WebCrypto's error (a seal failure to Sam)
    await expect(sealing.open(sealed, 'chronicles-ai:v1:acc:memories:m1:2')).rejects.toMatchObject({ name: 'OperationError' });
  });
});

describe('The move, once after unlock', () => {
  const result = (complete: boolean) => ({ complete, moved: { memories: 1, conversations: 0, turns: 0, letters: 0, userSummary: 0 }, unreadable: 0, problems: [] });

  it('makes the key if there is none, moves, and notes it done; then never runs again', async () => {
    const cipher = cipherFor(masterKey);
    const sam = { moveToAiKey: vi.fn(async () => result(true)) } as unknown as Sam;
    expect((await runAiKeyMoveOnce(sam, cipher))?.complete).toBe(true);
    expect((await readAiStoreKeyValue([cipher.decryptBytes]))?.moved).toBe(true);
    expect(await runAiKeyMoveOnce(sam, cipher)).toBeNull();
    // A later session too
    dropAiStoreKey();
    expect(await runAiKeyMoveOnce(sam, cipher)).toBeNull();
    expect(sam.moveToAiKey).toHaveBeenCalledTimes(1);
  });

  it('a move left incomplete isn’t noted done: the next unlock runs it again', async () => {
    const cipher = cipherFor(masterKey);
    const sam = { moveToAiKey: vi.fn(async () => result(false)) } as unknown as Sam;
    await runAiKeyMoveOnce(sam, cipher);
    expect((await readAiStoreKeyValue([cipher.decryptBytes]))?.moved).toBe(false);
    dropAiStoreKey();
    await runAiKeyMoveOnce(sam, cipher);
    expect(sam.moveToAiKey).toHaveBeenCalledTimes(2);
  });
});
