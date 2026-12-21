import { describe, expect, it } from 'vitest';
import { messagesOf, systemTextOf } from '../testing/fakeHost.js';
import { SentAtFilter } from '../util/sentAtFilter.js';
import { doneOf, MINUTE, scenario, textOfEvents } from './helpers.js';

const HEADED = /^\[\w+day, \w+ \d+, \d+:\d+ [AP]M\] /;

describe('when each message was sent', () => {
  it('heads every message the model reads, theirs and the replies, each with its own time', async () => {
    const test = scenario();
    test.replies = [{ text: 'Reply one' }, { text: 'Reply two' }];
    const id = doneOf(await test.turn({ message: 'First message' })).conversationId!;
    test.host.advance(90 * MINUTE);
    await test.turn({ message: 'Second message', conversationId: id });
    const sent = messagesOf(test.bodies('reply')[1], true);
    expect(sent.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(sent.map(message => message.text.replace(HEADED, ''))).toEqual(['First message', 'Reply one', 'Second message']);
    for (const message of sent) expect(message.text).toMatch(HEADED);
    // An hour and a half apart, as they were sent
    const heading = (text: string) => text.slice(0, text.indexOf(']'));
    expect(heading(sent[0].text)).not.toBe(heading(sent[2].text));
    expect(systemTextOf(test.bodies('reply')[1])).toContain('Each message in this conversation begins with when it was sent, like [Saturday, December 19, 10:00 AM].');
  });

  it('a reply that starts with one has it taken off, as shown and as stored', async () => {
    const test = scenario();
    test.replies = [{ text: '[Saturday, December 19, 10:00 AM] Morning! How did you sleep?' }];
    const events = await test.turn({ message: 'Morning' });
    expect(textOfEvents(events)).toBe('Morning! How did you sleep?');
    expect(doneOf(events).text).toBe('Morning! How did you sleep?');
  });
});

describe('SentAtFilter', () => {
  const run = (chunks: string[], atReplyStart = true) => {
    const filter = new SentAtFilter(atReplyStart);
    return chunks.map(chunk => filter.push(chunk)).join('') + filter.finish();
  };

  it('takes a heading off the start, however it streams', () => {
    expect(run(['[Mon', 'day, December 21, 1:4', '7 PM] Hi', ' there'])).toBe('Hi there');
    expect(run(['  [Monday, December 21, 1:47 PM]   ', 'Hi'])).toBe('Hi');
  });

  it('leaves anything else alone: other brackets, a heading later on, or a call after a tool round', () => {
    expect(run(['[link] to the article'])).toBe('[link] to the article');
    expect(run(['Hi [Monday, December 21, 1:47 PM]'])).toBe('Hi [Monday, December 21, 1:47 PM]');
    expect(run(['[Monday, December 21, 1:47 PM] Hi'], false)).toBe('[Monday, December 21, 1:47 PM] Hi');
    expect(run(['[an aside that never closes and goes on and on for a long while'])).toBe('[an aside that never closes and goes on and on for a long while');
    expect(run(['[open'])).toBe('[open');
  });
});
