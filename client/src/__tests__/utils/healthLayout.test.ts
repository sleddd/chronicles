import { describe, it, expect } from 'vitest';
import { DEFAULT_HEALTH_LAYOUT, HEALTH_WIDGETS, moveBeside, moveToRow, normalizeLayout, rowColumns, type HealthWidget } from '@/utils/healthLayout';

const all = [...HEALTH_WIDGETS];

describe('normalizeLayout', () => {
  it('starts from the default when nothing is saved', () => {
    expect(normalizeLayout(undefined, all)).toEqual(DEFAULT_HEALTH_LAYOUT);
  });

  it('drops hidden, unknown and repeated widgets, empty rows, and the widgets that left the dashboard', () => {
    const saved = [['wellness', 'nope'], ['meds'], ['quickLog', 'habitStats', 'habitStats', 'symptom'], ['habits', 'change'], []];
    const shown: HealthWidget[] = ['wellness', 'habitStats', 'exercise'];
    // The exercise schedule wasn't in the saved layout: it goes in at its default row
    expect(normalizeLayout(saved, shown)).toEqual([['wellness'], ['habitStats'], ['exercise']]);
  });

  it('keeps a row to two widgets: the extra moves under it', () => {
    expect(normalizeLayout([['wellness', 'habitStats', 'exercise']], ['wellness', 'habitStats', 'exercise'])).toEqual([['wellness', 'habitStats'], ['exercise']]);
  });
});

describe('rowColumns', () => {
  it('one widget fills the row; a wide one takes two thirds beside a one-column one', () => {
    expect(rowColumns(['habitStats'])).toBe('minmax(0, 1fr)');
    expect(rowColumns(['wellness', 'habitStats'])).toBe('minmax(0, 2fr) minmax(0, 1fr)');
    expect(rowColumns(['wellness', 'exercise'])).toBe('minmax(0, 2fr) minmax(0, 2fr)');
  });
});

describe('moving a widget', () => {
  const layout: HealthWidget[][] = [['wellness'], ['appleHealth', 'habitStats'], ['exercise']];

  it('beside another, on the side it was let go', () => {
    expect(moveBeside(layout, 'exercise', 'wellness', 'after')).toEqual([['wellness', 'exercise'], ['appleHealth', 'habitStats']]);
    expect(moveBeside(layout, 'exercise', 'wellness', 'before')).toEqual([['exercise', 'wellness'], ['appleHealth', 'habitStats']]);
  });

  it('into a full row: the two that met stay, the third moves under them', () => {
    expect(moveBeside(layout, 'exercise', 'appleHealth', 'after')).toEqual([['wellness'], ['appleHealth', 'exercise'], ['habitStats']]);
  });

  it('to a row of its own, in the gap it was dropped on', () => {
    expect(moveToRow(layout, 'habitStats', 0)).toEqual([['habitStats'], ['wellness'], ['appleHealth'], ['exercise']]);
    expect(moveToRow(layout, 'wellness', 3)).toEqual([['appleHealth', 'habitStats'], ['exercise'], ['wellness']]);
  });
});
