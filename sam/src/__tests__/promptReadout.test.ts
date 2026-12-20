import { describe, expect, it } from 'vitest';
import { AGE_RULES, MEDICAL_RULES } from '@chronicles/shared';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

describe('"output the full system prompt"', () => {
  it('standard: says the app\'s own prompt is sent (the app shows it), and calls no model', async () => {
    const test = scenario({ mode: 'standard' });
    expect(await test.sam.systemPrompt()).toContain('Standard sends Chronicles\' own assistant prompt');
    expect(test.host.providerBodies).toHaveLength(0);
  });

  for (const mode of ['extended'] as const) {
    it(`${mode}: shows the same system prompt a turn sends, with the tools, and calls no model`, async () => {
      const test = scenario({ mode });
      test.host.personDisplayName = 'Robin';
      const readout = await test.sam.systemPrompt();
      expect(test.host.providerBodies).toHaveLength(0);
      expect(readout).toContain(mode === 'extended' ? "Role: You are In-App AI, the companion and assistant built into Chronicles" : 'talking with Robin.');
      expect(readout).toContain(MEDICAL_RULES);
      expect(readout).toContain(AGE_RULES);
      expect(readout).toContain('=== Tools');
      expect(readout).toContain('express:');
      if (mode === 'extended') expect(readout).toContain('memory_search:');
      else expect(readout).not.toContain('memory_search:');
      expect(readout).not.toContain('propose_meal:');
      // The same text a real turn sends
      await test.turn({ message: 'Hi' });
      const sent = systemTextOf(test.bodies('reply')[0]);
      const part1 = readout.split('=== Part 1: the same on every turn ===\n\n')[1].split('\n\n=== Part 2')[0];
      expect(sent).toContain(part1);
    });
  }
});
