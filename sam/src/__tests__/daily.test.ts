import { describe, expect, it } from 'vitest';
import type { AiMemory } from '@chronicles/shared';
import { newId, shortId } from '../util/ids.js';
import { HOUR, scenario } from './helpers.js';

const memory = (text: string, extra: Partial<AiMemory> = {}): AiMemory =>
  ({ text, kind: 'fact', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false, ...extra });

async function seedConversationMemories(test: ReturnType<typeof scenario>, texts: string[]) {
  // Saved as Sam would (from a conversation), not through the view
  const { AiStore } = await import('../store/aiStore.js');
  const store = new AiStore(test.host);
  const saved = [];
  for (const text of texts) saved.push(await store.putMemory(newId(), 1, memory(text)));
  return saved;
}

describe('The daily summary', () => {
  it('runs once a day: due on a new local day, or when forced', async () => {
    const test = scenario();
    await seedConversationMemories(test, ['They grow tomatoes.']);
    const first = await test.sam.dailySummary();
    expect(first.ok).toBe(true);
    expect(first.sections?.whereThingsStand).toBe('They are planting a garden.');
    expect(test.bodies('summary')).toHaveLength(1);

    test.host.advance(5 * HOUR);
    const again = await test.sam.dailySummary();
    expect(again.ok).toBe(true);
    expect(test.bodies('summary')).toHaveLength(1);

    await test.sam.dailySummary({ force: true });
    expect(test.bodies('summary')).toHaveLength(2);

    test.host.advance(15 * HOUR); // the next local day
    await test.sam.dailySummary();
    expect(test.bodies('summary')).toHaveLength(3);
  });

  it('keeps the sections the person edited exactly as they are, and doesn\'t ask the model for them', async () => {
    const test = scenario();
    await seedConversationMemories(test, ['Their sister Jo lives nearby.']);
    await test.sam.store.editUserSummarySection('people', 'Jo, my sister, two streets away.');
    test.summary = { text: '{"whereThingsStand":"Busy week.","people":"Overwritten by the model."}' };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.ok).toBe(true);
    expect(result.sections?.people).toBe('Jo, my sister, two streets away.');
    expect(result.sections?.whereThingsStand).toBe('Busy week.');
    const stored = await test.sam.store.userSummary();
    expect(stored?.value.sections.people).toBe('Jo, my sister, two streets away.');
    expect(stored?.value.editedSections).toEqual(['people']);
    const request = JSON.stringify(test.bodies('summary')[0]);
    expect(request).toContain('Sections the person wrote themselves (kept as they are; not to be written)');
    expect(request).toContain('keys are these sections: whereThingsStand, recentDays, goals, health, interestsAndBackground, comingUp, recentConversations');

    // Cleared by the person: the daily summary writes it again
    await test.sam.store.editUserSummarySection('people', null);
    test.summary = { text: '{"people":"Jo lives nearby."}' };
    const next = await test.sam.dailySummary({ force: true });
    expect(next.sections?.people).toBe('Jo lives nearby.');
  });

  it('reads Chronicles only when the host gives access', async () => {
    const without = scenario({ chronicles: false });
    await seedConversationMemories(without, ['They grow tomatoes.']);
    await without.sam.dailySummary({ force: true });
    const requestWithout = JSON.stringify(without.bodies('summary')[0]);
    expect(requestWithout).not.toContain('Chronicles entries');
    expect(requestWithout).not.toContain('Dentist');
    expect((await without.sam.store.userSummary())?.value.usedChronicles).toBe(false);
    expect(without.host.fakeChronicles.calls).toEqual([]);

    const withAccess = scenario({ chronicles: true });
    await withAccess.sam.dailySummary({ force: true });
    const request = JSON.stringify(withAccess.bodies('summary')[0]);
    expect(request).toContain('Dentist at 3 PM.');
    expect(request).toContain('Run a half marathon in May.');
    expect(request).toContain('Slept 7 hours.');
    expect(request).toContain('Lentil soup.');
    expect((await withAccess.sam.store.userSummary())?.value.usedChronicles).toBe(true);
    expect(withAccess.host.fakeChronicles.calls).toEqual(['recentEntries', 'today', 'goals', 'vision', 'health', 'topics']);
  });

  it('keeps the last good summary when writing a new one fails, and says why', async () => {
    const test = scenario();
    await seedConversationMemories(test, ['They grow tomatoes.']);
    const good = await test.sam.dailySummary();
    test.host.advance(24 * HOUR);
    test.summary = { status: 500 };
    const failed = await test.sam.dailySummary();
    expect(failed.ok).toBe(false);
    expect(failed.problem).toContain('The summary couldn\'t be written');
    const stored = await test.sam.store.userSummary();
    expect(stored?.compiledAt).toBe(good.compiledAt);
    expect(stored?.value.sections.whereThingsStand).toBe('They are planting a garden.');
  });

  it('tidies memories: merges duplicates, never touching one the person edited', async () => {
    const test = scenario();
    const [first, second] = await seedConversationMemories(test, ['They grow tomatoes.', 'They grow tomatoes in the garden.']);
    const edited = await test.sam.store.saveMemory(memory('They grow tomatoes on the balcony.'));
    test.tidy = { text: JSON.stringify({ operations: [
      { op: 'merge', ids: [shortId(second.id), shortId(first.id)], reason: 'same fact' },
      { op: 'update', ids: [shortId(edited.id)], text: 'Changed by the model.', reason: 'reworded' },
      { op: 'historical', ids: [shortId(edited.id)], reason: 'over' },
    ] }) };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.tidied).toEqual([
      'Merged 1 duplicate into "They grow tomatoes in the garden." (same fact)',
      '2 proposed changes didn\'t pass the checks.',
    ]);
    const memories = await test.sam.store.memories();
    expect(memories.find(item => item.id === first.id)!.value.state).toBe('superseded');
    expect(memories.find(item => item.id === second.id)!.value.relatedIds).toEqual([first.id]);
    expect(memories.find(item => item.id === edited.id)!.value).toEqual(edited.value);
    // The tidying is the light model's; what it read marks the person's memory
    expect(test.bodies('tidy')[0].model).toBe('claude-haiku-5-5');
    expect(JSON.stringify(test.bodies('tidy')[0])).toContain('written by the person');
    expect(JSON.stringify(test.bodies('tidy')[0])).toContain('Possibly the same');
  });

  it('a failed Chronicles read leaves that part out and is reported', async () => {
    const test = scenario({ chronicles: true });
    test.host.fakeChronicles.failing.add('health');
    const result = await test.sam.dailySummary({ force: true });
    expect(result.ok).toBe(false);
    expect(result.compiledAt).toBeDefined();
    expect(result.problem).toContain('Written without health');
  });

  it('an AI hold stops it before anything is sent', async () => {
    const test = scenario();
    test.host.hold = 'Paused.';
    const result = await test.sam.dailySummary({ force: true });
    expect(result).toEqual({ ok: false, problem: 'Paused.', tidied: [], recapped: 0, titled: 0 });
    expect(test.host.providerBodies).toEqual([]);
  });
});

describe('Letters', () => {
  it('writes a letter as the assistant itself when no writer is given, and saves it sealed', async () => {
    const test = scenario();
    const letter = await test.sam.writeLetter({ prompt: 'Something about spring' });
    expect(letter.value).toEqual(expect.objectContaining({
      title: 'Spring', body: 'The seeds are in.\n\nWith love,\nSam', character: 'Sam', editedByPerson: false, yourMessage: 'Something about spring',
    }));
    expect(letter.value.writerId).toBeUndefined();
    expect(await test.sam.store.letters()).toHaveLength(1);
    const system = JSON.stringify(test.bodies('letter')[0].system);
    expect(system).toContain('You are Sam, writing a letter to the person you love.');
    expect(system).toContain('Never use flattery. Never use platitudes.');
    expect(system).toContain('Write to them simply as \\"you\\"');
  });

  it('a letter the person edits is marked as theirs', async () => {
    const test = scenario();
    const letter = await test.sam.writeLetter({ prompt: 'A letter', title: 'Given title' });
    expect(letter.value.title).toBe('Given title');
    const edited = await test.sam.store.saveLetter({ ...letter.value, body: 'My own words.' }, letter);
    expect(edited.version).toBe(2);
    expect(edited.value.editedByPerson).toBe(true);
    await test.sam.store.deleteLetter(letter.id);
    expect(await test.sam.store.letters()).toEqual([]);
  });
});

describe('The AI store for the view', () => {
  it('lists every page, ending conversations writes their recap, and deleting one can take its memories', async () => {
    const test = scenario();
    test.host.server.pageSize = 2;
    test.replies = [{ text: 'Noted.\n<<memory>>{"operations":[{"op":"add","kind":"fact","text":"They have a cat.","said":"I have a cat"}]}<</memory>>' }];
    const turn = (await test.turn({ message: 'I have a cat.' })).find(event => event.type === 'done');
    const conversationId = turn?.type === 'done' ? turn.turn.conversationId! : '';
    for (let index = 0; index < 4; index++) await test.sam.store.saveMemory(memory(`Memory ${index}`));
    expect(await test.sam.store.memories()).toHaveLength(5);

    await test.sam.endConversation(conversationId);
    const [listed] = await test.sam.conversations();
    expect(listed.recap).toBe(test.recap.text);
    const detail = await test.sam.conversation(conversationId);
    expect(detail?.turns.map(item => item.role)).toEqual(['person', 'assistant']);
    // Ended: the next message starts a new conversation
    expect((await test.turn({ message: 'Hi' })).find(event => event.type === 'done')).toEqual(expect.objectContaining({ turn: expect.objectContaining({ conversationId: expect.not.stringMatching(conversationId) }) }));

    await test.sam.store.editConversation(conversationId, { title: 'Cats' });
    expect((await test.sam.conversations()).find(item => item.id === conversationId)?.title).toBe('Cats');
    await test.sam.store.deleteConversation(conversationId, { withMemories: true });
    expect((await test.sam.store.memories()).map(item => item.value.text)).not.toContain('They have a cat.');
    expect(await test.sam.conversation(conversationId)).toBeNull();
  });

  it('an account without AI tables answers AI_STORE_NOT_ENABLED', async () => {
    const test = scenario();
    test.host.server.enabled = false;
    await expect(test.sam.store.memories()).rejects.toThrow('ai_store_not_enabled');
    const events = await test.turn({ message: 'Hi' });
    expect(events.find(event => event.type === 'error')).toEqual(expect.objectContaining({ message: 'ai_store_not_enabled' }));
  });
});
