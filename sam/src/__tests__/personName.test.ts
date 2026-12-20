import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

describe('the person is named in the prompt', () => {
  it('uses the display name the host gives, and "the person" without one', async () => {
    for (const [name, expected] of [['Robin', 'genuinely interested in Robin,'], [null, 'genuinely interested in the person,']] as const) {
      const test = scenario();
      test.host.personDisplayName = name;
      await test.turn({ message: 'Hi' });
      expect(systemTextOf(test.bodies('reply')[0])).toContain(expected);
    }
  });
});
