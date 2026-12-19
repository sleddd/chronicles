import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

describe('"Hey back, friend" is banned', () => {
  for (const mode of ['standard', 'extended'] as const) {
    it(`${mode}: the rule is in every prompt`, async () => {
      const test = scenario({ mode });
      await test.turn({ message: 'hey' });
      expect(systemTextOf(test.bodies('reply')[0])).toContain('Never say "Hey back" or "Hey back, friend"');
    });
  }
});
