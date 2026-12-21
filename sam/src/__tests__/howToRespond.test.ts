import { describe, expect, it } from 'vitest';
import { messagesOf, systemTextOf } from '../testing/fakeHost.js';
import { HOUR, scenario } from './helpers.js';

const lastPart = (text: string) => text.slice(text.lastIndexOf('## Current context'));

describe('Extended: how to respond, in the one prompt', () => {
  it("is the owner's character card, in their order, with the turn's last word and the voice; one model call per reply", async () => {
    const test = scenario();
    test.host.personDisplayName = 'Robin';
    await test.turn({ message: 'Hello there, I was thinking about the trip again today.' });
    expect(test.bodies('reply')).toHaveLength(1);
    const system = systemTextOf(test.bodies('reply')[0]);
    const order = ['<character_profile>', '<textual_style>', '<examples>', '<voice_and_audio>', '<conversation_rules>', '<saving>', '<safety_and_guardrails>', '<memory>'];
    const positions = order.map(tag => system.indexOf(tag));
    expect(positions.every(position => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(system).toContain('Name: Sam\nRole: You are In-App AI, the companion and assistant built into Chronicles');
    expect(system).not.toContain('<backstory>');
    expect(system).toContain('- Do not prime, pump, or probe the user for information.\n\n- Before each reply, do think about the recent conversation and what you know about Robin, and pick up on what someone close to them who cared about them would naturally pick up on');
    expect(system).toContain("don't stack several questions on one thread.\n\n- Do not rely solely on questions to keep conversation going");
    expect(system).toContain('- Avoid excessive questions or interrogation. Never prime or probe the user about the chat integration.\n</conversation_rules>');
    expect(system).not.toContain('a question to them');
    expect(system).toContain('- When the user says something they do not like or offers a correction, you do not say you are sorry');
    expect(system).toContain('Never use these words or phrases, in any capitalization: "got it", "ha"');
    expect(system).toMatch(/Today is \w+day \d+ \w+ \d{4}\. Every date here is counted from today/);
    expect(lastPart(system)).toContain('For this reply: take the initiative, the way you would in a text. React or answer in a line or two,');
    expect(system).not.toContain('Never close it off or just answer and stop');
    // Like a text: the owner's texting rules in place of "fairly short"
    expect(system).toContain('Talk like a person texting. Keep conversations warm, natural, brief and personal.\n- Most replies should be one to three short sentences. A few words are often enough.');
    expect(system).not.toContain('Keep replies clear and fairly short.');
    expect(lastPart(system).trim().split('\n\n').pop()).toBe('Voice for this reply: stay in your textual style. Speak in warm, rhythmic, everyday conversational English—like a sharp, grounded friend talking out loud.');
  });

  it('a message that says little gets the lead line instead', async () => {
    const test = scenario();
    await test.turn({ message: 'hey' });
    expect(lastPart(systemTextOf(test.bodies('reply')[0]))).toContain("For this reply: the person's message gives little to go on, so Sam leads.");
  });

  it('a new conversation after one earlier today: not a first hello', async () => {
    const test = scenario();
    await test.turn({ message: 'Morning! Off to the market.' });
    test.host.advance(4 * HOUR);
    await test.turn({ message: 'Back now.' });
    const second = systemTextOf(test.bodies('reply')[1]);
    expect(second).toContain('already talked earlier today, so this carries on from that');
    expect(messagesOf(test.bodies('reply')[1])).toHaveLength(1);
  });

  it('Standard gets none of it', async () => {
    const test = scenario({ mode: 'standard' });
    await test.turn({ message: 'hey' });
    const system = systemTextOf(test.bodies('reply')[0]);
    expect(system).not.toContain('<character_profile>');
    expect(system).not.toContain('For this reply:');
  });
});
