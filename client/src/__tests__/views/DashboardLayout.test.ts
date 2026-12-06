import { describe, it, expect, vi } from 'vitest';

vi.mock('@/contexts/EncryptionContext', () => ({
  useEncryption: () => ({ encryptPost: vi.fn(), encryptNewPost: vi.fn() }),
}));

import { masonryFrom, migratedDashboard } from '@/views/DashboardView';

const WIDE = ['glance', 'wins', 'shopping', 'quote', 'recent', 'menu', 'stats'] as const;
const NARROW = ['shortcuts', 'wellness', 'priorities', 'quickLog', 'habits', 'clocks', 'time'] as const;
const keys = ['glance', 'shortcuts', 'wellness', 'priorities', 'quickLog', 'habits', 'wins', 'shopping', 'clocks', 'quote', 'recent', 'time', 'menu', 'stats'] as const;

describe('the dashboard’s default arrangement', () => {
  it('is a two-thirds column of the wide cards beside a one-third column of the small ones', () => {
    const m = masonryFrom({ hidden: [], places: [] }, [...keys]);
    expect(m.order).toEqual(keys);
    for (const k of WIDE) expect([k, m.widths.get(k), m.cols.get(k)]).toEqual([k, 2, 1]);
    for (const k of NARROW) expect([k, m.widths.get(k), m.cols.get(k)]).toEqual([k, 1, 3]);
  });

  it('keeps a saved arrangement, and gives a card it doesn’t know its default place', () => {
    const m = masonryFrom({ hidden: [], places: [], cardWidths: { glance: 3 }, cardCols: { glance: 1, wins: 2 } }, ['glance', 'wins', 'habits']);
    expect(m.widths.get('glance')).toBe(3);
    expect(m.cols.get('wins')).toBe(2);
    expect([m.widths.get('habits'), m.cols.get('habits')]).toEqual([1, 3]);
  });
});

describe('an older saved dashboard', () => {
  it('is brought up to date in one step, keeping the arrangement it had', () => {
    const layout = { left: ['recent'], right: ['wins'] };
    const next = migratedDashboard({ hidden: ['wellness', 'recent'], places: [], collapsed: ['habits', 'stats'], layout } as never)!;
    expect(next).toMatchObject({ rowsLayoutSetup: true, agendaCardsSetup: true, masonrySetup: true, hidden: ['recent'], collapsed: ['stats'] });
    expect(next.layout).toBeUndefined();
    expect(next.layoutBefore).toEqual({ layout, grids: undefined });
  });

  it('needs nothing once every step is done', () => {
    expect(migratedDashboard({ hidden: [], places: [], rowsLayoutSetup: true, agendaCardsSetup: true, masonrySetup: true })).toBeNull();
  });

  it('never replaces an arrangement already kept from before', () => {
    const before = { layout: { top: ['stats'] } };
    const next = migratedDashboard({ hidden: [], places: [], rowsLayoutSetup: true, agendaCardsSetup: true, layoutBefore: before, layout: { top: ['wins'] } } as never)!;
    expect(next.layoutBefore).toEqual(before);
  });
});
