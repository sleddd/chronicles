import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

describe('"Hey back, friend" is banned', () => {
  // (Standard sends Chronicles' own prompt unchanged; the filter below still takes the phrase out of its replies)
  for (const mode of ['extended'] as const) {
    it(`${mode}: the rule is in every prompt`, async () => {
      const test = scenario({ mode });
      await test.turn({ message: 'hey' });
      expect(systemTextOf(test.bodies('reply')[0])).toContain('Never say "Hey back" or "Hey back, friend"');
    });
  }
});

import { NeverSayFilter } from '../util/neverSay.js';
import { textOfEvents } from './helpers.js';

describe('the filter takes the phrase out, however it streams', () => {
  const run = (chunks: string[]) => {
    const filter = new NeverSayFilter();
    return chunks.map(chunk => filter.push(chunk)).join('') + filter.finish();
  };
  it('removes it whole, split across chunks, in any case, with or without "friend"', () => {
    expect(run(['Hey back, friend! So, the shed?'])).toBe('So, the shed?');
    expect(run(['He', 'y ba', 'ck, fri', 'end. ', 'How was the market?'])).toBe('How was the market?');
    expect(run(['HEY BACK! Good to see you.'])).toBe('Good to see you.');
    expect(run(['Well, hey back, friend, I was thinking.'])).toBe('Well, I was thinking.');
  });
  it('leaves everything else alone', () => {
    expect(run(['Hey, ', 'look at you back at it.'])).toBe('Hey, look at you back at it.');
    expect(run(['They came back hey'])).toBe('They came back hey');
  });
  it('never reaches the reply, in either mode', async () => {
    for (const mode of ['standard', 'extended'] as const) {
      const test = scenario({ mode });
      test.replies = [{ chunks: ['Hey ba', 'ck, friend! ', 'Tell me about the shed.'] }];
      const events = await test.turn({ message: 'hey' });
      expect(textOfEvents(events)).toBe('Tell me about the shed.');
    }
  });
});
