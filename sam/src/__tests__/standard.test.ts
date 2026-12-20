import { describe, expect, it } from 'vitest';
import { AI_STORE_NOT_ENABLED } from '@chronicles/shared';
import { messagesOf, systemTextOf } from '../testing/fakeHost.js';
import { doneOf, errorOf, scenario, STANDARD_TEST_PROMPT, stepsOf, textOfEvents } from './helpers.js';

describe('Standard mode (the default)', () => {
  it('uses only the open chat: never the AI store, never Chronicles, nothing saved', async () => {
    const test = scenario({ mode: 'standard' });
    test.replies = [{ text: 'Good to hear about the garden.' }];
    const events = await test.turn({
      message: 'The tomatoes came up.',
      openChat: [{ role: 'person', content: 'I planted a garden.' }, { role: 'assistant', content: 'What did you plant?' }],
    });
    const turn = doneOf(events);
    expect(turn.conversationId).toBeUndefined();
    expect(turn.memoryChanges).toEqual([]);
    expect(textOfEvents(events)).toBe('Good to hear about the garden.');
    expect(test.host.server.log).toEqual([]);
    expect(test.host.fakeChronicles.calls).toEqual([]);
    expect(stepsOf(events).map(step => step.step)).toEqual(['build', 'infer']);

    const [body] = test.host.providerBodies;
    expect(messagesOf(body)).toEqual([
      { role: 'user', text: 'I planted a garden.' },
      { role: 'assistant', text: 'What did you plant?' },
      { role: 'user', text: 'The tomatoes came up.' },
    ]);
    // Chronicles' own prompt, unchanged, and no tools at all
    expect(systemTextOf(body)).toBe(STANDARD_TEST_PROMPT);
    expect(body.tools ?? []).toEqual([]);
  });

  it('without Chronicles\' prompt (the app always sends it) the turn stops: nothing is sent', async () => {
    const test = scenario({ mode: 'standard' });
    const events = await test.turn({ message: 'Hi', standardSystemPrompt: undefined });
    expect(errorOf(events)).toEqual(expect.objectContaining({ retryable: false }));
    expect(stepsOf(events)).toEqual([expect.objectContaining({ step: 'build', ok: false })]);
    expect(test.host.providerBodies).toEqual([]);
  });

  it('never touches host.chronicles even when the host gives one, and strips a stray memory note', async () => {
    const test = scenario({ mode: 'standard', chronicles: true });
    test.replies = [{ text: 'Sure.\n\n<<memory>>{"operations":[{"op":"add","kind":"fact","text":"x","said":"Hi"}]}<</memory>>' }];
    const events = await test.turn({ message: 'Hi' });
    expect(doneOf(events).text).toBe('Sure.');
    expect(test.host.fakeChronicles.calls).toEqual([]);
    expect(test.host.server.log).toEqual([]);
  });

  it('regenerates from the open chat without its last reply', async () => {
    const test = scenario({ mode: 'standard' });
    await test.turn({ regenerate: true, openChat: [{ role: 'person', content: 'Tell me a joke.' }, { role: 'assistant', content: 'Old joke.' }] });
    expect(messagesOf(test.host.providerBodies[0])).toEqual([{ role: 'user', text: 'Tell me a joke.' }]);
  });

  it('the store, letters, conversations and the daily summary are not there', async () => {
    const test = scenario({ mode: 'standard' });
    await expect(test.sam.store.memories()).rejects.toThrow(AI_STORE_NOT_ENABLED);
    await expect(test.sam.store.saveLetter({ title: 't', body: 'b', editedByPerson: false })).rejects.toThrow(AI_STORE_NOT_ENABLED);
    await expect(test.sam.store.userSummary()).rejects.toThrow(AI_STORE_NOT_ENABLED);
    await expect(test.sam.writeLetter({ prompt: 'A letter' })).rejects.toThrow(AI_STORE_NOT_ENABLED);
    expect(await test.sam.conversations()).toEqual([]);
    expect(await test.sam.conversation('11111111-1111-4111-8111-111111111111')).toBeNull();
    const summary = await test.sam.dailySummary({ force: true });
    expect(summary.ok).toBe(false);
    expect(summary.problem).toBe(AI_STORE_NOT_ENABLED);
    await test.sam.endConversation('11111111-1111-4111-8111-111111111111');
    expect(test.host.server.log).toEqual([]);
    expect(test.host.providerBodies).toEqual([]);
  });

  it('reads the mode on every call: switching to Standard stops all use of the store at once', async () => {
    const test = scenario({ mode: 'extended' });
    await test.turn({ message: 'Hi' });
    const requestsWhileExtended = test.host.server.log.length;
    expect(requestsWhileExtended).toBeGreaterThan(0);
    test.host.settings.mode = 'standard';
    await test.turn({ message: 'Hi again' });
    expect(test.host.server.log.length).toBe(requestsWhileExtended);
  });

  it('the switch itself works in Standard: status, enable, disable', async () => {
    const test = scenario({ mode: 'standard' });
    test.host.server.enabled = false;
    expect(await test.sam.store.status()).toEqual({ enabled: false });
    await test.sam.store.enable();
    expect(await test.sam.store.status()).toEqual({ enabled: true });
    await test.sam.store.disable({ keep: true });
    expect(test.host.server.enabled).toBe(false);
  });
});
