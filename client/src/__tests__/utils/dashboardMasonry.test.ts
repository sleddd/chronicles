import { describe, expect, it } from 'vitest';
import { placeCard, resizeCard, tidyMasonry, type Masonry } from '../../utils/dashboardMasonry.js';

// A 1000px area: three 312px columns with 32px gaps (columns start at 0, 344, 688)
const GRID = { left: 0, width: 1000, gap: 32 };
const m: Masonry = {
  order: ['a', 'b', 'c', 'plan', 'h'],
  widths: { plan: 2 },
  cols: { a: 1, b: 2, c: 3, plan: 1, h: 3 },
};
const rects = new Map([
  ['a', { top: 0, height: 232 }], ['b', { top: 0, height: 132 }], ['c', { top: 0, height: 332 }],
  ['plan', { top: 232, height: 432 }], ['h', { top: 332, height: 182 }],
]);

describe('the dashboard masonry', () => {
  it('puts a dropped card in the column its own left edge is nearest', () => {
    const next = placeCard(m, 'a', { left: 700, top: 0 }, GRID, rects)!;
    expect(next.cols.a).toBe(3);
    // Let go level with the top of the third column: above the card there
    expect(next.order.indexOf('a')).toBeLessThan(next.order.indexOf('c'));
  });

  it('puts it at the foot of a column when let go under its cards', () => {
    const next = placeCard(m, 'b', { left: 690, top: 900 }, GRID, rects)!;
    expect(next.cols.b).toBe(3);
    expect(next.order).toEqual(['a', 'c', 'plan', 'h', 'b']);
  });

  it('lets a wide card reach the first column, and keeps it inside the three columns', () => {
    expect(placeCard(m, 'plan', { left: 10, top: 0 }, GRID, rects)!.cols.plan).toBe(1);
    expect(placeCard(m, 'plan', { left: 900, top: 0 }, GRID, rects)!.cols.plan).toBe(2);
  });

  it('changes a width from either edge and keeps the card inside the columns', () => {
    expect(resizeCard(m, 'b', 2).widths.b).toBe(2);
    const fromLeft = resizeCard(m, 'c', 2, 2);
    expect(fromLeft.widths.c).toBe(2);
    expect(fromLeft.cols.c).toBe(2);
    // Full width always starts in the first column
    expect(resizeCard(m, 'c', 3).cols.c).toBe(1);
  });

  it('ignores a card it does not hold and tidies odd saved values', () => {
    expect(placeCard(m, 'nope', { left: 0, top: 0 }, GRID, rects)).toBeNull();
    const t = tidyMasonry({ order: ['a'], widths: { a: 9 }, cols: { a: 7 } });
    expect(t.widths.a).toBe(1);
    expect(t.cols.a).toBe(3);
  });
});
