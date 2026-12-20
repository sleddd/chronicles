import { describe, expect, it } from 'vitest';
import type { AboutYouAnswers, AiConversation, AiMemory } from '@chronicles/shared';
import { AiStore } from '../store/aiStore.js';
import { spreadEntries, withChosenInSettings } from '../summary/daily.js';
import { messagesOf, systemTextOf } from '../testing/fakeHost.js';
import { newId } from '../util/ids.js';
import { lastReply, MINUTE, scenario } from './helpers.js';

type Test = ReturnType<typeof scenario>;

const ANSWERS: AboutYouAnswers = {
  selections: { subjects: ['science', 'history'], avoidedSubjects: ['politics_society'] },
  freeText: { subjects: 'Star Trek', likes: 'coffee, long walks', dislikes: 'cilantro' },
};

const FULL_BLOCK = [
  '### What the person told you about themselves',
  'Interests: science, history, Star Trek',
  'Would rather not talk about: politics and society',
  'Likes: coffee, long walks',
  'Dislikes: cilantro',
  'Leave the subjects the person would rather not talk about alone: never bring them up unless the person does first.',
].join('\n');

const memory = (text: string): AiMemory =>
  ({ text, kind: 'fact', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false });

async function seedRecappedConversations(test: Test, count: number): Promise<void> {
  const store = new AiStore(test.host);
  for (let index = 1; index <= count; index++) {
    const value: AiConversation = { title: `Talk ${index}`, app: 'chronicles-web', summary: `Recap number ${index}.`, editedByPerson: false };
    await store.putConversation(newId(), 1, value, { startedAt: test.host.now().toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });
    test.host.advance(MINUTE);
  }
}

const summaryRequest = (test: Test): { system: string; material: string } => {
  const body = test.bodies('summary')[0];
  return { system: systemTextOf(body), material: messagesOf(body)[0].text };
};

describe('What they told Sam about themselves, in the Extended prompt', () => {
  it('goes in the memory section right after the owner\'s paragraph and before the summary, with the rather-not sentence', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    await test.turn({ message: 'Hello, how is it going today with you?' });
    const system = systemTextOf(lastReply(test));
    expect(system).toContain(FULL_BLOCK);
    const intro = system.indexOf('Below is what you know about the person.');
    const block = system.indexOf('### What the person told you about themselves');
    const summary = system.indexOf('(Nothing summarized yet.)');
    expect(intro).toBeGreaterThan(-1);
    expect(intro).toBeLessThan(block);
    expect(block).toBeLessThan(summary);
    expect(system.lastIndexOf('\n</memory>')).toBeGreaterThan(summary);
  });

  it('holds only the parts they answered; the rather-not sentence only when they named some', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = { selections: {}, freeText: { likes: 'Sourdough and rainy mornings' } };
    await test.turn({ message: 'Hello, how is it going today with you?' });
    const system = systemTextOf(lastReply(test));
    expect(system).toContain('### What the person told you about themselves\nLikes: Sourdough, rainy mornings\n\n(Nothing summarized yet.)');
    expect(system).not.toContain('Interests:');
    expect(system).not.toContain('Would rather not talk about:');
    expect(system).not.toContain('never bring them up unless');
  });

  it('is not there when nothing was answered', async () => {
    for (const answers of [null, { selections: {}, freeText: {} }] as (AboutYouAnswers | null)[]) {
      const test = scenario();
      test.host.aboutYouAnswers = answers;
      await test.turn({ message: 'Hello, how is it going today with you?' });
      expect(systemTextOf(lastReply(test))).not.toContain('told you about themselves');
    }
  });

  it('is Extended only: Standard has no memory and no about-you', async () => {
    const test = scenario({ mode: 'standard' });
    test.host.aboutYouAnswers = ANSWERS;
    await test.turn({ message: 'Hello' });
    const system = systemTextOf(lastReply(test));
    expect(system).not.toContain('told you about themselves');
    expect(system).not.toContain('cilantro');
    expect(await test.sam.systemPrompt()).not.toContain('cilantro');
  });

  it('shows in the prompt readout too', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    expect(await test.sam.systemPrompt()).toContain(FULL_BLOCK);
  });
});

describe('The daily summary writes a full, lasting background', () => {
  it('the writer gets the questionnaire, every memory, 10 recaps and 14 days of entries spread across topics, vision and topics', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    const store = new AiStore(test.host);
    await store.putMemory(newId(), 1, memory('They are building a journaling app called Chronicles.'));
    await store.putMemory(newId(), 1, memory('Their sister Jo lives nearby.'));
    await seedRecappedConversations(test, 12);
    // Twenty meals and one journal entry: no topic takes more than its share
    test.host.fakeChronicles.entries = [
      ...Array.from({ length: 20 }, (_, index) => ({ id: 100 + index, topic: 'Meals', date: `2026-12-${String(18 - (index % 10)).padStart(2, '0')}`, text: `Meal ${index}.` })),
      { id: 1, topic: 'Journal', date: '2026-12-06', text: 'Shipped the first version of the app.' },
    ];
    await test.sam.dailySummary({ force: true });

    const { system, material } = summaryRequest(test);
    expect(material).toContain([
      'What the person told Sam about themselves in Settings:',
      '- Interests: science, history, Star Trek',
      '- Likes: coffee, long walks',
      '- Dislikes: cilantro',
    ].join('\n'));
    // What they would rather not talk about is never material for the summary
    expect(material).not.toContain('politics');
    expect(material).not.toContain('Would rather not talk about');
    expect(material).toContain('They are building a journaling app called Chronicles.');
    expect(material).toContain('Their sister Jo lives nearby.');
    for (let index = 3; index <= 12; index++) expect(material).toContain(`Recap number ${index}.`);
    expect(material).not.toContain('Recap number 2.');
    expect(test.host.fakeChronicles.entryRequests[0].days).toBe(14);
    expect(material).toContain('Chronicles entries from the last 14 days');
    expect(material).toContain('Shipped the first version of the app.');
    expect(material.match(/· Meals:/g)).toHaveLength(5);
    expect(material).toContain('Their vision in Chronicles:\nCareer: build tools people love.');
    expect(material).toContain('Their topics in Chronicles:\nJournal, Meals');
    // The instructions: a comprehensive lasting profile, from everything; Settings answers left to the code
    expect(system).toContain('interestsAndBackground: a comprehensive, lasting profile of who the person is and what they do');
    expect(system).toContain('Everything the person keeps in Chronicles is Sam\'s memory');
    expect(system).toContain('are added to interestsAndBackground after your text, as they gave them');
  });

  it('adds their interests, likes and dislikes after the model\'s text, as they gave them, without repeating what it wrote', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    test.summary = { text: '{"interestsAndBackground":"Builds software and has a long-running love of Star Trek. Drinks coffee all day."}' };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.ok).toBe(true);
    const expected = 'Builds software and has a long-running love of Star Trek. Drinks coffee all day.\n\n'
      + 'Interests, from Settings: science, history.\nLikes, from Settings: long walks.\nDislikes, from Settings: cilantro.';
    expect(result.sections?.interestsAndBackground).toBe(expected);
    expect((await test.sam.store.userSummary())?.value.sections.interestsAndBackground).toBe(expected);
    // Run again: added once, never twice
    await test.sam.dailySummary({ force: true });
    expect((await test.sam.store.userSummary())?.value.sections.interestsAndBackground).toBe(expected);
  });

  it('writes the lines alone when the model wrote nothing for the section', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = { selections: { subjects: ['music'] }, freeText: {} };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.sections?.interestsAndBackground).toBe('Interests, from Settings: music.');
  });

  it('leaves the section alone when the person wrote it themselves', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    await test.sam.store.editUserSummarySection('interestsAndBackground', 'My own words about me.');
    test.summary = { text: '{"whereThingsStand":"Busy week."}' };
    const result = await test.sam.dailySummary({ force: true });
    expect(result.sections?.interestsAndBackground).toBe('My own words about me.');
    expect(result.sections?.whereThingsStand).toBe('Busy week.');
    expect(summaryRequest(test).system).not.toContain('are added to interestsAndBackground after your text');
  });

  it('keeps the last good summary when the writer fails, answers or not', async () => {
    const test = scenario();
    test.host.aboutYouAnswers = ANSWERS;
    test.summary = { text: '{"interestsAndBackground":"Builds software."}' };
    await test.sam.dailySummary({ force: true });
    const before = (await test.sam.store.userSummary())?.value.sections;
    test.summary = { text: 'not json' };
    const failed = await test.sam.dailySummary({ force: true });
    expect(failed.ok).toBe(false);
    expect((await test.sam.store.userSummary())?.value.sections).toEqual(before);
  });

  it('withChosenInSettings: whole words only, any case; nothing chosen changes nothing', () => {
    const about = { interests: ['art', 'Science'], ratherNotTalkAbout: ['politics'], likes: [], dislikes: [] };
    expect(withChosenInSettings('Loves partying and science.', about)).toBe('Loves partying and science.\n\nInterests, from Settings: art.');
    expect(withChosenInSettings('Text.', null)).toBe('Text.');
    expect(withChosenInSettings(undefined, { interests: [], ratherNotTalkAbout: ['politics'], likes: [], dislikes: [] })).toBeUndefined();
  });

  it('spreadEntries: newest first, at most so many per topic', () => {
    const entries = [
      ...Array.from({ length: 8 }, (_, index) => ({ id: index, topic: 'Meals', date: `2026-12-1${index}`, text: 'meal' })),
      { id: 50, topic: 'Journal', date: '2026-12-01', text: 'journal' },
    ];
    const spread = spreadEntries(entries, 10, 3);
    expect(spread.map(entry => entry.id)).toEqual([7, 6, 5, 50]);
  });
});
