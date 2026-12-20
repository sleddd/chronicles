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

describe('"friend" as an address is never said', () => {
  const run = (chunks: string[]) => {
    const filter = new NeverSayFilter();
    return chunks.map(chunk => filter.push(chunk)).join('') + filter.finish();
  };
  const whole = (text: string) => run([text]);
  const byChar = (text: string) => run([...text]);

  it('the rule is in the Extended prompt', async () => {
    const test = scenario({ mode: 'extended' });
    await test.turn({ message: 'hey' });
    const system = systemTextOf(test.bodies('reply')[0]);
    expect(system).toContain('Never call the person, or anyone else, "friend"');
    expect(system).not.toContain('"friend," "listen"');
  });

  const cases: [string, string][] = [
    ['Hey friend! How was the market?', 'Hey! How was the market?'],
    ['Hey, friend. How was the market?', 'Hey. How was the market?'],
    ['Hi there, friend! Good to see you.', 'Hi there! Good to see you.'],
    ['Hello my friend, how are you?', 'Hello, how are you?'],
    ['That is a big win, my friend!', 'That is a big win!'],
    ['You did it, friend.', 'You did it.'],
    ['Thanks, friends!', 'Thanks!'],
    ['Oh, my dear friend. That is hard.', 'Oh. That is hard.'],
    ['Friend, listen. You earned this.', 'Listen. You earned this.'],
    ['Good news. My friend, you did it!', 'Good news. You did it!'],
    ['As your friend, I would rest tonight.', 'I would rest tonight.'],
    ['Well, hey back, friend, I was thinking.', 'Well, I was thinking.'],
    ['Nice work, friend', 'Nice work'],
  ];
  it('takes it out, whole or a character at a time', () => {
    for (const [said, shown] of cases) {
      expect(whole(said)).toBe(shown);
      expect(byChar(said)).toBe(shown);
    }
  });
  it('leaves "friend" as an ordinary word alone', () => {
    for (const text of [
      'Did your friend Sarah like the gift?',
      'Well, friends can be tricky.',
      'You and a friend of yours went hiking.',
      'That sounds friendly, girl.',
      'Call Sam, he is a good friend to you.',
    ]) {
      expect(whole(text)).toBe(text);
      expect(byChar(text)).toBe(text);
    }
  });
  it('never reaches the reply, in either mode', async () => {
    for (const mode of ['standard', 'extended'] as const) {
      const test = scenario({ mode });
      test.replies = [{ chunks: ['Hey fri', 'end! You did it, my fr', 'iend. ', 'Tell me about the shed.'] }];
      const events = await test.turn({ message: 'hey' });
      expect(textOfEvents(events)).toBe('Hey! You did it. Tell me about the shed.');
    }
  });
});

describe('the memory note is considered near the reply', () => {
  it('every Extended turn asks it to consider one, never to force one', async () => {
    const test = scenario({ mode: 'extended' });
    await test.turn({ message: 'dont call me friedn' });
    expect(systemTextOf(test.bodies('reply')[0])).toContain('Before you finish, consider whether');
    expect(systemTextOf(test.bodies('reply')[0])).toContain('never make up a memory to fill it');
  });
});
