/**
 * The AI data key: new records sealed with it, older ones (the master key's) still opening, and the
 * one-time move that seals every older record again with it — memories, letters, the user summary,
 * conversations and their turns, with each turn's chain and the conversation's head worked out
 * afresh — resumable when cut short, and doing nothing once everything has moved. Also: a turn
 * cancelled before its reply is saved keeps the person's message only.
 */
import { describe, it, expect } from 'vitest';
import { AI_ROUTES } from '../store/routes.js';
import { AiStore } from '../store/aiStore.js';
import { aiRecordAad, type AiMemory, type AiTurnRow } from '@chronicles/shared';
import type { HostRequest, TurnEvent } from '../contract.js';
import { doneOf, scenario, stepsOf, type Scenario } from './helpers.js';
import { newId } from '../util/ids.js';

const memoryNote = (operations: unknown[]) => `<<memory>>${JSON.stringify({ operations })}<</memory>>`;

/** Every record the store holds, with the key it is under. */
function keysOfEverything(test: Scenario): { record: string; key: 'ai' | 'master' | null }[] {
  const server = test.host.server;
  const out: { record: string; key: 'ai' | 'master' | null }[] = [];
  for (const row of server.memories.values()) if (row.ciphertext) out.push({ record: `memory ${row.id}`, key: test.host.keyOf(row.ciphertext) });
  for (const row of server.letters.values()) if (row.ciphertext) out.push({ record: `letter ${row.id}`, key: test.host.keyOf(row.ciphertext) });
  for (const row of server.conversations.values()) out.push({ record: `conversation ${row.id}`, key: test.host.keyOf(row.ciphertext) });
  for (const rows of server.turns.values()) for (const row of rows) out.push({ record: `turn ${row.conversationId}#${row.seq}`, key: test.host.keyOf(row.ciphertext) });
  if (server.userSummary) out.push({ record: 'user summary', key: test.host.keyOf(server.userSummary.ciphertext) });
  return out;
}

/** Whether a conversation loads whole: every turn opens, the chain holds and it matches its sealed head. */
async function integrityOf(test: Scenario, conversationId: string): Promise<{ chain: boolean; problems: string[]; contents: string[] }> {
  const store = new AiStore(test.host);
  const row = (await store.conversationRows()).find(candidate => candidate.id === conversationId)!;
  const opened = await store.openConversation(row);
  const rows = await store.turnRows(conversationId, 0);
  const turns = new Map<string, Awaited<ReturnType<AiStore['openTurn']>>['turn']>();
  for (const turnRow of rows) turns.set(turnRow.id, (await store.openTurn(turnRow)).turn);
  const chain = await store.verifyChain(rows, turns, 1);
  return { chain: chain.ok, problems: await store.conversationProblems(opened, rows), contents: rows.map(turnRow => turns.get(turnRow.id)!.content) };
}

/**
 * An account from before the AI data key: two exchanges in one conversation (its head sealed), a memory,
 * a letter and the user summary, all under the master key; and an older conversation whose turns were
 * sealed before turns were bound to their place (aiRecordAad).
 */
async function accountFromBefore(): Promise<{ test: Scenario; conversationId: string; olderConversationId: string }> {
  const test = scenario();
  test.host.sealKey = 'master';
  const note = memoryNote([{ op: 'add', kind: 'fact', subject: 'their garden', text: 'They grow tomatoes.', said: 'I grow tomatoes' }]);
  test.replies = [{ text: `Tomatoes, nice!\n\n${note}` }, { text: 'They need sun.' }];
  const first = doneOf(await test.turn({ message: 'I grow tomatoes in my garden.' }));
  const conversationId = first.conversationId!;
  doneOf(await test.turn({ message: 'What do they need?', conversationId }));
  await test.sam.store.saveLetter({ title: 'Spring', body: 'The seeds are in.' } as never);
  await test.sam.store.editUserSummarySection('whereThingsStand', 'Planting a garden.');

  // The older conversation: turns bound to their id alone, chained as ever
  const store = new AiStore(test.host);
  const olderConversationId = newId();
  const startedAt = test.host.now().toISOString();
  await store.putConversation(olderConversationId, 1, { title: 'Earlier', app: 'chronicles-web', summary: '', editedByPerson: false },
    { startedAt, endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });
  let previousCiphertext: string | null = null;
  for (const [index, content] of ['An older message.', 'An older reply.'].entries()) {
    const id = newId();
    const value = { role: index === 0 ? 'person' : 'assistant', content, memoryChanges: [], previousTurnHash: previousCiphertext ? await test.host.sha256(previousCiphertext) : '' };
    const ciphertext = test.host.forgeSealed(value, aiRecordAad(test.host.userId, 'turns', id, 1));
    test.host.server.handle({ destination: 'chronicles', method: 'POST', path: AI_ROUTES.turns(olderConversationId), body: { id, seq: index + 1, ciphertext, iv: 'aXYtaXYtaXYtaXYt' } });
    previousCiphertext = ciphertext;
  }
  test.host.sealKey = 'ai';
  return { test, conversationId, olderConversationId };
}

describe('Sealing with the AI data key', () => {
  it('new records are sealed with the AI data key; records from before it still open with the master key', async () => {
    const test = scenario();
    test.host.sealKey = 'master';
    const older = await test.sam.store.saveMemory({ kind: 'fact', subject: 'tea', text: 'They like green tea.', source: 'person' } as never);
    test.host.sealKey = 'ai';
    const newer = await test.sam.store.saveMemory({ kind: 'fact', subject: 'walks', text: 'They walk at dawn.', source: 'person' } as never);
    expect(test.host.keyOf(test.host.server.memories.get(older.id)!.ciphertext)).toBe('master');
    expect(test.host.keyOf(test.host.server.memories.get(newer.id)!.ciphertext)).toBe('ai');
    const texts = (await test.sam.store.memories()).map(memory => memory.value.text).sort();
    expect(texts).toEqual(['They like green tea.', 'They walk at dawn.']);
    // Without the master key (what a re-encryption without the move would leave), the older one is lost: the reason for the move
    test.host.heldKeys = new Set(['ai']);
    expect((await test.sam.store.memories()).map(memory => memory.value.text)).toEqual(['They walk at dawn.']);
  });
});

describe('The move to the AI data key', () => {
  it('seals every kind of record again with the AI data key, and everything opens without the master key', async () => {
    const { test, conversationId, olderConversationId } = await accountFromBefore();
    const before = await integrityOf(test, conversationId);
    expect(before).toMatchObject({ chain: true, problems: [] });
    expect(keysOfEverything(test).every(entry => entry.key === 'master')).toBe(true);
    const progress: { done: number; total: number }[] = [];

    const result = await test.sam.moveToAiKey({ onProgress: step => progress.push(step) });

    expect(result).toMatchObject({ complete: true, unreadable: 0, problems: [] });
    expect(result.moved).toEqual({ memories: 1, letters: 1, userSummary: 1, conversations: 2, turns: 6 });
    expect(keysOfEverything(test).filter(entry => entry.key !== 'ai')).toEqual([]);
    // One each for the memory, the letter, the summary and the two conversations
    expect(progress[progress.length - 1]).toEqual({ done: 5, total: 5 });

    // The master key goes (as with a re-encryption): every record still opens, as it was
    test.host.heldKeys = new Set(['ai']);
    for (const id of [conversationId, olderConversationId]) {
      const after = await integrityOf(test, id);
      expect(after.chain).toBe(true);
      expect(after.problems).toEqual([]);
    }
    expect((await integrityOf(test, conversationId)).contents).toEqual(before.contents);
    expect((await integrityOf(test, olderConversationId)).contents).toEqual(['An older message.', 'An older reply.']);
    expect((await test.sam.store.memories()).map(memory => memory.value.text)).toEqual(['They grow tomatoes.']);
    expect((await test.sam.store.letters()).map(letter => letter.value.body)).toEqual(['The seeds are in.']);
    expect((await test.sam.store.userSummary())?.value.sections.whereThingsStand).toBe('Planting a garden.');
    expect((await test.sam.conversations()).map(item => item.id).sort()).toEqual([conversationId, olderConversationId].sort());

    // And the conversation carries on: the next turn loads it whole
    test.replies = [{ text: 'Plenty of water too.' }];
    const events = await test.turn({ message: 'Anything else?', conversationId });
    doneOf(events);
    expect(stepsOf(events).find(step => step.step === 'load')?.ok).toBe(true);
    expect((await integrityOf(test, conversationId)).chain).toBe(true);
  });

  it('keeps associated data as it was: a moved record still opens only as itself', async () => {
    const { test } = await accountFromBefore();
    await test.sam.moveToAiKey();
    const memory = [...test.host.server.memories.values()][0];
    // Its version moved on (2) and it is bound to it: opened as version 1, or as another record, it fails
    expect(memory.version).toBe(2);
    await expect(test.host.open({ ciphertext: memory.ciphertext!, iv: memory.iv! }, aiRecordAad(test.host.userId, 'memories', memory.id, 1))).rejects.toThrow();
    await expect(test.host.open({ ciphertext: memory.ciphertext!, iv: memory.iv! }, aiRecordAad(test.host.userId, 'letters', memory.id, 2))).rejects.toThrow();
    expect(await test.host.open({ ciphertext: memory.ciphertext!, iv: memory.iv! }, aiRecordAad(test.host.userId, 'memories', memory.id, 2))).toContain('tomatoes');
  });

  it('cut short part way through a conversation’s turns, it carries on next time and the conversation still loads whole', async () => {
    const { test, conversationId } = await accountFromBefore();
    const turnRows = test.host.server.turns.get(conversationId)!;
    // The connection drops sealing the third turn again
    test.host.server.failNext.set(`/turns/${turnRows[2].id}`, 500);
    await expect(test.sam.moveToAiKey()).rejects.toThrow();
    const halfway = test.host.server.turns.get(conversationId)!.map(row => test.host.keyOf(row.ciphertext));
    expect(halfway).toEqual(['ai', 'ai', 'master', 'master']);

    const result = await test.sam.moveToAiKey();
    expect(result.complete).toBe(true);
    expect(result.problems).toEqual([]);
    expect(keysOfEverything(test).filter(entry => entry.key !== 'ai')).toEqual([]);
    test.host.heldKeys = new Set(['ai']);
    expect(await integrityOf(test, conversationId)).toMatchObject({ chain: true, problems: [] });
  });

  it('cut short after the turns but before the conversation, the head is moved next time', async () => {
    const { test, conversationId } = await accountFromBefore();
    const realRequest = test.host.request.bind(test.host);
    let refused = false;
    test.host.request = async (request: HostRequest) => {
      if (!refused && request.method === 'PUT' && request.path === AI_ROUTES.conversation(conversationId)) {
        refused = true;
        throw new Error('connection lost');
      }
      return realRequest(request);
    };
    await expect(test.sam.moveToAiKey()).rejects.toThrow('connection lost');
    expect(test.host.server.turns.get(conversationId)!.every(row => test.host.keyOf(row.ciphertext) === 'ai')).toBe(true);
    expect(test.host.keyOf(test.host.server.conversations.get(conversationId)!.ciphertext)).toBe('master');

    expect((await test.sam.moveToAiKey()).complete).toBe(true);
    test.host.heldKeys = new Set(['ai']);
    expect(await integrityOf(test, conversationId)).toMatchObject({ chain: true, problems: [] });
  });

  it('once everything has moved, running it again changes nothing', async () => {
    const { test } = await accountFromBefore();
    await test.sam.moveToAiKey();
    const writesBefore = test.host.server.log.filter(entry => entry.method !== 'GET').length;
    const again = await test.sam.moveToAiKey();
    expect(again).toMatchObject({ complete: true, moved: { memories: 0, letters: 0, userSummary: 0, conversations: 0, turns: 0 } });
    expect(test.host.server.log.filter(entry => entry.method !== 'GET').length).toBe(writesBefore);
  });

  it('never makes a break look whole: a turn that didn’t follow the one before is moved as it was, and still reported', async () => {
    const { test, conversationId } = await accountFromBefore();
    // The server put another turn's place in the chain wrong before the move (here: turn 3 names something else)
    const rows = test.host.server.turns.get(conversationId)!;
    const third = rows[2];
    const value = test.host.peek(third.ciphertext) as Record<string, unknown>;
    const forged: AiTurnRow = { ...third, ciphertext: test.host.forgeSealed({ ...value, previousTurnHash: 'not the turn before' }, new AiStore(test.host).turnAad(conversationId, 3, third.id)) };
    test.host.server.turns.set(conversationId, rows.map(row => (row.id === third.id ? forged : row)));
    expect((await integrityOf(test, conversationId)).chain).toBe(false);

    const result = await test.sam.moveToAiKey();
    expect(result.complete).toBe(true);
    expect(result.problems.join(' ')).toContain('turn 3 didn\'t follow the turn before it');
    test.host.heldKeys = new Set(['ai']);
    expect((await integrityOf(test, conversationId)).chain).toBe(false);
  });

  it('a record neither key opens is left as it was and counted, and doesn’t hold the move back', async () => {
    const { test } = await accountFromBefore();
    const id = newId();
    test.host.server.memories.set(id, {
      id, ciphertext: test.host.forgeSealed({ text: 'x' }, 'other associated data'), iv: 'aXYtaXYtaXYtaXYt', version: 1,
      createdAt: test.host.now().toISOString(), updatedAt: test.host.now().toISOString(), deletedAt: null,
    });
    const result = await test.sam.moveToAiKey();
    expect(result.complete).toBe(true);
    expect(result.unreadable).toBe(1);
    expect(test.host.keyOf(test.host.server.memories.get(id)!.ciphertext)).toBe('master');
  });

  it('a record changed while it moved is read again and moved as it is now', async () => {
    const { test } = await accountFromBefore();
    const memory = [...test.host.server.memories.values()][0];
    const realRequest = test.host.request.bind(test.host);
    let edited = false;
    test.host.request = async (request: HostRequest) => {
      // Just before the move saves it, the person edits it elsewhere (still under the master key: an older device)
      if (!edited && request.method === 'PUT' && request.path === AI_ROUTES.memory(memory.id)) {
        edited = true;
        test.host.sealKey = 'master';
        await new AiStore(test.host).putMemory(memory.id, 2, { ...(test.host.peek(memory.ciphertext) as Record<string, unknown>), text: 'They grow cherry tomatoes.' } as AiMemory);
        test.host.sealKey = 'ai';
      }
      return realRequest(request);
    };
    const result = await test.sam.moveToAiKey();
    expect(result.complete).toBe(true);
    const stored = test.host.server.memories.get(memory.id)!;
    expect(stored.version).toBe(3);
    expect(test.host.keyOf(stored.ciphertext)).toBe('ai');
    expect((test.host.peek(stored.ciphertext) as { text: string }).text).toBe('They grow cherry tomatoes.');
  });

  it('a turn under way in this instance is waited for, and a turn sent meanwhile waits for the conversation being moved', async () => {
    const { test, conversationId } = await accountFromBefore();
    // The reply is held until released, as a slow model's would be
    let releaseReply: () => void = () => {};
    const replyHeld = new Promise<void>(resolve => { releaseReply = resolve; });
    const realRequest = test.host.request.bind(test.host);
    test.host.request = async (request: HostRequest) => {
      if (request.destination === 'provider') await replyHeld;
      return realRequest(request);
    };
    test.replies = [{ text: 'Mulch helps.' }];
    const events: TurnEvent[] = [];
    const turnDone = (async () => { for await (const event of test.sam.turn({ message: 'And mulch?', conversationId })) events.push(event); })();
    // Let the turn read the conversation and reach the model
    for (let tick = 0; tick < 20 && test.host.providerBodies.length === 0; tick++) await new Promise(resolve => setImmediate(resolve));
    const move = test.sam.moveToAiKey();
    for (let tick = 0; tick < 20; tick++) await new Promise(resolve => setImmediate(resolve));
    // The conversation's turns aren't touched while the turn is under way
    expect(test.host.server.turns.get(conversationId)!.every(row => test.host.keyOf(row.ciphertext) === 'master')).toBe(true);
    releaseReply();
    await turnDone;
    doneOf(events);
    expect((await move).complete).toBe(true);
    test.host.heldKeys = new Set(['ai']);
    const after = await integrityOf(test, conversationId);
    expect(after).toMatchObject({ chain: true, problems: [] });
    expect(after.contents.slice(-2)).toEqual(['And mulch?', 'Mulch helps.']);
  });

  it('needs a host that can say which key a record is under', async () => {
    const test = scenario();
    const host = Object.assign(Object.create(Object.getPrototypeOf(test.host)), test.host, { openWithKeyKind: undefined });
    const { moveToAiKey } = await import('../store/moveToAiKey.js');
    await expect(moveToAiKey(host)).rejects.toThrow('no AI data key');
  });
});

describe('A turn cancelled before its reply is saved', () => {
  it('keeps the person’s message, not the reply, and makes no memory change', async () => {
    const test = scenario();
    const first = doneOf(await test.turn({ message: 'Hello.' }));
    const conversationId = first.conversationId!;
    const note = memoryNote([{ op: 'add', kind: 'fact', subject: 'their garden', text: 'They grow tomatoes.', said: 'I grow tomatoes' }]);
    test.replies = [{ text: `Tomatoes, nice!\n\n${note}` }];
    const controller = new AbortController();
    const events: TurnEvent[] = [];
    for await (const event of test.sam.turn({ message: 'I grow tomatoes.', conversationId, signal: controller.signal })) {
      events.push(event);
      // The chat moves on (New chat) once the reply is written, before it is saved
      if (event.type === 'step' && event.step === 'infer') controller.abort();
    }
    expect(events.some(event => event.type === 'done')).toBe(false);
    const save = stepsOf(events).find(step => step.step === 'save');
    expect(save?.ok).toBe(false);
    expect(save?.detail).toContain('cancelled before its reply was saved');
    const stored = await integrityOf(test, conversationId);
    expect(stored.contents).toEqual(['Hello.', 'Hello there.', 'I grow tomatoes.']);
    expect(stored).toMatchObject({ chain: true, problems: [] });
    expect(await test.sam.store.memories()).toEqual([]);
  });

  it('a reply written again and cancelled keeps nothing new', async () => {
    const test = scenario();
    const first = doneOf(await test.turn({ message: 'Hello.' }));
    const controller = new AbortController();
    const events: TurnEvent[] = [];
    for await (const event of test.sam.turn({ message: 'Hello.', regenerate: true, conversationId: first.conversationId, signal: controller.signal })) {
      events.push(event);
      if (event.type === 'step' && event.step === 'infer') controller.abort();
    }
    expect(events.some(event => event.type === 'done')).toBe(false);
    expect((await integrityOf(test, first.conversationId!)).contents).toEqual(['Hello.', 'Hello there.']);
  });
});
