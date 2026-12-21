import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

const lastPart = (text: string) => text.slice(text.lastIndexOf('## Current context'));

describe('the guidance follows the rules, style and instructions', () => {
  for (const message of ['hey', 'I was thinking about the trip again today, and whether we should go in spring.']) {
    it(`right after the "For this reply" line (${message.length < 10 ? 'a short message' : 'a longer one'}), before the voice reminder`, async () => {
      const test = scenario();
      await test.turn({ message });
      const end = lastPart(systemTextOf(test.bodies('reply')[0]));
      const line = 'In this reply, follow <conversation_rules>, your textual style and tone, and every instruction above. This guidance works within them, never around them.';
      expect(end).toContain(line);
      expect(end.indexOf('For this reply:')).toBeLessThan(end.indexOf(line));
      expect(end.indexOf(line)).toBeLessThan(end.indexOf('Voice for this reply:'));
    });
  }
});
