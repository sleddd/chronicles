import { describe, expect, it } from 'vitest';
import type { AiConversation } from '@chronicles/shared';
import { AiStore } from '../store/aiStore.js';
import { RECAPS_PER_RUN, titlesFrom } from '../summary/conversations.js';
import { newId } from '../util/ids.js';
import { messagesOf } from '../testing/fakeHost.js';
import { doneOf, MINUTE, scenario, stepsOf } from './helpers.js';

type Test = ReturnType<typeof scenario>;

/** A stored conversation with turns, as an app would have left it (no recap or title unless given). */
async function seedConversation(test: Test, options: {
  turns?: string[]; value?: Partial<AiConversation>; summarizedThroughSeq?: number; recapCurrent?: boolean;
} = {}): Promise<string> {
  const store = new AiStore(test.host);
  const id = newId();
  const value: AiConversation = { title: '', app: 'chronicles-web', summary: '', editedByPerson: false, ...options.value };
  await store.putConversation(id, 1, value, { startedAt: test.host.now().toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });
  let previous: string | null = null;
  const turns = options.turns ?? ['I planted tomatoes today.'];
  for (let index = 0; index < turns.length; index++) {
    const role: 'person' | 'assistant' = index % 2 === 0 ? 'person' : 'assistant';
    const turn = { role, content: turns[index], memoryChanges: [] };
    const sealed = await store.appendTurnRow(id, newId(), index + 1, turn, previous);
    previous = sealed.ciphertext;
  }
  if (options.recapCurrent || options.summarizedThroughSeq !== undefined) {
    const row = (await store.conversationRows()).find(candidate => candidate.id === id)!;
    await store.putConversation(id, row.version + 1, value, {
      startedAt: row.startedAt, endedAt: null, summarizedThroughSeq: options.summarizedThroughSeq ?? turns.length,
      summaryUpdatedAt: test.host.now().toISOString(),
    });
  }
  test.host.advance(MINUTE);
  return id;
}

async function stored(test: Test, id: string): Promise<AiConversation> {
  const store = new AiStore(test.host);
  const row = (await store.conversationRows()).find(candidate => candidate.id === id)!;
  return (await store.openConversation(row)).value;
}

describe('Update now brings conversations up to date', () => {
  it('a conversation without a recap gets one, then a title; the summary is written after', async () => {
    const test = scenario();
    const id = await seedConversation(test, { turns: ['I planted tomatoes today.', 'Which kind?'] });
    test.titles = { text: '{"titles":[{"number":1,"title":"Planting tomatoes."}]}' };
    const result = await test.sam.dailySummary({ force: true });
    expect(result).toEqual(expect.objectContaining({ ok: true, recapped: 1, titled: 1 }));
    expect(await stored(test, id)).toEqual(expect.objectContaining({ summary: test.recap.text, title: 'Planting tomatoes', editedByPerson: false }));
    // The recap is the usual one, from the conversation's turns; the titles come from the recaps, on the light model
    expect(messagesOf(test.bodies('recap')[0])[0].text).toContain('The conversation:\nThem: I planted tomatoes today.');
    const titles = test.bodies('titles');
    expect(titles).toHaveLength(1);
    expect(titles[0].model).toBe('claude-haiku-5-5');
    expect(messagesOf(titles[0])[0].text).toBe(`<conversation number="1">\n${test.recap.text}\n</conversation>`);
    expect(test.host.usage.find(call => call.model === 'claude-haiku-5-5' && call.purpose === 'recap')).toBeDefined();
    // In order: recaps, titles, then tidying and the summary (which reads the new recap)
    const kinds = test.host.providerBodies.map(body => (body === titles[0] ? 'titles' : test.bodies('recap').includes(body) ? 'recap' : test.bodies('summary').includes(body) ? 'summary' : 'other'));
    expect(kinds).toEqual(['recap', 'titles', 'summary']);
    expect(JSON.stringify(test.bodies('summary')[0])).toContain(test.recap.text);

    // Up to date now: nothing is written again
    const again = await test.sam.dailySummary({ force: true });
    expect(again).toEqual(expect.objectContaining({ ok: true, recapped: 0, titled: 0 }));
    expect(test.bodies('recap')).toHaveLength(1);
    expect(test.bodies('titles')).toHaveLength(1);
  });

  it('a recap behind its last turn is brought up to date from the turns since', async () => {
    const test = scenario();
    const id = await seedConversation(test, { turns: ['First.', 'Reply.'], value: { summary: 'They talked about the move.', title: 'The move' }, recapCurrent: true });
    const store = new AiStore(test.host);
    const turns = await store.turnRows(id);
    await store.appendTurnRow(id, newId(), 3, { role: 'person', content: 'The boxes came today.', memoryChanges: [] }, turns[1].ciphertext);
    test.host.advance(MINUTE);
    const result = await test.sam.dailySummary({ force: true });
    expect(result).toEqual(expect.objectContaining({ ok: true, recapped: 1, titled: 0 }));
    const sent = messagesOf(test.bodies('recap')[0])[0].text;
    expect(sent).toContain('Summary so far:\nThey talked about the move.');
    expect(sent).toContain('The conversation continues:\nThem: The boxes came today.');
    expect(sent).not.toContain('First.');
    expect(await stored(test, id)).toEqual(expect.objectContaining({ summary: test.recap.text, title: 'The move' }));
  });

  it('an empty recap is written from the first turn, whatever the row says it covers', async () => {
    const test = scenario();
    const id = await seedConversation(test, { turns: ['Hello there.', 'Hi.'], summarizedThroughSeq: 2 });
    const result = await test.sam.dailySummary({ force: true });
    expect(result.recapped).toBe(1);
    expect(messagesOf(test.bodies('recap')[0])[0].text).toContain('Them: Hello there.');
    expect((await stored(test, id)).summary).toBe(test.recap.text);
  });

  it('what the person wrote is kept; every conversation still gets a title, from its opening lines or its date', async () => {
    const test = scenario();
    const edited = await seedConversation(test, { value: { editedByPerson: true } });
    const editedTitle = await seedConversation(test, { value: { title: 'Mine', editedByPerson: true, summary: 'Their own words.' } });
    const store = new AiStore(test.host);
    const empty = newId();
    await store.putConversation(empty, 1, { title: '', app: 'ios', summary: '', editedByPerson: false },
      { startedAt: test.host.now().toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });
    const result = await test.sam.dailySummary({ force: true });
    expect(result).toEqual(expect.objectContaining({ recapped: 0, titled: 2 }));
    expect(test.bodies('recap')).toEqual([]);
    // The edited one has no recap and no title: its title is written from its opening lines, its (empty) recap kept
    const titles = test.bodies('titles');
    expect(titles).toHaveLength(1);
    expect(messagesOf(titles[0])[0].text).toBe('<conversation number="1">\nThem: I planted tomatoes today.\n</conversation>');
    expect(await stored(test, edited)).toEqual(expect.objectContaining({ summary: '', title: 'Planting the garden', editedByPerson: true }));
    expect(await stored(test, editedTitle)).toEqual(expect.objectContaining({ summary: 'Their own words.', title: 'Mine' }));
    // Nothing to read at all: titled by its date, with no call
    expect(await stored(test, empty)).toEqual(expect.objectContaining({ summary: '' }));
    expect((await stored(test, empty)).title).toMatch(/^Conversation on \S/);
  });

  it('at most 25 recaps a run, newest first; the rest next time. Titles go in one call for the batch', async () => {
    const test = scenario();
    const ids: string[] = [];
    for (let index = 0; index < RECAPS_PER_RUN + 2; index++) ids.push(await seedConversation(test, { turns: [`Conversation ${index}.`] }));
    const first = await test.sam.dailySummary({ force: true });
    expect(first.recapped).toBe(RECAPS_PER_RUN);
    expect(test.bodies('recap')).toHaveLength(RECAPS_PER_RUN);
    // The two oldest wait
    expect((await stored(test, ids[0])).summary).toBe('');
    expect((await stored(test, ids[1])).summary).toBe('');
    expect((await stored(test, ids[2])).summary).toBe(test.recap.text);
    expect(messagesOf(test.bodies('recap')[0])[0].text).toContain(`Conversation ${RECAPS_PER_RUN + 1}.`);
    // One title call for all of them: the 25 from their recaps, the two still waiting from their opening lines
    // (the model titled the first only here)
    expect(test.bodies('titles')).toHaveLength(1);
    expect(messagesOf(test.bodies('titles')[0])[0].text.match(/<conversation number="\d+">/g)).toHaveLength(RECAPS_PER_RUN + 2);
    expect(first.titled).toBe(1);

    const second = await test.sam.dailySummary({ force: true });
    expect(second.recapped).toBe(2);
    expect((await stored(test, ids[0])).summary).toBe(test.recap.text);
  });

  it('a failed recap or title call is reported without losing the rest; the summary is still written', async () => {
    const test = scenario();
    await seedConversation(test, { turns: ['One.'] });
    test.recap = { status: 500 };
    const failedRecap = await test.sam.dailySummary({ force: true });
    expect(failedRecap.ok).toBe(false);
    expect(failedRecap.problem).toContain('1 conversation recap couldn\'t be written');
    // The title doesn't wait for the recap: it is written from the opening lines
    expect(failedRecap).toEqual(expect.objectContaining({ recapped: 0, titled: 1, compiledAt: expect.any(String) }));
    expect(test.bodies('summary')).toHaveLength(1);

    await seedConversation(test, { turns: ['Two.'] });
    test.recap = { text: 'They said one thing.' };
    test.titles = { status: 500 };
    const failedTitles = await test.sam.dailySummary({ force: true });
    expect(failedTitles.ok).toBe(false);
    expect(failedTitles.problem).toContain('Conversation titles couldn\'t be written');
    expect(failedTitles).toEqual(expect.objectContaining({ recapped: 2, titled: 0, compiledAt: expect.any(String) }));
    expect(test.bodies('summary')).toHaveLength(2);
  });

  it('the recap step stops after three failures, the rest waiting for next time', async () => {
    const test = scenario();
    for (let index = 0; index < 5; index++) await seedConversation(test, { turns: [`Conversation ${index}.`] });
    test.recap = { status: 500 };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.problem).toContain('3 conversation recaps couldn\'t be written');
    // Each recap is tried twice
    expect(test.bodies('recap')).toHaveLength(6);
  });

  it('titles from the answer: numbered, cleaned, one per number, only for the conversations asked about', () => {
    const titles = titlesFrom('{"titles":[{"number":3,"title":"\\"Moving house.\\""},{"number":2,"title":"First"},{"number":2,"title":"Again"},{"number":9,"title":"Out of range"},{"number":1,"title":""}]}', 3);
    // Number 2 came back twice, so which title was meant can't be told: left for next time
    expect([...titles]).toEqual([[3, 'Moving house']]);
    expect(titlesFrom('not json', 3).size).toBe(0);
  });
});

describe('A new conversation is titled straight after its first exchange', () => {
  it('from the opening lines, on the light model; later turns leave the title alone', async () => {
    const test = scenario();
    test.replies = [{ text: 'Tomatoes! Which kind?' }, { text: 'Good choice.' }];
    const events = await test.turn({ message: 'I planted tomatoes today.' });
    const done = doneOf(events);
    const titles = test.bodies('titles');
    expect(titles).toHaveLength(1);
    expect(titles[0].model).toBe('claude-haiku-5-5');
    expect(messagesOf(titles[0])[0].text).toBe('<conversation number="1">\nThem: I planted tomatoes today.\nSam: Tomatoes! Which kind?\n</conversation>');
    expect(stepsOf(events).find(step => step.step === 'title')).toEqual(expect.objectContaining({ ok: true, detail: 'titled "Planting the garden"' }));
    expect((await stored(test, done.conversationId!)).title).toBe('Planting the garden');

    await test.turn({ message: 'Cherry ones.', conversationId: done.conversationId });
    expect(test.bodies('titles')).toHaveLength(1);
  });

  it('a failed title never holds the reply back, and the next turn tries again', async () => {
    const test = scenario();
    test.titles = { status: 500 };
    const events = await test.turn({ message: 'I planted tomatoes today.' });
    expect(events[events.length - 1].type).toBe('done');
    expect(stepsOf(events).find(step => step.step === 'title')).toEqual(expect.objectContaining({ ok: false }));
    const id = doneOf(events).conversationId!;
    expect((await stored(test, id)).title).toBe('');

    test.titles = { text: '{"titles":[{"number":1,"title":"Tomatoes in the garden"}]}' };
    await test.turn({ message: 'Cherry ones.', conversationId: id });
    expect((await stored(test, id)).title).toBe('Tomatoes in the garden');
  });

  it('Standard keeps no conversations, so nothing is titled', async () => {
    const test = scenario({ mode: 'standard' });
    await test.turn({ message: 'I planted tomatoes today.' });
    expect(test.bodies('titles')).toEqual([]);
  });
});
