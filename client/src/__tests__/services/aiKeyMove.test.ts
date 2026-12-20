import { describe, it, expect, vi, beforeEach } from 'vitest';
import { encryptionService } from '@shared/crypto/encryptionService.js';
import { generateMasterKey } from '@shared/crypto/primitives.js';
import { arrayBufferToBase64 } from '@shared/crypto/encoding.js';
import type { HostRequest, StoreHost } from '@chronicles/sam';
// Sam's own fake AI store server (the wire contract, versions and turn order as the real one): the move runs over it
import { FakeAiServer } from '../../../../sam/src/testing/fakeHost.js';
import { AiStore } from '../../../../sam/src/store/aiStore.js';

// The re-encryption's assistant phase, for real: Sam's move over this app's AI routes, with both master keys

const world = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  store: null as unknown as { enabled: boolean; exists: boolean },
  switches: [] as string[],
}));
vi.mock('@/services/api', () => ({
  settings: {
    getSome: async (keys: string[]) => keys.filter(key => world.settings.has(key)).map(key => ({ key, value: world.settings.get(key), updatedAt: '' })),
    upsert: async (key: string, value: unknown) => { world.settings.set(key, value); return { key, value, updatedAt: '' }; },
    createOnce: async (key: string, value: unknown) => {
      if (world.settings.has(key)) return { created: false, setting: { key, value: world.settings.get(key), updatedAt: '' } };
      world.settings.set(key, value);
      return { created: true, setting: { key, value, updatedAt: '' } };
    },
  },
  aiStore: {
    status: async () => ({ enabled: world.store.enabled, exists: world.store.exists }),
    enable: async () => { world.switches.push('on'); world.store.enabled = true; return { enabled: true }; },
    switchOff: async () => { world.switches.push('off'); world.store.enabled = false; return { enabled: false }; },
  },
}));

import { moveAiStoreForRekey } from '@/services/aiKeyMove';
import { importAiStoreKey, readAiStoreKeyValue } from '@/services/aiStoreKey';
import { aiRecordSealing } from '@/services/samHost';
import { settingAad } from '@/services/settingCipher';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://chronicles.test';
const enc = new TextEncoder();

let server: FakeAiServer;
let oldKey: CryptoKey;
let newKey: CryptoKey;

/** This app's AI routes, answered by the fake server */
const fetchFn = (async (url: string, init?: { method?: string; body?: string }) => {
  const answer = server.handle({ destination: 'chronicles', method: (init?.method ?? 'GET') as HostRequest['method'], path: url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
  return new Response(JSON.stringify(await answer.json()), { status: answer.status, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const sha256 = async (text: string) => arrayBufferToBase64(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const request = (storeRequest: HostRequest) => fetchFn(storeRequest.path, { method: storeRequest.method, ...(storeRequest.body !== undefined ? { body: JSON.stringify(storeRequest.body) } : {}) })
  .then(res => ({ status: res.status, json: () => res.json(), lines: async function* () { /* none */ } }));

/** A host of just the store, sealing with `sealWith` (the old master key: records from before the AI data key) */
function storeHost(keys: Parameters<typeof aiRecordSealing>[0]): StoreHost {
  return { request, now: () => new Date(), accountUserId: () => ACCOUNT, sha256, ...aiRecordSealing(keys) };
}
const refuse = async (): Promise<ArrayBuffer> => { throw Object.assign(new Error('no master key here'), { name: 'OperationError' }); };

/** An account from before the AI data key: a memory, the summary and a conversation of three turns (head sealed), all under the old master key */
async function accountFromBefore(): Promise<{ conversationId: string }> {
  const host = storeHost({ sealingKey: async () => oldKey, openingKey: async () => null, openWithMaster: (ciphertext, iv, aad) => encryptionService.decryptFile(oldKey, ciphertext, iv, aad) });
  const store = new AiStore(host);
  await store.putMemory(crypto.randomUUID(), 1, { text: 'They grow tomatoes.', kind: 'fact', tags: [], state: 'current', relatedIds: [], source: 'person', editedByPerson: true } as never);
  await store.putUserSummary(1, { sections: { whereThingsStand: 'Planting a garden.' }, editedSections: [], usedChronicles: false }, new Date().toISOString());
  const conversationId = crypto.randomUUID();
  let conversation = await store.putConversation(conversationId, 1, { title: 'Garden', app: 'chronicles-web', summary: '', editedByPerson: false },
    { startedAt: new Date().toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });
  let previous: string | null = null;
  for (const [index, content] of ['Tomatoes?', 'Yes, in pots.', 'And basil.'].entries()) {
    previous = await store.appendTurn(conversationId, crypto.randomUUID(), index + 1, { role: index % 2 ? 'assistant' : 'person', content, memoryChanges: [] }, previous);
  }
  conversation = await store.updateConversation(conversation, conversation.value, {}, await store.headOf(3, previous!));
  expect(conversation.integrity?.head?.seq).toBe(3);
  return { conversationId };
}

/** Everything opens with the AI data key alone, whole */
async function expectAllUnderAiKey(aiKey: CryptoKey, conversationId: string) {
  const store = new AiStore(storeHost({ sealingKey: async () => aiKey, openingKey: async () => aiKey, openWithMaster: refuse }));
  const { memories, unreadable } = await store.memories();
  expect(unreadable).toBe(0);
  expect(memories.map(memory => memory.value.text)).toEqual(['They grow tomatoes.']);
  expect((await store.userSummary())?.value.sections.whereThingsStand).toBe('Planting a garden.');
  const [row] = (await store.conversationRows()).filter(candidate => candidate.id === conversationId);
  const opened = await store.openConversation(row);
  const rows = await store.turnRows(conversationId, 0);
  const turns = new Map<string, Awaited<ReturnType<AiStore['openTurn']>>['turn']>();
  for (const turnRow of rows) turns.set(turnRow.id, (await store.openTurn(turnRow)).turn);
  expect([...turns.values()].map(turn => turn.content)).toEqual(['Tomatoes?', 'Yes, in pots.', 'And basil.']);
  expect((await store.verifyChain(rows, turns, 1)).ok).toBe(true);
  expect(await store.conversationProblems(opened, rows)).toEqual([]);
}

const newKeyOpener = (ciphertext: ArrayBuffer, iv: string, aad?: string) => encryptionService.decryptFile(newKey, ciphertext, iv, aad);

beforeEach(async () => {
  server = new FakeAiServer(() => new Date());
  world.settings.clear();
  world.switches = [];
  world.store = {
    get enabled() { return server.enabled; },
    set enabled(on: boolean) { server.enabled = on; },
    exists: true,
  };
  oldKey = await generateMasterKey();
  newKey = await generateMasterKey();
});

describe('The re-encryption’s assistant phase', () => {
  it('makes the AI data key (under the new master key), moves every record to it, and notes it done', async () => {
    const { conversationId } = await accountFromBefore();
    const guard = vi.fn(async () => {});
    const progress: { done: number; total: number }[] = [];
    await moveAiStoreForRekey({ newKey, oldKey, accountUserId: ACCOUNT, guard, status: { enabled: true, exists: true }, fetchFn, origin: ORIGIN, onProgress: step => progress.push(step) });

    const value = await readAiStoreKeyValue([newKeyOpener]);
    expect(value?.moved).toBe(true);
    await expectAllUnderAiKey(await importAiStoreKey(value!), conversationId);
    // Every write was made only once the job's guard said this browser still runs it
    expect(guard.mock.calls.length).toBeGreaterThan(5);
    expect(progress[progress.length - 1]).toEqual({ done: 3, total: 3 });
    expect(world.switches).toEqual([]);
  });

  it('a store switched off with its data kept is switched on for the move, and off again after', async () => {
    const { conversationId } = await accountFromBefore();
    server.enabled = false;
    await moveAiStoreForRekey({ newKey, oldKey, accountUserId: ACCOUNT, guard: async () => {}, status: { enabled: false, exists: true }, fetchFn, origin: ORIGIN });
    expect(world.switches).toEqual(['on', 'off']);
    expect(server.enabled).toBe(false);
    server.enabled = true;
    await expectAllUnderAiKey(await importAiStoreKey((await readAiStoreKeyValue([newKeyOpener]))!), conversationId);
  });

  it('uses the key the account already has (sealed with the old master key) rather than making another', async () => {
    const { conversationId } = await accountFromBefore();
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const value = { v: 1, key: arrayBufferToBase64(raw.buffer as ArrayBuffer), moved: false };
    const sealed = await encryptionService.encryptFile(oldKey, enc.encode(JSON.stringify(value)).buffer as ArrayBuffer, settingAad('aiStoreKey'));
    world.settings.set('aiStoreKey', { ciphertext: arrayBufferToBase64(sealed.ciphertext), iv: sealed.iv, v: 2 });
    await moveAiStoreForRekey({ newKey, oldKey, accountUserId: ACCOUNT, guard: async () => {}, status: { enabled: true, exists: true }, fetchFn, origin: ORIGIN });
    const after = (await readAiStoreKeyValue([newKeyOpener]))!;
    expect(after).toEqual({ ...value, moved: true });
    await expectAllUnderAiKey(await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']), conversationId);
  });

  it('a move cut short throws (the re-encryption stops), and the next run finishes it', async () => {
    const { conversationId } = await accountFromBefore();
    const third = server.turns.get(conversationId)![2];
    server.failNext.set(`/turns/${third.id}`, 500);
    const deps = { newKey, oldKey, accountUserId: ACCOUNT, guard: async () => {}, status: { enabled: true, exists: true }, fetchFn, origin: ORIGIN };
    await expect(moveAiStoreForRekey(deps)).rejects.toThrow();
    expect((await readAiStoreKeyValue([newKeyOpener]))?.moved).toBe(false);
    await moveAiStoreForRekey(deps);
    const value = (await readAiStoreKeyValue([newKeyOpener]))!;
    expect(value.moved).toBe(true);
    await expectAllUnderAiKey(await importAiStoreKey(value), conversationId);
  });

  it('a request the server’s rate limit refuses waits and is sent again, so the job doesn’t stop for it', async () => {
    const { conversationId } = await accountFromBefore();
    const second = server.turns.get(conversationId)![1];
    server.failNext.set(`/turns/${second.id}`, 429);
    const progress: { done: number; total: number }[] = [];
    await moveAiStoreForRekey({
      newKey, oldKey, accountUserId: ACCOUNT, guard: async () => {}, status: { enabled: true, exists: true }, fetchFn, origin: ORIGIN,
      rateLimitWaitMs: 1, onProgress: step => progress.push(step),
    });
    const value = (await readAiStoreKeyValue([newKeyOpener]))!;
    expect(value.moved).toBe(true);
    await expectAllUnderAiKey(await importAiStoreKey(value), conversationId);
  });

  it('a browser that no longer holds the job writes nothing', async () => {
    await accountFromBefore();
    const before = JSON.stringify([...server.memories.values()]);
    const guard = async () => { throw new Error('Another browser is re-encrypting'); };
    await expect(moveAiStoreForRekey({ newKey, oldKey, accountUserId: ACCOUNT, guard, status: { enabled: true, exists: true }, fetchFn, origin: ORIGIN })).rejects.toThrow('Another browser');
    expect(JSON.stringify([...server.memories.values()])).toBe(before);
    expect(world.settings.has('aiStoreKey')).toBe(false);
  });
});
