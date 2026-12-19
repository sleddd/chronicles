import { describe, expect, it } from 'vitest';
import { AI_STORE_NOT_ENABLED, type AiConversation, type AiLetter, type AiMemory } from '@chronicles/shared';
import type { LegacyImportBatch } from '../contract.js';
import { AiStore } from '../store/aiStore.js';
import { sha256Base64 } from '../testing/fakeHost.js';
import { doneOf, HOUR, scenario, type Scenario } from './helpers.js';

// Synthetic records only
const MEMORY_ID = '6f1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5';
const OTHER_MEMORY_ID = '7a1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5';
const LETTER_ID = '0b1c2d3e-4a5b-4c6d-9e7f-8091a2b3c4d5';
const SUMMARY_ID = '1c1c2d3e-4a5b-4c6d-ae7f-8091a2b3c4d5';
const CHAT_ID = '53430000-0000-8000-8000-00000000002a';

const memory = (text: string, extra: Partial<AiMemory> = {}): AiMemory => ({
  text, kind: 'fact', tags: ['interest'], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false,
  savedAt: '2026-03-01T09:00:00.000Z', movedFrom: { entryId: 11 }, ...extra,
});
const letter: AiLetter = { title: 'Spring', body: 'The seeds are in.', editedByPerson: false, writtenAt: '2026-04-02T08:00:00.000Z', yourMessage: 'Write about spring', favorite: true, movedFrom: { entryId: 12 } };
const summary: AiConversation = { title: '', app: 'mac', summary: 'They talked about the garden.', editedByPerson: false, movedFrom: { entryId: 13 } };
const chat: AiConversation = { title: '', app: 'mac', summary: '', editedByPerson: false, movedFrom: { entryId: 14 } };
const chatTurns = [
  { role: 'person' as const, content: 'I planted tomatoes.' },
  { role: 'assistant' as const, content: 'Which kind?\nCherry ones grow fast.' },
  { role: 'person' as const, content: 'Cherry.' },
];

const batch = (): LegacyImportBatch => ({
  memories: [
    { id: MEMORY_ID, entryId: 11, memory: memory('Likes chess') },
    { id: OTHER_MEMORY_ID, entryId: 15, memory: memory('Plays on Sundays', { relatedIds: [MEMORY_ID], movedFrom: { entryId: 15 } }) },
  ],
  letters: [{ id: LETTER_ID, entryId: 12, letter }],
  conversations: [
    { id: SUMMARY_ID, entryId: 13, conversation: summary, startedAt: '2026-05-01T12:00:00.000Z', endedAt: '2026-05-01T12:00:00.000Z' },
    { id: CHAT_ID, entryId: 14, conversation: chat, startedAt: '2026-06-01T18:00:00.000Z', endedAt: '2026-06-01T18:00:00.000Z', turns: chatTurns },
  ],
});

async function openedTurns(test: Scenario, conversationId: string) {
  const rows = test.host.server.turns.get(conversationId) ?? [];
  return rows.map(row => ({ row, turn: test.host.peek(row.ciphertext) as { role: string; content: string; previousTurnHash: string } }));
}

describe('importLegacy: the one-time move into the AI store', () => {
  it('creates every record under the id given, sealed and opened as the store does', async () => {
    const test = scenario();
    const result = await test.sam.store.importLegacy(batch());
    expect(result.memories).toEqual({ added: 2, alreadyThere: 0, failed: [] });
    expect(result.letters).toEqual({ added: 1, alreadyThere: 0, failed: [] });
    expect(result.conversations).toEqual({ added: 2, alreadyThere: 0, failed: [] });

    const memories = await test.sam.store.memories();
    expect(memories.map(stored => stored.id).sort()).toEqual([MEMORY_ID, OTHER_MEMORY_ID].sort());
    const chess = memories.find(stored => stored.id === MEMORY_ID)!;
    expect(chess.value).toMatchObject({ text: 'Likes chess', savedAt: '2026-03-01T09:00:00.000Z', movedFrom: { entryId: 11 } });
    expect(memories.find(stored => stored.id === OTHER_MEMORY_ID)!.value.relatedIds).toEqual([MEMORY_ID]);

    const letters = await test.sam.store.letters();
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({ id: LETTER_ID, value: { title: 'Spring', writtenAt: '2026-04-02T08:00:00.000Z', yourMessage: 'Write about spring', favorite: true } });

    const summaryRow = test.host.server.conversations.get(SUMMARY_ID)!;
    expect(summaryRow).toMatchObject({ startedAt: '2026-05-01T12:00:00.000Z', endedAt: '2026-05-01T12:00:00.000Z', summarizedThroughSeq: 0, lastTurnAt: null });
    expect(test.host.server.turns.get(SUMMARY_ID) ?? []).toHaveLength(0);
  });

  it('appends a saved chat\'s turns in order, each chained to the one before', async () => {
    const test = scenario();
    await test.sam.store.importLegacy(batch());
    const turns = await openedTurns(test, CHAT_ID);
    expect(turns.map(({ row }) => row.seq)).toEqual([1, 2, 3]);
    expect(turns.map(({ turn }) => [turn.role, turn.content])).toEqual(chatTurns.map(turn => [turn.role, turn.content]));
    expect(turns[0].turn.previousTurnHash).toBe('');
    expect(turns[1].turn.previousTurnHash).toBe(sha256Base64(turns[0].row.ciphertext));
    expect(turns[2].turn.previousTurnHash).toBe(sha256Base64(turns[1].row.ciphertext));
    // The chain checks out as the store reads it
    const store = new AiStore(test.host);
    const opened = new Map((await Promise.all(turns.map(({ row }) => store.openTurn(row)))).map(({ row, turn }) => [row.id, turn]));
    expect(await store.verifyChain(turns.map(({ row }) => row), opened, 1)).toEqual({ ok: true });
    // Read back as a conversation, dated by when it was had, not when it moved
    const detail = await test.sam.conversation(CHAT_ID);
    expect(detail?.turns.map(turn => turn.content)).toEqual(chatTurns.map(turn => turn.content));
    expect(detail?.lastTurnAt).toBe('2026-06-01T18:00:00.000Z');
    const listed = await test.sam.conversations();
    expect(listed.find(item => item.id === CHAT_ID)?.lastTurnAt).toBe('2026-06-01T18:00:00.000Z');
  });

  it('a moved chat owes no recap: the next conversation does not sum it up as today\'s', async () => {
    const test = scenario();
    await test.sam.store.importLegacy(batch());
    const row = test.host.server.conversations.get(CHAT_ID)!;
    expect(row.summaryUpdatedAt).toBe(row.lastTurnAt);
    test.host.advance(1 * HOUR);
    doneOf(await test.turn({ message: 'Hello.' }));
    expect(test.bodies('recap')).toHaveLength(0);
  });

  it('running it again skips what is already there and writes nothing new', async () => {
    const test = scenario();
    await test.sam.store.importLegacy(batch());
    const before = test.host.server.log.length;
    const again = await test.sam.store.importLegacy(batch());
    expect(again.memories).toEqual({ added: 0, alreadyThere: 2, failed: [] });
    expect(again.letters).toEqual({ added: 0, alreadyThere: 1, failed: [] });
    expect(again.conversations).toEqual({ added: 0, alreadyThere: 2, failed: [] });
    const writesSince = test.host.server.log.slice(before).filter(entry => entry.method !== 'GET' && !entry.path.startsWith('/api/ai/enable'));
    // Only the refused creates: nothing stored was changed
    expect(writesSince.every(entry => entry.method === 'PUT')).toBe(true);
    expect(test.host.server.memories.get(MEMORY_ID)!.version).toBe(1);
    expect(test.host.server.turns.get(CHAT_ID)).toHaveLength(3);
  });

  it('a memory already in the store (edited there since) is left as it is', async () => {
    const test = scenario();
    await test.sam.store.importLegacy({ memories: [batch().memories[0]], letters: [], conversations: [] });
    const [stored] = await test.sam.store.memories();
    await test.sam.store.saveMemory({ ...stored.value, text: 'Loves chess' }, stored);
    const again = await test.sam.store.importLegacy({ memories: [batch().memories[0]], letters: [], conversations: [] });
    expect(again.memories.alreadyThere).toBe(1);
    expect((await test.sam.store.memories())[0].value.text).toBe('Loves chess');
  });

  it('finishes a chat whose move was cut short, chained on from the turns already there', async () => {
    const test = scenario();
    // The third turn's request fails: the first move leaves two turns
    let turnPosts = 0;
    const handle = test.host.server.handle.bind(test.host.server);
    test.host.server.handle = request => {
      if (request.method === 'POST' && request.path.includes('/turns') && ++turnPosts === 3) {
        return { status: 500, json: async () => ({ error: 'failed on purpose' }), lines: async function* () { /* none */ } };
      }
      return handle(request);
    };
    const first = await test.sam.store.importLegacy({ memories: [], letters: [], conversations: [batch().conversations[1]] });
    expect(first.conversations.failed).toEqual([{ id: CHAT_ID, entryId: 14, problem: expect.stringContaining('500') }]);
    expect(test.host.server.turns.get(CHAT_ID)).toHaveLength(2);

    const second = await test.sam.store.importLegacy({ memories: [], letters: [], conversations: [batch().conversations[1]] });
    expect(second.conversations).toEqual({ added: 1, alreadyThere: 0, failed: [] });
    const turns = await openedTurns(test, CHAT_ID);
    expect(turns.map(({ turn }) => turn.content)).toEqual(chatTurns.map(turn => turn.content));
    expect(turns[2].turn.previousTurnHash).toBe(sha256Base64(turns[1].row.ciphertext));
  });

  it('one record that fails does not stop the rest, and is listed with its entry', async () => {
    const test = scenario();
    const records = batch();
    // Over the store's limit for a memory: refused by the schema, before any request
    records.memories.unshift({ id: '2d1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5', entryId: 99, memory: memory('x'.repeat(2_001), { movedFrom: { entryId: 99 } }) });
    // And the server refuses one letter
    test.host.server.failNext.set(`/letters/${LETTER_ID}`, 500);
    const result = await test.sam.store.importLegacy(records);
    expect(result.memories.added).toBe(2);
    expect(result.memories.failed).toHaveLength(1);
    expect(result.memories.failed[0]).toMatchObject({ entryId: 99 });
    expect(result.letters).toMatchObject({ added: 0, failed: [{ id: LETTER_ID, entryId: 12 }] });
    expect(result.conversations.added).toBe(2);
  });

  it('a full store stops the move: the rest are listed as not moved, without asking again', async () => {
    const test = scenario();
    const handle = test.host.server.handle.bind(test.host.server);
    test.host.server.handle = request => (request.method === 'PUT' && request.path.includes('/letters/')
      ? { status: 413, json: async () => ({ error: 'ai_store_full', message: 'The assistant’s storage is full' }), lines: async function* () { /* none */ } }
      : handle(request));
    const result = await test.sam.store.importLegacy(batch());
    expect(result.memories.added).toBe(2);
    expect(result.letters.failed[0].problem).toBe('The assistant’s storage is full');
    expect(result.conversations.failed.map(failure => failure.problem)).toEqual(['The assistant’s storage is full', 'The assistant’s storage is full']);
    expect(test.host.server.conversations.size).toBe(0);
  });

  it('Standard (or no AI tables): refused as not enabled, nothing written', async () => {
    const standard = scenario({ mode: 'standard' });
    await expect(standard.sam.store.importLegacy(batch())).rejects.toThrow(AI_STORE_NOT_ENABLED);
    expect(standard.host.server.storeRequests()).toHaveLength(0);

    const noTables = scenario();
    noTables.host.server.enabled = false;
    await expect(noTables.sam.store.importLegacy(batch())).rejects.toThrow(AI_STORE_NOT_ENABLED);
    expect(noTables.host.server.memories.size).toBe(0);
  });
});
