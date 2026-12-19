import { describe, it, expect } from 'vitest';
import {
  addingTag, cleanMemoryTags, cleanTag, conversationFromSummary, entryTags, factTags, isoTime, letterFromSmith, localDayKey,
  memoryFromDontLearn, memoryFromFact, memoryIdFromEntry, noonOf, parseChroniclesTranscript, parseSavedChat, parseSmithTranscript,
  problemWith, readMemoryMetadata, readSmithEntry, textFromHtml, uuidFromEntry, whichSmithTopic, ENTRY_ID_PREFIX,
  type SmithConversationSummary, type SmithDontLearn, type SmithEntryReading, type SmithFact, type SmithLetter,
} from '@/utils/smithRecords';

// Every entry here is made up for the test

/** As Smith wrote an entry's content (SmithRecord.entry): paragraphs, lines kept with <br>, escaped. */
const smithHtml = (text: string) => text.split('\n\n')
  .map(paragraph => `<p>${paragraph.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`).join('');

/** As Smith wrote a transcript (ChroniclesShapes.html): one paragraph a line, blank lines dropped. */
const transcriptHtml = (text: string) => text.split('\n').filter(Boolean).map(line => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('');

const UPDATED = new Date('2026-06-10T08:30:00.000Z');
const SMITH_ID = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
const OTHER_ID = '9C858901-8A57-4791-81FE-4C455B099BC9';

const read = (topic: string, text: string, customFields?: Record<string, unknown>, entryId = 42): SmithEntryReading =>
  readSmithEntry({ content: smithHtml(text), metadata: customFields ? { _taxonomyId: 7, _customFields: customFields } : { _taxonomyId: 7 }, topic, entryId, updatedAt: UPDATED });

const as = <Kind extends SmithEntryReading['kind']>(reading: SmithEntryReading, kind: Kind) => {
  expect(reading.kind).toBe(kind);
  return reading as Extract<SmithEntryReading, { kind: Kind }>;
};

/** Swift's JSONEncoder date: seconds since 1 January 2001. */
const swiftDate = (iso: string) => new Date(iso).getTime() / 1000 - 978_307_200;

describe('text, tags, dates and ids', () => {
  it('HTML to text as Smith reads it: paragraphs apart by a blank line, line breaks kept, entities back', () => {
    expect(textFromHtml('<p>One &amp; two</p><p>Line<br>next &lt;3 &#39;x&#39; &nbsp;y</p>')).toBe('One & two\n\nLine\nnext <3 \'x\'  y');
    expect(textFromHtml('<h2>Title</h2><ul><li>a</li><li>b</li></ul>')).toBe('Title\n\na\n\nb');
    // "&amp;lt;" is the text "&lt;", not "<"
    expect(textFromHtml('<p>&amp;lt;</p>')).toBe('&lt;');
    expect(textFromHtml('<p>  </p><p></p>')).toBe('');
  });

  it('tags as Chronicles keeps them: tidy, each once, at most 20; memory tags lower case', () => {
    expect(cleanTag('  big \n  plans  ')).toBe('big plans');
    expect(cleanTag('x'.repeat(50))).toHaveLength(40);
    expect(entryTags({ tags: ['Chess', 'chess ', 3, '', 'Work'] })).toEqual(['Chess', 'Work']);
    expect(entryTags({ tags: Array.from({ length: 30 }, (_, index) => `t${index}`) })).toHaveLength(20);
    expect(cleanMemoryTags(['Chess', 'CHESS', 'Board Games'])).toEqual(['chess', 'board games']);
    expect(addingTag('chess', ['Chess'])).toEqual(['Chess']);
  });

  it('times: ISO with or without fractions, and Swift’s encoded dates', () => {
    expect(isoTime('2026-03-01T09:00:00Z')).toBe('2026-03-01T09:00:00.000Z');
    expect(isoTime('2026-03-01T09:00:00.250Z')).toBe('2026-03-01T09:00:00.250Z');
    expect(isoTime(swiftDate('2026-03-01T09:00:00.000Z'))).toBe('2026-03-01T09:00:00.000Z');
    expect(isoTime('yesterday')).toBeNull();
    expect(isoTime(undefined)).toBeNull();
  });

  it('a day at noon on this device’s clock', () => {
    const noon = noonOf('2026-05-01')!;
    expect(localDayKey(new Date(noon))).toBe('2026-05-01');
    expect(new Date(noon).getHours()).toBe(12);
    expect(noonOf('2026-02-30')).toBeNull();
    expect(noonOf('May 1')).toBeNull();
  });

  it('UUID.fromEntry exactly: "SM", the entry id in the last eight bytes, version 8', () => {
    expect(uuidFromEntry(42)).toBe('534d0000-0000-8000-8000-00000000002a');
    expect(uuidFromEntry(1_099_511_627_781)).toBe('534d0000-0000-8000-8000-010000000005');
    // A saved chat: the same, under its own prefix
    expect(uuidFromEntry(42, ENTRY_ID_PREFIX.savedChat)).toBe('53430000-0000-8000-8000-00000000002a');
  });

  it('a person-written memory’s id leads with its entry id (Sam names memories by their first eight characters)', () => {
    expect(memoryIdFromEntry(42)).toBe('0000002a-534d-8000-8000-00000000002a');
    expect(memoryIdFromEntry(43).slice(0, 8)).not.toBe(memoryIdFromEntry(42).slice(0, 8));
  });

  it('Smith’s topics by name, any case', () => {
    expect(whichSmithTopic(' ai memory ')).toBe('AI Memory');
    expect(whichSmithTopic('Smith Letters')).toBe('Smith letters');
    expect(whichSmithTopic('Letters')).toBeNull();
    expect(whichSmithTopic(null)).toBeNull();
  });
});

describe('reading Smith’s entries (SmithRecord.from)', () => {
  it('a fact Smith saved: every field', () => {
    const fact = as(read('AI Memory', 'Plays chess on Sundays', {
      smithKind: 'fact', smithId: SMITH_ID, tags: ['Interest', 'chess'], category: 'likes', section: 'Games', source: 'saidInChat',
      confirmed: false, createdAt: '2026-03-01T09:00:00.000Z', lastSeen: '2026-04-01T09:00:00Z',
      memoryMetadata: {
        subject: 'user', kinds: ['factual'], evidence: 'explicit', sourceRefs: ['x'], occurredAt: swiftDate('2026-02-20T18:00:00.000Z'),
        significance: 'meaningful', state: 'active', relatedIDs: [OTHER_ID, 'not-an-id'], supersedesID: OTHER_ID, mergedIDs: [OTHER_ID],
      },
      memoryRevisions: [{ text: 'old', recordedAt: 1, revisedAt: 2 }],
    }), 'fact');
    expect(fact).toMatchObject({
      id: SMITH_ID.toLowerCase(), idFromEntry: false, text: 'Plays chess on Sundays', category: 'likes', section: 'Games', source: 'saidInChat',
      confirmed: false, createdAt: '2026-03-01T09:00:00.000Z', updatedAt: UPDATED.toISOString(), tags: ['interest', 'chess'],
    });
    expect(fact.metadata).toEqual({
      subject: 'user', kinds: ['factual'], evidence: 'explicit', occurredAt: '2026-02-20T18:00:00.000Z', significance: 'meaningful', state: 'active',
      relatedIds: [OTHER_ID.toLowerCase()], supersedesId: OTHER_ID.toLowerCase(), mergedIds: [OTHER_ID.toLowerCase()],
    });
  });

  it('one they wrote in AI Memory themselves (no smithKind): a fact, noticed, unconfirmed, under the entry’s id', () => {
    const fact = as(read('AI Memory', 'Has a sister in Leeds', { source: 'addedByYou', confirmed: true }), 'fact');
    expect(fact).toMatchObject({ id: uuidFromEntry(42), idFromEntry: true, source: 'noticed', confirmed: false, category: 'aboutYou', createdAt: UPDATED.toISOString() });
    expect(fact.tags).toBeUndefined();
    // With no metadata at all
    expect(as(read('AI Memory', 'Likes tea'), 'fact').source).toBe('noticed');
  });

  it('a fact Smith saved with no source or confirmation: added by them, confirmed', () => {
    expect(as(read('AI Memory', 'x', { smithKind: 'fact', smithId: SMITH_ID }), 'fact')).toMatchObject({ source: 'addedByYou', confirmed: true });
    expect(as(read('AI Memory', 'x', { smithKind: 'fact', category: 'nonsense' }), 'fact').category).toBe('aboutYou');
  });

  it('in AI Memory, the tags of one they wrote say what it is', () => {
    expect(read('AI Memory', 'Dear you', { tags: ['Letter'] }).kind).toBe('letter');
    expect(read('AI Memory', 'Call the vet', { tags: ['reminder'] }).kind).toBe('reminder');
    expect(read('AI Memory', 'We talked', { tags: ['conversation', 'summary'] }).kind).toBe('conversation');
    // "conversation" alone is a memory's tag (conversational continuity), not a summary
    expect(read('AI Memory', 'Likes long chats', { tags: ['conversation'] }).kind).toBe('fact');
  });

  it('in an old topic, the topic says what it is; smithKind always wins', () => {
    expect(read('Smith letters', 'Dear you').kind).toBe('letter');
    expect(read('smith conversations', 'We talked').kind).toBe('conversation');
    expect(read('Smith reminders', 'Call the vet').kind).toBe('reminder');
    expect(read('Smith memories', 'Likes tea').kind).toBe('fact');
    expect(read('Smith letters', 'Likes tea', { smithKind: 'fact', smithId: SMITH_ID }).kind).toBe('fact');
    // Smith's letters in the topic first called "Letters" (smithKind says what they are)
    expect(read('Letters', 'Dear you', { smithKind: 'letter', smithId: SMITH_ID }).kind).toBe('letter');
  });

  it('change records, by topic, kind or tag; and an entry with no text', () => {
    expect(read('Smith changes', 'Moved the run to Friday').kind).toBe('change');
    expect(read('AI Memory', 'Moved the run', { smithKind: 'planChange', smithId: SMITH_ID }).kind).toBe('change');
    expect(read('AI Memory', 'Moved the run', { tags: ['Change'] }).kind).toBe('change');
    expect(readSmithEntry({ content: '<p> </p>', metadata: {}, topic: 'AI Memory', entryId: 1, updatedAt: UPDATED }).kind).toBe('empty');
  });

  it('a "won’t learn again" marker', () => {
    expect(as(read('AI Memory', 'Their old job', { smithKind: 'dontLearn', smithId: SMITH_ID, createdAt: '2026-01-02T03:04:05Z' }), 'dontLearn'))
      .toEqual({ kind: 'dontLearn', id: SMITH_ID.toLowerCase(), idFromEntry: false, marker: 'Their old job', createdAt: '2026-01-02T03:04:05.000Z' });
  });

  it('a letter: its paragraphs, date, their message, favourite, writer and title (60 characters at most)', () => {
    const letter = as(read('AI Memory', 'The seeds are in.\n\nMore soon.', {
      smithKind: 'letter', smithId: SMITH_ID, date: '2026-04-02T08:00:00.000Z', yourMessage: 'Write about spring', favorite: true,
      writerId: OTHER_ID, title: 'T'.repeat(80),
    }), 'letter');
    expect(letter).toMatchObject({ text: 'The seeds are in.\n\nMore soon.', date: '2026-04-02T08:00:00.000Z', yourMessage: 'Write about spring', favorite: true, writerId: OTHER_ID.toLowerCase() });
    expect(letter.title).toHaveLength(60);
    // No date: when it was made; no favourite: false
    expect(as(read('Smith letters', 'Hi', { createdAt: '2026-01-01T00:00:00Z' }), 'letter')).toMatchObject({ date: '2026-01-01T00:00:00.000Z', favorite: false });
  });

  it('a conversation summary: its day, or the day it was saved', () => {
    expect(as(read('AI Memory', 'We talked about the move.', { smithKind: 'conversation', smithId: SMITH_ID, day: '2026-05-01', noteIds: [OTHER_ID] }), 'conversation'))
      .toMatchObject({ day: '2026-05-01', text: 'We talked about the move.', noteIds: [OTHER_ID.toLowerCase()] });
    expect(as(read('Smith conversations', 'We talked.'), 'conversation').day).toBe(localDayKey(UPDATED));
  });

  it('a reminder is one line', () => {
    expect(as(read('AI Memory', 'Call\nthe vet', { smithKind: 'reminder', smithId: SMITH_ID, day: '2026-05-01' }), 'reminder').text).toBe('Call the vet');
  });

  it('the tags a fact carries: its own, or from its kind and section (Fact.allTags)', () => {
    const base: SmithFact = { kind: 'fact', id: SMITH_ID, idFromEntry: false, text: 'x', category: 'routines', source: 'saidInChat', confirmed: true, createdAt: '', updatedAt: '' };
    expect(factTags({ ...base, section: 'Mornings' })).toEqual(['routine', 'mornings']);
    expect(factTags({ ...base, tags: [] })).toEqual(['routine']);
    expect(factTags({ ...base, tags: ['run'] })).toEqual(['run']);
    expect(factTags({ ...base, category: 'smith' })).toEqual([]);
  });

  it('metadata that doesn’t read is left out field by field', () => {
    expect(readMemoryMetadata({ subject: 'nobody', state: 'odd', kinds: ['episodic', 3] })).toEqual({ kinds: ['episodic'] });
    expect(readMemoryMetadata('nope')).toBeUndefined();
  });
});

describe('into the AI store’s records', () => {
  const fact = (change: Partial<SmithFact> = {}): SmithFact => ({
    kind: 'fact', id: SMITH_ID.toLowerCase(), idFromEntry: false, text: 'Plays chess', category: 'likes', source: 'saidInChat', confirmed: true,
    createdAt: '2026-03-01T09:00:00.000Z', updatedAt: '2026-04-01T09:00:00.000Z', ...change,
  });

  it('a fact: text, tags with its kind’s tag, when it was saved, where it came from', () => {
    expect(memoryFromFact(fact({ tags: ['chess'] }), 11)).toEqual({
      text: 'Plays chess', kind: 'fact', tags: ['chess', 'preference'], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false,
      savedAt: '2026-03-01T09:00:00.000Z', movedFrom: { entryId: 11 },
    });
  });

  it('its kind: an event (life updates, an episodic or event kind, the event tag), a topic (unresolved, prospective), else a fact', () => {
    expect(memoryFromFact(fact({ category: 'updates' }), 1).kind).toBe('event');
    expect(memoryFromFact(fact({ metadata: { kinds: ['episodic'] } }), 1).kind).toBe('event');
    expect(memoryFromFact(fact({ tags: ['event'] }), 1).kind).toBe('event');
    expect(memoryFromFact(fact({ metadata: { state: 'unresolved' } }), 1).kind).toBe('topic');
    expect(memoryFromFact(fact({ metadata: { kinds: ['prospective'] } }), 1).kind).toBe('topic');
    expect(memoryFromFact(fact({ metadata: { kinds: ['factual'] } }), 1).kind).toBe('fact');
  });

  it('its state, subject, when it happened and its links', () => {
    expect(memoryFromFact(fact({ metadata: { state: 'superseded' } }), 1).state).toBe('superseded');
    expect(memoryFromFact(fact({ metadata: { state: 'historical' } }), 1).state).toBe('historical');
    expect(memoryFromFact(fact({ metadata: { state: 'active' } }), 1).state).toBe('current');
    expect(memoryFromFact(fact({ metadata: { subject: 'user' } }), 1).subject).toBeUndefined();
    expect(memoryFromFact(fact({ metadata: { subject: 'companion' } }), 1).subject).toBe('the assistant');
    expect(memoryFromFact(fact({ category: 'smith' }), 1).subject).toBe('the assistant');
    expect(memoryFromFact(fact({ metadata: { subject: 'shared' } }), 1).subject).toBe('the two of them');
    const linked = memoryFromFact(fact({ metadata: { occurredAt: '2026-02-20T18:00:00.000Z', relatedIds: [OTHER_ID.toLowerCase(), SMITH_ID.toLowerCase()], supersedesId: uuidFromEntry(9) } }), 1,
      id => (id === uuidFromEntry(9) ? memoryIdFromEntry(9) : id));
    expect(linked).toMatchObject({ occurredAt: '2026-02-20T18:00:00.000Z', relatedIds: [OTHER_ID.toLowerCase()], supersedesId: memoryIdFromEntry(9) });
  });

  it('private stays private; added or edited by them is theirs', () => {
    expect(memoryFromFact(fact({ category: 'sensitive', tags: ['health'] }), 1).tags).toEqual(['health', 'private']);
    const full = Array.from({ length: 20 }, (_, index) => `t${index}`);
    expect(memoryFromFact(fact({ category: 'sensitive', tags: full }), 1).tags).toContain('private');
    expect(memoryFromFact(fact({ source: 'addedByYou' }), 1)).toMatchObject({ source: 'person', editedByPerson: true });
    expect(memoryFromFact(fact({ source: 'editedByYou' }), 1)).toMatchObject({ source: 'person', editedByPerson: true });
    expect(memoryFromFact(fact({ source: 'noticed' }), 1)).toMatchObject({ source: 'conversation', editedByPerson: false });
  });

  it('a "won’t learn again" marker: a critical memory, theirs', () => {
    const marker: SmithDontLearn = { kind: 'dontLearn', id: SMITH_ID, idFromEntry: false, marker: 'Their old job', createdAt: '2026-01-02T03:04:05.000Z' };
    expect(memoryFromDontLearn(marker, 5)).toEqual({
      text: 'Their old job', kind: 'critical', tags: ['dont-learn'], state: 'current', relatedIds: [], source: 'person', editedByPerson: true,
      savedAt: '2026-01-02T03:04:05.000Z', movedFrom: { entryId: 5 },
    });
  });

  it('a letter keeps its title, words, day, their message and favourite; no character', () => {
    const letter: SmithLetter = { kind: 'letter', id: SMITH_ID, idFromEntry: false, date: '2026-04-02T08:00:00.000Z', text: 'Dear you', favorite: true, yourMessage: 'Hi', writerId: OTHER_ID, title: 'Spring', updatedAt: '' };
    expect(letterFromSmith(letter, 3)).toEqual({ title: 'Spring', body: 'Dear you', editedByPerson: false, writtenAt: '2026-04-02T08:00:00.000Z', yourMessage: 'Hi', favorite: true, movedFrom: { entryId: 3 } });
    expect(letterFromSmith({ ...letter, title: undefined, yourMessage: undefined }, 3)).not.toHaveProperty('yourMessage');
    expect(letterFromSmith({ ...letter, title: undefined }, 3).title).toBe('');
  });

  it('a conversation summary: on its day at noon, the summary as its recap, no turns', () => {
    const summary: SmithConversationSummary = { kind: 'conversation', id: SMITH_ID, idFromEntry: false, day: '2026-05-01', text: 'We talked.', updatedAt: '2026-05-02T10:00:00.000Z' };
    const shaped = conversationFromSummary(summary, 4);
    expect(shaped).toEqual({
      conversation: { title: '', app: 'mac', summary: 'We talked.', editedByPerson: false, movedFrom: { entryId: 4 } },
      startedAt: noonOf('2026-05-01'), endedAt: noonOf('2026-05-01'),
    });
  });

  it('says what won’t fit the store', () => {
    expect(problemWith('memory', memoryFromFact(fact({ text: 'x'.repeat(2_001) }), 1))).toMatch(/too long/);
    expect(problemWith('memory', memoryFromFact(fact(), 1))).toBeNull();
  });
});

describe('saved chats: the two transcript formats', () => {
  it('Chronicles’ "/save chat": bold You / AI lines before each turn, paragraphs and line breaks kept', () => {
    const html = '<p><strong>You</strong></p><p>How are the tomatoes?</p>'
      + '<p><strong>AI</strong></p><p>Growing well.</p><p>Water them &amp; wait.<br>Every day.</p>'
      + '<p><strong>You</strong></p><p>Thanks</p>';
    expect(parseChroniclesTranscript(html)).toEqual({
      format: 'chronicles',
      turns: [
        { role: 'person', content: 'How are the tomatoes?' },
        { role: 'assistant', content: 'Growing well.\n\nWater them & wait.\nEvery day.' },
        { role: 'person', content: 'Thanks' },
      ],
    });
    expect(parseSavedChat(html, ['Sam'])?.format).toBe('chronicles');
  });

  it('Chronicles’ format: nothing before the first header, and no headers at all, is not a transcript', () => {
    expect(parseChroniclesTranscript('<p>Notes</p><p><strong>You</strong></p><p>Hi</p>')).toBeNull();
    expect(parseChroniclesTranscript('<p>Just a note</p>')).toBeNull();
  });

  it('Smith’s: "Me:" and the assistant’s name, a message running on over the lines after it', () => {
    const html = transcriptHtml('Me: Morning.\nSam: Good morning.\nHow did you sleep?\nMe: Badly.\nThe neighbours: loud.\nSam: Sorry to hear it.');
    expect(parseSmithTranscript(html, ['Sam'])).toEqual({
      format: 'smith',
      turns: [
        { role: 'person', content: 'Morning.' },
        { role: 'assistant', content: 'Good morning.\nHow did you sleep?' },
        { role: 'person', content: 'Badly.\nThe neighbours: loud.' },
        { role: 'assistant', content: 'Sorry to hear it.' },
      ],
    });
  });

  it('Smith’s, under the name the assistant was given, or "Smith" from before names', () => {
    const named = transcriptHtml('Me: Hi Juniper.\nJuniper: Hello.');
    expect(parseSmithTranscript(named, ['Juniper', 'Sam', 'Smith'])?.turns.map(turn => turn.role)).toEqual(['person', 'assistant']);
    const old = transcriptHtml('Me: Hi.\nSmith: Hello & welcome.');
    expect(parseSavedChat(old, ['Sam', 'Smith'])?.turns[1]).toEqual({ role: 'assistant', content: 'Hello & welcome.' });
  });

  it('Smith’s, read only when it starts with a speaker and both spoke (a name not known is never folded into their words)', () => {
    expect(parseSmithTranscript(transcriptHtml('Me: Hi.\nHenry: Hello.'), ['Sam', 'Smith'])).toBeNull();
    expect(parseSmithTranscript(transcriptHtml('A title\nMe: Hi.\nSam: Hello.'), ['Sam'])).toBeNull();
    expect(parseSmithTranscript('', ['Sam'])).toBeNull();
  });
});
