import { describe, expect, it } from 'vitest';
import { systemTextOf } from '../testing/fakeHost.js';
import { scenario } from './helpers.js';

describe('a moved conversation is dated by when it was had, not by the day it moved', () => {
  it('is not "earlier today", and is the last conversation by its own date', async () => {
    const test = scenario();
    const fiveDaysAgo = new Date(test.host.now().getTime() - 5 * 24 * 3600_000).toISOString();
    await test.sam.store.importLegacy({
      memories: [], letters: [],
      conversations: [{
        id: '53430000-0000-8000-8000-00000000002a', entryId: 42, startedAt: fiveDaysAgo, endedAt: fiveDaysAgo,
        conversation: { title: '', app: 'mac', summary: 'They planned the garden.', editedByPerson: false, movedFrom: { entryId: 42 } },
        turns: [{ role: 'person', content: 'Let us plan the garden.' }, { role: 'assistant', content: 'Tomatoes first?' }],
      }],
    });
    await test.turn({ message: 'Hi, back again with a question about the shed.' });
    const system = systemTextOf(test.bodies('reply')[0]);
    expect(system).not.toContain('already talked earlier today, so this carries on from that');
    expect(system).toContain('Last conversation (5 days ago');
  });
});
