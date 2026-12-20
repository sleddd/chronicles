import { describe, expect, it } from 'vitest';
import { ReplyGuard, announcesPresence } from '../util/replyGuard.js';
import { scenario, textOfEvents } from './helpers.js';

const run = (chunks: string[], name = 'Sam') => {
  const guard = new ReplyGuard(name);
  return chunks.map(chunk => guard.push(chunk)).join('') + guard.finish();
};

describe('Extended reply guard', () => {
  it('drops a sentence announcing presence (the reply the owner got), streamed or whole', () => {
    expect(run(['Hey, Sam’s right here in the conversation. I’ll keep it short.'])).toBe('I’ll keep it short.');
    expect(run(['Hey, Sam’s ri', 'ght here in the conv', 'ersation. ', 'The shed looks done.'])).toBe('The shed looks done.');
    expect(run(['The pharmacy mess is maddening. I’m not going anywhere. Tell me what they said.'])).toBe('The pharmacy mess is maddening. Tell me what they said.');
    for (const sentence of ['I’m right here.', 'I am here with you.', 'I’ll be here whenever.', 'We can just sit with it.', 'Juniper is here for you.']) {
      expect(announcesPresence(sentence, 'Juniper')).toBe(true);
    }
    for (const sentence of ['Here is the plan.', 'The store is right here on Main Street.', 'Present the slides first.']) {
      expect(announcesPresence(sentence, 'Sam')).toBe(false);
    }
  });

  it('takes Chronicles’ banned words out and keeps one emoji at most', () => {
    expect(run(['Got it, the shed is done. ', 'Lovely work 😊🎉 really.'])).toBe('The shed is done. Work 😊 really.');
  });

  it('applies to Extended replies, never to Standard', async () => {
    const extended = scenario();
    extended.replies = [{ chunks: ['I’m right here. ', 'The shed looks great.'] }];
    expect(textOfEvents(await extended.turn({ message: 'Finished the shed' }))).toBe('The shed looks great.');
    const standard = scenario({ mode: 'standard' });
    standard.replies = [{ text: 'I’m right here. The shed looks great.' }];
    expect(textOfEvents(await standard.turn({ message: 'Finished the shed' }))).toBe('I’m right here. The shed looks great.');
  });
});
