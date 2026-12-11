import { describe, expect, it } from 'vitest';
import { placeCard, resizeCard, sameMasonry, tidyMasonry, type Masonry } from '../../utils/dashboardMasonry.js';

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
  it('a card let go on a one-column card becomes one column there, above or below it', () => {
    // "plan" (two thirds) onto the upper half of "c" (the third column)
    const above = placeCard(m, 'plan', { x: 800, y: 50 }, GRID, rects)!;
    expect([above.widths.plan, above.cols.plan]).toEqual([1, 3]);
    expect(above.order.indexOf('plan')).toBeLessThan(above.order.indexOf('c'));
    // …and onto its lower half: under it, above the next card in that column
    const below = placeCard(m, 'plan', { x: 800, y: 300 }, GRID, rects)!;
    expect(below.order).toEqual(['a', 'b', 'c', 'plan', 'h']);
  });

  it('a card let go on the middle of a two-column card becomes two columns', () => {
    const next = placeCard(m, 'c', { x: 330, y: 300 }, GRID, rects)!;
    expect([next.widths.c, next.cols.c]).toEqual([2, 1]);
    expect(next.order.indexOf('c')).toBeLessThan(next.order.indexOf('plan'));
  });

  it('let go at the far side of a two-column card, it is a third there, leaving room beside it', () => {
    const right = placeCard(m, 'c', { x: 640, y: 300 }, GRID, rects)!;
    expect([right.widths.c, right.cols.c]).toEqual([1, 2]);
    const left = placeCard(m, 'c', { x: 20, y: 300 }, GRID, rects)!;
    expect([left.widths.c, left.cols.c]).toEqual([1, 1]);
  });

  it('let go on free space, it is as wide as the space', () => {
    // Under "b" (132px tall) in the second column, level with "a" and "c": one column free
    const one = placeCard(m, 'h', { x: 500, y: 180 }, GRID, rects)!;
    expect([one.widths.h, one.cols.h]).toEqual([1, 2]);
    // Under the two-thirds card at the foot of the page: as wide as the card above it
    const two = placeCard(m, 'h', { x: 100, y: 900 }, GRID, rects)!;
    expect([two.widths.h, two.cols.h]).toEqual([2, 1]);
    expect(two.order[two.order.length - 1]).toBe('h');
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
    expect(placeCard(m, 'nope', { x: 0, y: 0 }, GRID, rects)).toBeNull();
    const t = tidyMasonry({ order: ['a'], widths: { a: 9 }, cols: { a: 7 } });
    expect(t.widths.a).toBe(1);
    expect(t.cols.a).toBe(3);
  });

  it('on phones (one column) places a card among all the cards and keeps its column', () => {
    const stackedRects = new Map([
      ['a', { top: 0, height: 100 }], ['b', { top: 132, height: 100 }], ['c', { top: 264, height: 100 }],
      ['plan', { top: 396, height: 100 }], ['h', { top: 528, height: 100 }],
    ]);
    // "a" (first column) let go just above "c" (third column)
    const next = placeCard(m, 'a', { x: 0, y: 300 }, GRID, stackedRects, true)!;
    expect(next.order).toEqual(['b', 'a', 'c', 'plan', 'h']);
    expect(next.cols.a).toBe(1);
  });
});

describe('sameMasonry', () => {
  const m = { order: ['a', 'b'], widths: { a: 2 }, cols: { b: 3 } };
  it('treats unset widths and columns as 1', () => {
    expect(sameMasonry(m, { order: ['a', 'b'], widths: { a: 2, b: 1 }, cols: { a: 1, b: 3 } })).toBe(true);
  });
  it('sees a moved, resized or reordered card', () => {
    expect(sameMasonry(m, { ...m, order: ['b', 'a'] })).toBe(false);
    expect(sameMasonry(m, { ...m, widths: { a: 3 } })).toBe(false);
    expect(sameMasonry(m, { ...m, cols: { b: 2 } })).toBe(false);
  });
});
