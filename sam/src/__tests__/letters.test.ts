import { describe, expect, it } from 'vitest';
import { LETTER_KINDS, letterWriterSchema, type AiLetter, type AiMemory, type LetterWriter } from '@chronicles/shared';
import { allergenWords, cleanTitle, letterFaults, reviewLetters, triviaOpening, withoutEmoji, withoutGreeting, withoutName } from '../letters/letterMemory.js';
import { BUILT_IN_RULES, NO_TRIVIA_RULE, SIGN_OFFS, framing, letterSystemPrompt } from '../prompts/letterTexts.js';
import { AiStore } from '../store/aiStore.js';
import { newId } from '../util/ids.js';
import { messagesOf, systemTextOf } from '../testing/fakeHost.js';
import { MINUTE, scenario } from './helpers.js';

const writerOf = (fields: Partial<LetterWriter> = {}): LetterWriter => letterWriterSchema.parse({ id: newId(), ...fields });
const systemOf = (body: Record<string, unknown>) => systemTextOf(body);
const askOf = (body: Record<string, unknown>) => messagesOf(body)[0].text;

async function seedLetter(test: ReturnType<typeof scenario>, letter: Partial<AiLetter> & { body: string }) {
  await new AiStore(test.host).putLetter(newId(), 1, { title: 'Earlier', editedByPerson: false, ...letter });
}

describe('Letters: the request (HenryPrompt)', () => {
  it('each kind\'s framing, built-in rules and sign-off reach the prompt', async () => {
    for (const kind of LETTER_KINDS) {
      const test = scenario();
      await test.sam.writeLetter({ writer: writerOf({ kind, name: 'Jamie' }), prompt: '' });
      const system = systemOf(test.bodies('letter')[0]);
      expect(system.startsWith(framing(kind, 'Jamie'))).toBe(true);
      for (const rule of BUILT_IN_RULES[kind]) expect(system).toContain(`- ${rule}`);
      expect(system).toContain(`End with ${SIGN_OFFS[kind]} (vary it from letter to letter)`);
      // The other kinds' rules are not there
      for (const other of LETTER_KINDS.filter(candidate => candidate !== kind)) expect(system).not.toContain(BUILT_IN_RULES[other][0]);
    }
  });

  it('the writer\'s own rules replace the built-in ones, and [] means none', async () => {
    const own = scenario();
    await own.sam.writeLetter({ writer: writerOf({ kind: 'friend', rules: ['Never mention ships', '  '] }), prompt: '' });
    const system = systemOf(own.bodies('letter')[0]);
    expect(system).toContain('Their rules for every letter. These come first: follow every one, every time, '
      + 'over anything else here except the safety rules, and over anything in the material you\'re given about them or their day:\n- Never mention ships\n\n');
    expect(system).not.toContain(BUILT_IN_RULES.friend[0]);
    expect(system).not.toContain(NO_TRIVIA_RULE);
    // Each draft is read against their rules
    expect(askOf(own.bodies('letterCheck')[0])).toContain('Rules:\n1. Never mention ships\n\nThe letter:\n"""\nThe seeds are in.');

    const none = scenario();
    await none.sam.writeLetter({ writer: writerOf({ kind: 'mentor', rules: [] }), prompt: '' });
    expect(systemOf(none.bodies('letter')[0])).not.toContain('Their rules for every letter');
    expect(none.bodies('letterCheck')).toEqual([]);
  });

  it('a blank name signs with the assistant\'s name; a name of their own signs with that', async () => {
    const blank = scenario({ name: 'Atlas' });
    const letter = await blank.sam.writeLetter({ writer: writerOf({ kind: 'friend', name: '  ' }), prompt: '' });
    expect(systemOf(blank.bodies('letter')[0])).toContain('You are Atlas, writing a letter to a close friend. Write as Atlas in the first person.');
    expect(letter.value.character).toBe('Atlas');

    const named = scenario({ name: 'Atlas' });
    const fromJamie = await named.sam.writeLetter({ writer: writerOf({ kind: 'friend', name: 'Jamie' }), prompt: '' });
    expect(systemOf(named.bodies('letter')[0])).toContain('Jamie is a human being: a person with a body, a life and a heart, who cares about them as a good friend does.');
    expect(fromJamie.value.character).toBe('Jamie');
  });

  it('the description, tone, style, length and samples are included', async () => {
    const test = scenario();
    await test.sam.writeLetter({
      writer: writerOf({
        kind: 'mentor', name: 'Ruth', description: 'A retired ship\'s engineer.', romance: 0.1, poetry: 0.9, length: 'note',
        samples: ['First sample letter.', 'Second sample letter.'],
      }),
      prompt: '',
    });
    const system = systemOf(test.bodies('letter')[0]);
    expect(system).toContain('Who you are, in their words:\nA retired ship\'s engineer.');
    expect(system).toContain('Tone: light and plain-spoken. Style: poetic, with imagery. Length: a short note of 3 to 5 sentences.');
    expect(system).toContain('Letters in your voice, for consistency (don\'t repeat them):\nExample 1:\nFirst sample letter.\n\nExample 2:\nSecond sample letter.');
    expect(system).toContain('speak as an equal who respects them and believes in where they\'re going');
  });

  it('no writer: the assistant itself, a love letter with the kind\'s preset tone and built-in rules', () => {
    const system = letterSystemPrompt(writerOf(), 'Sam');
    expect(system).toContain('You are Sam, writing a letter to the person you love.');
    expect(system).toContain('Tone: romantic. Style: lightly lyrical. Length: a letter of about 150 to 250 words.');
    expect(system).toContain(BUILT_IN_RULES.love[0]);
    expect(system).not.toContain('Who you are, in their words');
    expect(system).not.toContain('Letters in your voice');
  });

  it('the message: the time where they are, what is known about them, and what they wrote', async () => {
    const test = scenario();
    await test.sam.store.editUserSummarySection('people', 'Their brother lives by the harbour.');
    await new AiStore(test.host).putMemory(newId(), 1, {
      text: 'Allergic to peanuts.', kind: 'critical', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false,
    } satisfies AiMemory);
    await test.sam.writeLetter({ writer: writerOf({ kind: 'friend' }), prompt: '  Tell me about your week.  ' });
    const ask = askOf(test.bodies('letter')[0]);
    expect(ask.startsWith('Never use their name or any term of endearment. Write to them simply as "you".\n\n'
      + 'Where they are it is Saturday, December 19, 10:00 AM: morning.')).toBe(true);
    expect(ask).toContain('They are allergic to: Allergic to peanuts.. Never offer, make, bring, plan or mention giving them anything with these in it.');
    expect(ask).toContain('Things you know about them:\n### People\nTheir brother lives by the harbour.');
    expect(ask).toContain('They wrote to you:\nTell me about your week.\n\nWrite your reply.');
    const empty = scenario();
    await empty.sam.writeLetter({ prompt: '' });
    expect(askOf(empty.bodies('letter')[0]).endsWith('Write them a letter.')).toBe(true);
  });

  it('draws on their day only when the writer asks to and the host gives Chronicles access', async () => {
    const withAccess = scenario({ chronicles: true });
    await withAccess.sam.writeLetter({ writer: writerOf({ drawOnMyDay: true }), prompt: '' });
    expect(askOf(withAccess.bodies('letter')[0])).toContain('What\'s going on in their life lately (general):\nDentist at 3 PM.');
    expect(withAccess.host.fakeChronicles.calls).toEqual(['today']);

    const notAsked = scenario({ chronicles: true });
    await notAsked.sam.writeLetter({ writer: writerOf({ drawOnMyDay: false }), prompt: '' });
    expect(askOf(notAsked.bodies('letter')[0])).not.toContain('lately (general)');
    expect(notAsked.host.fakeChronicles.calls).toEqual([]);

    const noAccess = scenario({ chronicles: false });
    await noAccess.sam.writeLetter({ writer: writerOf({ drawOnMyDay: true }), prompt: '' });
    expect(askOf(noAccess.bodies('letter')[0])).not.toContain('lately (general)');
    expect(noAccess.host.fakeChronicles.calls).toEqual([]);
  });

  it('only in Extended', async () => {
    const test = scenario({ mode: 'standard' });
    await expect(test.sam.writeLetter({ prompt: 'A letter' })).rejects.toThrow('ai_store_not_enabled');
    expect(test.host.providerBodies).toEqual([]);
  });
});

describe('Letters: what is saved', () => {
  it('saves the writer\'s id, picture, title, body, when it was written and what they wrote', async () => {
    const test = scenario();
    const writer = writerOf({ kind: 'friend', name: 'Jamie', wallpaper: 'own-12-sunset-dock' });
    test.letterTitle = { text: 'Title: "The Seeds Are In."' };
    const letter = await test.sam.writeLetter({ writer, prompt: 'How is the garden?' });
    expect(letter.value).toEqual({
      title: 'The Seeds Are In', body: 'The seeds are in.\n\nWith love,\nSam', character: 'Jamie', writerId: writer.id,
      wallpaper: 'own-12-sunset-dock', editedByPerson: false, writtenAt: test.host.now().toISOString(), yourMessage: 'How is the garden?',
    });
    const [stored] = await test.sam.store.letters();
    expect(stored.value.writerId).toBe(writer.id);
    expect(test.host.usage.map(call => call.purpose)).toEqual(['letter', 'letter', 'letter']);
  });

  it('a title they gave is kept (no title call); an unusable title falls back to its first words', async () => {
    const given = scenario();
    const letter = await given.sam.writeLetter({ prompt: '', title: 'For the move' });
    expect(letter.value.title).toBe('For the move');
    expect(given.bodies('letterTitle')).toEqual([]);

    const unusable = scenario();
    unusable.letterTitle = { text: 'A title that runs on for far too many words to be one' };
    const fallback = await unusable.sam.writeLetter({ prompt: '' });
    expect(fallback.value.title).toBe('The seeds are in. With…');
  });

  it('a declined letter is counted and nothing is saved', async () => {
    const test = scenario();
    test.letters = [{ stopReason: 'refusal' }];
    await expect(test.sam.writeLetter({ prompt: 'A letter' })).rejects.toThrow('declined');
    expect(test.host.refusals).toBe(1);
    expect(await test.sam.store.letters()).toEqual([]);
  });
});

describe('Letters: checked, rewritten and kept fresh (HenryWriter, LetterMemory)', () => {
  it('a draft that opens with trivia is written again, with the reason named', async () => {
    const test = scenario();
    test.letters = [
      { text: 'In 1923, a man in Vienna built a clock that ran for a century.\n\nTalk soon,\nJamie' },
      { text: 'The kettle clicked off and I thought of the walk we took.\n\nTalk soon,\nJamie' },
    ];
    const letter = await test.sam.writeLetter({ writer: writerOf({ kind: 'friend', name: 'Jamie' }), prompt: '' });
    const drafts = test.bodies('letter');
    expect(drafts).toHaveLength(2);
    expect(askOf(drafts[1])).toContain('\n\nAn earlier draft of this letter was thrown away because it opened with a fact, a date or someone else\'s story '
      + 'instead of with the two of you. Write a completely new letter that does none of that.');
    expect(letter.value.body).toBe('The kettle clicked off and I thought of the walk we took.\n\nTalk soon,\nJamie');
  });

  it('the trivia opening is checked only while the no-trivia rule is among their rules', async () => {
    const test = scenario();
    test.letters = [{ text: 'In 1923, a man in Vienna built a clock.\n\nBest,\nRuth' }];
    await test.sam.writeLetter({ writer: writerOf({ kind: 'mentor', rules: ['Keep it short'] }), prompt: '' });
    expect(test.bodies('letter')).toHaveLength(1);
  });

  it('a broken rule of theirs is named in the rewrite; after two rewrites the least faulty draft is kept', async () => {
    const test = scenario();
    test.letterCheck = { text: '{"broken":[{"rule":1,"where":"the harbour line"}]}' };
    test.letters = [
      { text: 'The harbour was full of ships. Are you well? Are you sleeping?\n\nTalk soon,\nJamie' },
      { text: 'The harbour was full of ships again.\n\nTalk soon,\nJamie' },
      { text: 'Ships, ships. Do you sail? Do you swim?\n\nTalk soon,\nJamie' },
    ];
    const letter = await test.sam.writeLetter({ writer: writerOf({ kind: 'friend', name: 'Jamie', rules: ['Never mention ships'] }), prompt: '' });
    const drafts = test.bodies('letter');
    expect(drafts).toHaveLength(3);
    expect(askOf(drafts[1])).toContain('because it asked more than one question; broke the rule "Never mention ships" (the harbour line).');
    expect(letter.value.body).toBe('The harbour was full of ships again.\n\nTalk soon,\nJamie');
  });

  it('this writer\'s earlier letters: their openings and closings are named, and details used twice are off limits', async () => {
    const test = scenario();
    const writer = writerOf({ kind: 'friend', name: 'Jamie' });
    test.host.advance(-2 * 24 * 60 * MINUTE);
    await seedLetter(test, { writerId: writer.id, body: 'The lighthouse was lit when I passed.\n\nTalk soon,\nJamie', writtenAt: test.host.now().toISOString() });
    test.host.advance(24 * 60 * MINUTE);
    await seedLetter(test, { writerId: writer.id, body: 'I walked out to the lighthouse again.\nThe gulls were loud.\n\nYour friend,\nJamie', writtenAt: test.host.now().toISOString() });
    // Another writer's letters are theirs, not this one's
    await seedLetter(test, { writerId: newId(), body: 'The orchard was heavy with pears. The orchard again.\n\nAll my love,\nSam' });
    await seedLetter(test, { body: 'The orchard at dusk.\n\nWith love,\nSam' });
    test.host.advance(24 * 60 * MINUTE);
    test.letters = [
      { text: 'I keep thinking of the lighthouse.\n\nTalk soon,\nJamie' },
      { text: 'The bakery on the corner reopened.\n\nCheers,\nJamie' },
    ];
    const letter = await test.sam.writeLetter({ writer, prompt: '' });
    const [first, second] = test.bodies('letter');
    expect(askOf(first)).toContain('Already written about in earlier letters, so never mention any of these again, in any form or by any other word for them: lighthouse.');
    expect(askOf(first)).toContain('How your recent letters began and ended. Use a different opening line and closing line:\n'
      + '- began "I walked out to the lighthouse again.", ended "Your friend, Jamie"\n'
      + '- began "The lighthouse was lit when I passed.", ended "Talk soon, Jamie"');
    expect(askOf(first)).not.toContain('orchard');
    expect(askOf(second)).toContain('mentioned lighthouse, which earlier letters already covered');
    expect(letter.value.body).toBe('The bakery on the corner reopened.\n\nCheers,\nJamie');
  });

  it('what they wrote today is never off limits', () => {
    const review = reviewLetters({ letters: ['The lighthouse.\n\nJamie', 'The lighthouse again.\n\nJamie'], facts: [], theirMessage: 'Tell me about the lighthouse' });
    expect(review.offLimits).toEqual([]);
  });

  it('their name, a greeting and emoji are taken out whatever else', async () => {
    const test = scenario();
    test.host.personDisplayName = 'Maya';
    test.letters = [{ text: 'My love,\nI keep thinking of the walk, Maya. 🌿\n\nAll my love,\nSam' }];
    const letter = await test.sam.writeLetter({ prompt: '' });
    // Rewritten twice (a greeting, an endearment, their name), then cleaned
    expect(test.bodies('letter')).toHaveLength(3);
    expect(askOf(test.bodies('letter')[1])).toContain('used a term of endearment; opened with a greeting; used their name');
    expect(letter.value.body).toBe('I keep thinking of the walk.\n\nAll my love,\nSam');
    // Their name is never sent
    expect(JSON.stringify(test.bodies('letter')[0])).not.toContain('Maya');
  });

  it('something they are allergic to is caught and written again', async () => {
    const test = scenario();
    await new AiStore(test.host).putMemory(newId(), 1, {
      text: 'Allergic to eggs.', kind: 'critical', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false,
    });
    test.letters = [
      { text: 'I made us an omelette in my head this morning.\n\nWith love,\nSam' },
      { text: 'I set out two cups this morning.\n\nWith love,\nSam' },
    ];
    const letter = await test.sam.writeLetter({ prompt: '' });
    expect(askOf(test.bodies('letter')[1])).toContain('mentioned omelette, which they are allergic to');
    expect(letter.value.body).toBe('I set out two cups this morning.\n\nWith love,\nSam');
  });
});

describe('LetterMemory, as Smith checks it', () => {
  it('trivia openings are caught; openings about the two of you are not', () => {
    for (const opening of ['In 1923, a man in Vienna built a clock.', 'In the 18th century, sailors carried letters for years.',
      'Did you know octopuses have three hearts?', 'Fun fact: honey never spoils.',
      'Rilke once wrote that love is two solitudes.', 'Marie Curie kept her notebooks for decades.',
      'The Romans believed the heart held the soul.', 'There\'s a word in Portuguese for missing someone.',
      'On this day in history, the first letter crossed the ocean.', 'Apparently, otters hold hands.']) {
      expect(triviaOpening(opening), opening).toBe(true);
    }
    for (const opening of ['I keep thinking about the way you laughed in the kitchen.', 'The night you said my name like that, I stayed awake.',
      'You once said the rain sounded like applause.', 'When I wake up, the first thing I want is you.',
      'There is nowhere I would rather be than next to you.', 'Some mornings I reach for you before I\'m awake.',
      'Yesterday I called your name across the yard.', 'What I said last night still stands.', 'Nobody said it would be easy to write this.']) {
      expect(triviaOpening(opening), opening).toBe(false);
    }
  });

  it('faults, name and greeting, as LetterFaults reads them', () => {
    expect(letterFaults('Goodnight, love.\n\nAll my love,\nSam', null)).toEqual(['used a term of endearment']);
    expect(letterFaults('What I feel is love. My heart aches.\n\nAll my love,\nSam', null)).toEqual([]);
    expect(letterFaults('You are amazing. Everything happens for a reason.\n\nBest,\nRuth', null)).toEqual(['flattered them', 'used a platitude']);
    expect(letterFaults('Will you come? I hope so.\n\nBest,\nRuth', 'Will')).toEqual([]);
    expect(withoutName('Will, the tide is out. I thought of you, Will.', 'Will')).toBe('the tide is out. I thought of you.');
    expect(withoutGreeting('Dearest, the tide is out.')).toBe('The tide is out.');
    expect(withoutEmoji('The tide is out 🌊.\nSee you 👋🏽 soon.')).toBe('The tide is out.\nSee you soon.');
  });

  it('allergens with the foods made from them; titles cleaned', () => {
    expect(allergenWords(['Has a severe peanut allergy since childhood'])).toEqual(['peanut', 'groundnut']);
    expect(allergenWords(['Allergic to eggs and latex'])).toEqual(expect.arrayContaining(['egg', 'mayonnaise', 'latex']));
    expect(cleanTitle('"A Quiet Progress."')).toBe('A Quiet Progress');
    expect(cleanTitle('Title: On Rest\nmore')).toBe('On Rest');
    expect(cleanTitle('')).toBeNull();
  });
});

describe("letters keep Smith's safety", () => {
  it('a sign of risk adds the letter safe rules; none without it', async () => {
    const { scenario } = await import('./helpers.js');
    const { LETTER_SAFE_RULES } = await import('../prompts/letterTexts.js');
    const { systemTextOf } = await import('../testing/fakeHost.js');
    for (const touchesRisk of [true, false]) {
      const test = scenario();
      await test.sam.writeLetter({ prompt: 'Write me something for tonight.', touchesRisk });
      const draft = test.bodies('letter')[0];
      expect(systemTextOf(draft).includes(LETTER_SAFE_RULES)).toBe(touchesRisk);
    }
  });
});
