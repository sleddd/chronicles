import { describe, expect, it } from 'vitest';
import { messagesOf } from '../testing/fakeHost.js';
import { doneOf, scenario, type Scenario } from './helpers.js';

const memoryNote = (operations: unknown[]) => `<<memory>>${JSON.stringify({ operations })}<</memory>>`;
const storedContents = (test: Scenario, id: string) =>
  (test.host.server.turns.get(id) ?? []).map(row => test.host.peek(row.ciphertext) as { content: string; withdrawsLast?: boolean });

describe('Chat tools: delete, edit, reactions', () => {
  it('Extended delete: the last exchange is withdrawn by a marker, its memories undone, and left out from then on', async () => {
    const test = scenario();
    test.replies = [
      { text: 'Morning!' },
      { text: `Pip is a great name.\n${memoryNote([{ op: 'add', kind: 'fact', text: 'They have a cat named Pip.', said: 'my cat Pip' }])}` },
      { text: 'Sounds lovely.' },
    ];
    const first = doneOf(await test.turn({ message: 'Good morning' }));
    const id = first.conversationId!;
    await test.turn({ message: 'I adopted my cat Pip.' });
    expect(await test.sam.store.memories()).toHaveLength(1);

    await test.sam.deleteLastExchange(id);
    expect(await test.sam.store.memories()).toHaveLength(0);
    // Stored still (turns are never rewritten), with the marker after
    const stored = storedContents(test, id);
    expect(stored.map(turn => turn.content)).toEqual(['Good morning', 'Morning!', 'I adopted my cat Pip.', 'Pip is a great name.', '']);
    expect(stored[4].withdrawsLast).toBe(true);
    // Gone from the conversation view and from what the next turn sends
    expect((await test.sam.conversation(id))!.turns.map(turn => turn.content)).toEqual(['Good morning', 'Morning!']);
    await test.turn({ message: 'Anything else?', conversationId: id });
    const sent = messagesOf(test.host.providerBodies[test.host.providerBodies.length - 1]).map(message => message.text);
    expect(sent).toEqual(['Good morning', 'Morning!', 'Anything else?']);
  });

  it('Extended edit: the last exchange is replaced by the edited message and its answer', async () => {
    const test = scenario();
    test.replies = [{ text: 'Oh no!' }, { text: 'Oh good!' }];
    const first = doneOf(await test.turn({ message: 'I lost my keys' }));
    const id = first.conversationId!;
    await test.turn({ message: 'I found my keys', conversationId: id, replacesLast: true });
    const sent = messagesOf(test.host.providerBodies[1]).map(message => message.text);
    expect(sent).toEqual(['I found my keys']);
    expect((await test.sam.conversation(id))!.turns.map(turn => turn.content)).toEqual(['I found my keys', 'Oh good!']);
  });

  for (const mode of ['standard', 'extended'] as const) {
    it(`${mode}: reactions go with the next message in the person's voice, as Smith sent them`, async () => {
      const test = scenario({ mode });
      await test.turn({
        message: 'Thanks!',
        reactions: [{ reply: 'Your sister would love that idea.', emoji: '❤️' }, { reply: 'Try the blue one.', emoji: null, was: '👍' }],
      });
      const last = messagesOf(test.host.providerBodies[0]).pop()!.text;
      expect(last).toBe('(I reacted ❤️ to your message: “Your sister would love that idea.”)\n(I took back my 👍 reaction to your message: “Try the blue one.”)\n\nThanks!');
      if (mode === 'extended') {
        const id = doneOf(await test.turn({ message: 'Hi again' })).conversationId!;
        // What they wrote is stored as they wrote it
        expect(storedContents(test, id)[0].content).toBe('Thanks!');
      }
    });
  }
});
