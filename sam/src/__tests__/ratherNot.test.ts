import { describe, expect, it } from 'vitest';
import type { AiMemory } from '@chronicles/shared';
import { AiStore } from '../store/aiStore.js';
import { ratherNotBlock, ratherNotSubjects } from '../prompts/systemPrompt.js';
import { isRatherNot, MEMORY_TOOLS, RATHER_NOT_TAG } from '../prompts/extendedPrompt.js';
import { systemTextOf } from '../testing/fakeHost.js';
import { newId, shortId } from '../util/ids.js';
import { lastReply, scenario } from './helpers.js';

const memory = (text: string, extra: Partial<AiMemory> = {}): AiMemory =>
  ({ text, kind: 'topic', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false, ...extra });

const memoryNote = (operations: unknown[]) => `<<memory>>${JSON.stringify({ operations })}<</memory>>`;

describe('Subjects the person turned down', () => {
  it('the memory note is told to remember them, tagged rather-not, and to retire one they take back', () => {
    expect(MEMORY_TOOLS).toContain('When {person} says they don\'t want to talk about something, or turns down a subject you brought up');
    expect(MEMORY_TOOLS).toContain(`"tags":["${RATHER_NOT_TAG}"]`);
    expect(MEMORY_TOOLS).toContain('If they later say they\'re happy to talk about it again, retire that memory.');
  });

  it('lists only current memories tagged rather-not (any case), each once', () => {
    const subjects = ratherNotSubjects([
      { value: memory('They would rather not talk about their job search.', { tags: ['rather-not'] }) },
      { value: memory('They would rather not talk about their job search.', { tags: ['Rather-Not'] }) },
      { value: memory('They would rather not talk about their ex.', { tags: ['RATHER-NOT'], state: 'historical' }) },
      { value: memory('They grow tomatoes.', { kind: 'fact' }) },
    ]);
    expect(subjects).toEqual(['They would rather not talk about their job search.']);
    expect(isRatherNot(['garden', ' rather-not '])).toBe(true);
    expect(ratherNotBlock([])).toBeNull();
  });

  it('a decline in conversation is saved as a rather-not memory', async () => {
    const test = scenario();
    test.replies = [{ text: `Fair enough.\n${memoryNote([{
      op: 'add', kind: 'topic', subject: 'work', text: 'They would rather not talk about work.', tags: ['rather-not'], said: 'I don\'t want to talk about work',
    }])}` }];
    await test.turn({ message: 'I don\'t want to talk about work right now.' });
    const saved = (await test.sam.store.memories()).find(item => item.value.text === 'They would rather not talk about work.');
    expect(saved?.value.tags).toEqual(['rather-not']);
  });

  it('every Extended reply carries them in the memory section, with the rule', async () => {
    const test = scenario();
    const store = new AiStore(test.host);
    await store.putMemory(newId(), 1, memory('They would rather not talk about work.', { tags: ['rather-not'] }));
    await store.putMemory(newId(), 1, memory('They would rather not talk about their ex.', { tags: ['rather-not'], state: 'historical' }));
    await store.putMemory(newId(), 1, memory('They grow tomatoes.', { kind: 'fact' }));
    await test.turn({ message: 'Hello, how is it going today with you?' });
    const system = systemTextOf(lastReply(test));
    expect(system).toContain([
      '### What the person has said they don\'t want to talk about',
      '- They would rather not talk about work.',
      'Never bring these up again unless the person does first.',
    ].join('\n'));
    expect(system).not.toContain('They would rather not talk about their ex.');
    const intro = system.indexOf('Below is what you know about the person.');
    const block = system.indexOf('### What the person has said they don\'t want to talk about');
    expect(intro).toBeGreaterThan(-1);
    expect(intro).toBeLessThan(block);
    expect(block).toBeLessThan(system.lastIndexOf('\n</memory>'));
  });

  it('is not there with none, nor in Standard', async () => {
    const extended = scenario();
    await extended.turn({ message: 'Hello, how is it going today with you?' });
    expect(systemTextOf(lastReply(extended))).not.toContain('don\'t want to talk about\n');
    const standard = scenario({ mode: 'standard' });
    await standard.turn({ message: 'Hello, how is it going today with you?' });
    expect(systemTextOf(lastReply(standard))).not.toContain('### What the person has said they don\'t want to talk about');
  });

  it('the daily tidying never changes one', async () => {
    const test = scenario();
    const store = new AiStore(test.host);
    const kept = await store.putMemory(newId(), 1, memory('They would rather not talk about work.', { tags: ['rather-not'] }));
    test.tidy = { text: JSON.stringify({ operations: [
      { op: 'historical', ids: [shortId(kept.id)], reason: 'old' },
      { op: 'update', ids: [shortId(kept.id)], text: 'They talk about work now.', reason: 'reworded' },
    ] }) };
    await test.sam.dailySummary({ force: true });
    const after = (await test.sam.store.memories()).find(item => item.id === kept.id);
    expect(after?.value).toEqual(kept.value);
  });
});
