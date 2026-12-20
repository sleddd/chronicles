import { describe, expect, it } from 'vitest';
import type { AiMemory } from '@chronicles/shared';
import { AiStore } from '../store/aiStore.js';
import { newId } from '../util/ids.js';
import { doneOf, HOUR, scenario, stepsOf, textOfEvents } from './helpers.js';

const usageEvents = (events: { type: string }[]) => events.filter((event): event is { type: 'usage'; call: import('@chronicles/shared').ModelCallUsage } => event.type === 'usage');

describe('Usage', () => {
  it('a turn records every model call (tool rounds too), sums them on the turn and stores the sum on the sealed turn', async () => {
    const test = scenario();
    test.replies = [
      { toolCalls: [{ name: 'today', input: {} }], tokens: { input: 2000, output: 50, cacheWrite: 1500 } },
      { text: 'Dentist at 3.', tokens: { input: 300, output: 40, cacheRead: 1500 } },
    ];
    const events = await test.turn({ message: 'What is on today?' });
    const turn = doneOf(events);
    // The new conversation's title is the light model's call, recorded apart from the chat
    const all = usageEvents(events).map(event => event.call);
    expect(all.map(call => call.purpose)).toEqual(['chat', 'chat', 'recap']);
    const calls = all.filter(call => call.purpose === 'chat');
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.purpose === 'chat' && call.turnId === turn.assistantTurnId && call.provider === 'anthropic' && call.model === 'claude-sonnet-5-5')).toBe(true);
    expect(test.host.usage).toEqual(all);
    // Cache tokens are counted apart, and priced at their own rates
    expect(calls[0].tokens).toEqual({ input: 2000, output: 50, cacheWrite: 1500, cacheRead: 0 });
    expect(calls[1].tokens).toEqual({ input: 300, output: 40, cacheWrite: 0, cacheRead: 1500 });
    expect(calls[0].costUsd).toBeCloseTo((2000 * 3 + 50 * 15 + 1500 * 3.75) / 1e6, 10);
    expect(calls[1].costUsd).toBeCloseTo((300 * 3 + 40 * 15 + 1500 * 0.3) / 1e6, 10);
    expect(turn.usage).toEqual({
      tokens: { input: 2300, output: 90, cacheWrite: 1500, cacheRead: 1500 },
      costUsd: expect.closeTo(calls[0].costUsd! + calls[1].costUsd!, 10),
      provider: 'anthropic', model: 'claude-sonnet-5-5',
    });
    const stored = test.host.server.turns.get(turn.conversationId!)!.map(row => test.host.peek(row.ciphertext) as { usage?: unknown });
    expect(stored[1].usage).toEqual(turn.usage);
    // Never in what the person sees
    expect(textOfEvents(events)).toBe('Dentist at 3.');
    expect(turn.text).not.toMatch(/token|\$/);
  });

  it('Standard records usage too', async () => {
    const test = scenario({ mode: 'standard' });
    const events = await test.turn({ message: 'Hi' });
    expect(test.host.usage).toHaveLength(1);
    expect(test.host.usage[0]).toEqual(expect.objectContaining({ purpose: 'chat', provider: 'anthropic', tokens: { input: 1000, output: 100, cacheWrite: 0, cacheRead: 0 } }));
    expect(test.host.usage[0].turnId).toMatch(/^[0-9a-f-]{36}$/);
    expect(doneOf(events).usage.tokens.input).toBe(1000);
    expect(test.host.server.log).toEqual([]);
  });

  it('a model without a price costs null, and so does a turn with such a call', async () => {
    const test = scenario();
    test.host.priceTable = {};
    const turn = doneOf(await test.turn({ message: 'Hi' }));
    expect(test.host.usage[0].costUsd).toBeNull();
    expect(turn.usage.costUsd).toBeNull();
  });

  it('a refused reply is still counted', async () => {
    const test = scenario();
    test.replies = [{ stopReason: 'refusal' }];
    await test.turn({ message: 'Hi' });
    expect(test.host.usage).toHaveLength(1);
  });

  it('a usage record that fails doesn\'t break the turn: it is reported as a failed step', async () => {
    const test = scenario();
    test.host.usageFails = true;
    const events = await test.turn({ message: 'Hi' });
    expect(doneOf(events).text).toBe('Hello there.');
    expect(stepsOf(events).find(step => !step.ok)).toEqual(expect.objectContaining({ step: 'infer', detail: expect.stringContaining('Usage not recorded') }));
  });

  it('every purpose reports its usage: recap, daily summary, tidying and letters', async () => {
    const test = scenario();
    // Recap: the 10th turn
    for (let exchange = 1; exchange <= 5; exchange++) await test.turn({ message: `Message ${exchange}` });
    const recapCall = test.host.usage.find(call => call.purpose === 'recap');
    expect(recapCall).toEqual(expect.objectContaining({ model: 'claude-haiku-5-5', costUsd: expect.any(Number) }));
    expect(recapCall?.turnId).toBeUndefined();

    // Daily summary and tidying (two memories to tidy)
    const store = new AiStore(test.host);
    const memory = (text: string): AiMemory => ({ text, kind: 'fact', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false });
    await store.putMemory(newId(), 1, memory('They grow tomatoes.'));
    await store.putMemory(newId(), 1, memory('They grow peppers.'));
    await test.sam.dailySummary({ force: true });
    expect(test.host.usage.filter(call => call.purpose === 'tidy')).toHaveLength(1);
    expect(test.host.usage.filter(call => call.purpose === 'dailySummary')).toEqual([expect.objectContaining({ model: 'claude-sonnet-5-5' })]);

    // A letter: the draft, the check against the kind's rules, and its title
    await test.sam.writeLetter({ prompt: 'A letter' });
    expect(test.host.usage.filter(call => call.purpose === 'letter')).toHaveLength(3);
  });

  it('a recap brought up to date when a new conversation starts is reported in that turn', async () => {
    const test = scenario();
    await test.turn({ message: 'One' });
    test.host.advance(5 * HOUR);
    const events = await test.turn({ message: 'Two' });
    // The last conversation's recap, the reply, then the new conversation's title
    expect(usageEvents(events).map(event => event.call.purpose)).toEqual(['recap', 'chat', 'recap']);
  });

  it('OpenAI\'s cached tokens are counted as cache reads, not twice', async () => {
    const test = scenario();
    test.host.info = { provider: 'openai', model: 'gpt-6-luna', lightModel: 'gpt-6-luna', aiUserId: 'anon' };
    test.host.priceTable = { 'gpt-6-luna': { input: 1, output: 4, cacheRead: 0.25 } };
    test.replies = [{ text: 'Hi.', tokens: { input: 400, output: 20, cacheRead: 600 } }];
    await test.turn({ message: 'Hi' });
    expect(test.host.usage[0]).toEqual(expect.objectContaining({ provider: 'openai', tokens: { input: 400, output: 20, cacheWrite: 0, cacheRead: 600 } }));
    expect(test.host.usage[0].costUsd).toBeCloseTo((400 * 1 + 20 * 4 + 600 * 0.25) / 1e6, 10);
  });

  it('Bedrock\'s usage is read', async () => {
    const test = scenario();
    test.host.info = { provider: 'bedrock', model: 'anthropic.claude-sonnet-5-5', lightModel: 'x', aiUserId: 'anon' };
    test.replies = [{ text: 'Hi.', tokens: { input: 10, output: 5, cacheRead: 7, cacheWrite: 3 } }];
    await test.turn({ message: 'Hi' });
    expect(test.host.usage[0]).toEqual(expect.objectContaining({ provider: 'bedrock', tokens: { input: 10, output: 5, cacheWrite: 3, cacheRead: 7 }, costUsd: null }));
  });
});
