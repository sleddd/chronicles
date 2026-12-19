import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { doneOf, scenario, textOfEvents } from './helpers.js';

const PROMPT = 'You are In-App AI, the assistant built into Chronicles, a private, end-to-end encrypted personal journal.\nRules…';

describe("Standard with Chronicles' own assistant prompt", () => {
  it('sends the app-built prompt unchanged, with no tools and nothing of Sam', async () => {
    const test = scenario({ mode: 'standard' });
    test.replies = [{ text: 'Here is a thought about your week.' }];
    const events = await test.turn({ message: 'Hi', standardSystemPrompt: PROMPT, openChat: [] });
    const body = test.bodies('reply')[0];
    expect(systemTextOf(body)).toBe(PROMPT);
    expect(body.tools ?? []).toEqual([]);
    expect(textOfEvents(events)).toBe('Here is a thought about your week.');
  });

  it('keeps the house style: one rewrite without banned phrases, then removal, and at most one emoji', async () => {
    const test = scenario({ mode: 'standard' });
    test.replies = [{ text: 'Got it! That sounds lovely 😊🎉' }, { text: 'That sounds great 😊🎉' }];
    const events = await test.turn({ message: 'I finished the shed', standardSystemPrompt: PROMPT, openChat: [] });
    expect(test.bodies('reply')).toHaveLength(2);
    expect(textOfEvents(events)).toBe('That sounds great 😊');
    expect(doneOf(events).text).toBe('That sounds great 😊');
  });

  it('cleans the reply when the rewrite still uses a banned phrase', async () => {
    const test = scenario({ mode: 'standard' });
    test.replies = [{ text: 'Got it, the shed is done.' }, { text: 'Got it, the shed is done.' }];
    const events = await test.turn({ message: 'Shed done', standardSystemPrompt: PROMPT, openChat: [] });
    expect(textOfEvents(events)).toBe('The shed is done.');
  });
});
