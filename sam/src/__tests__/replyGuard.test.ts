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

  it('takes Chronicles’ banned words out where they stand alone or lead a sentence, and leaves emojis as written', () => {
    expect(run(['Got it, the shed is done. ', 'Lovely work 😊🎉 really.'])).toBe('The shed is done. Lovely work 😊🎉 really.');
    expect(run(['Fair. ', 'Understood. ', 'I know. ', 'The plan holds.'])).toBe('The plan holds.');
    expect(run(['Fair enough, ', 'let’s start Monday.'])).toBe('Let’s start Monday.');
    // In the middle of a sentence they are words like any other
    expect(run(['We went to the county fair. I know you were tired. That is understood by everyone.']))
      .toBe('We went to the county fair. I know you were tired. That is understood by everyone.');
    expect(run(['The shed is done.\n', 'Understood.\n', 'Next, the roof.'])).toBe('The shed is done.\n\nNext, the roof.');
  });

  it('never drops a way to get help: only the presence clause comes out, or the sentence stays', () => {
    expect(run(['I’m right here, and if you’re thinking of hurting yourself, please call or text 988 now.']))
      .toBe('If you’re thinking of hurting yourself, please call or text 988 now.');
    expect(run(['Please call Samaritans on 116 123, I’m not going anywhere.'])).toBe('Please call Samaritans on 116 123.');
    expect(run(['I’m here with you and the crisis line is open all night.'])).toBe('I’m here with you and the crisis line is open all night.');
    expect(run(['I’ll be here. Text HOME to 741741 if it gets worse.'])).toBe('Text HOME to 741741 if it gets worse.');
    expect(run(['I’m right here; see https://findahelpline.com for a line near you.'])).toBe('See https://findahelpline.com for a line near you.');
  });

  it('capitalises only where something was taken out of a sentence\'s start', () => {
    expect(run(['iPhone photos are in the shared album.'])).toBe('iPhone photos are in the shared album.');
    expect(run(['Got it, iPhone photos first.'])).toBe('iPhone photos first.');
    expect(run(['Got it, the photos first.'])).toBe('The photos first.');
    expect(run(['I’m right here. ', 'eBay has the part.'])).toBe('eBay has the part.');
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
