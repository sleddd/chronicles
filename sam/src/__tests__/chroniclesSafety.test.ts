import { describe, expect, it } from 'vitest';
import { AGE_RULES, EATING_SAFE_RULES, MEDICAL_RULES, SAFE_CONVERSATION_RULES } from '@chronicles/shared';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

// Standard sends Chronicles' own prompt unchanged (chroniclesAssistant.test.ts): the app's prompt carries these there
describe("Chronicles' safety rules, sent as the chat always sent them", () => {
  for (const mode of ['extended'] as const) {
    it(`${mode}: medical and age rules in every prompt; safe and eating rules only when flagged`, async () => {
      const plain = scenario({ mode });
      await plain.turn({ message: 'Hi' });
      const first = systemTextOf(plain.bodies('reply')[0]);
      expect(first).toContain(MEDICAL_RULES);
      expect(first).toContain(AGE_RULES);
      expect(first).not.toContain(SAFE_CONVERSATION_RULES);
      expect(first).not.toContain(EATING_SAFE_RULES);

      const flagged = scenario({ mode });
      await flagged.turn({ message: 'Hi', touchesRisk: true });
      const safe = systemTextOf(flagged.bodies('reply')[0]);
      expect(safe).toContain(SAFE_CONVERSATION_RULES);
      expect(safe).not.toContain(EATING_SAFE_RULES);

      const eating = scenario({ mode });
      await eating.turn({ message: 'Hi', touchesRisk: true, eatingConcern: true });
      expect(systemTextOf(eating.bodies('reply')[0])).toContain(EATING_SAFE_RULES);
    });
  }
});

describe('"Notes for the AI"', () => {
  it('go with every Extended prompt, worded as the chat sent them; none when empty', async () => {
    for (const mode of ['extended'] as const) {
      const test = scenario({ mode });
      test.host.notesForAi = 'I like short answers.';
      await test.turn({ message: 'Hi' });
      const system = systemTextOf(test.bodies('reply')[0]);
      expect(system).toContain('The user wrote these notes for you (about themselves and how they like to be spoken to).');
      expect(system).toContain('<user_notes>\nI like short answers.\n</user_notes>');
      const empty = scenario({ mode });
      await empty.turn({ message: 'Hi' });
      expect(systemTextOf(empty.bodies('reply')[0])).not.toContain('<user_notes>');
    }
  });
});
