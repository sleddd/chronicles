/*
 * The dashboard's one widget area (masonry): the cards' order, and each card's width (1–3 thirds)
 * and first column (1–3). The grid places each card, in order, at the first free place from the
 * top of its column — so a column is a stack in the cards' order. Pure.
 */
import { NAV_COMPACT_QUERY } from '../styles/breakpoints.js';

/** The space between cards (px) */
export const MASONRY_GAP = 32;

/** When the widget area is one column, every card full width: phones and tablets in either
 *  orientation — the same screens that get the mobile top bar (NAV_COMPACT: ≤1024px, or a
 *  touch-first screen up to an iPad Pro held sideways, 1366px). A media query list, for `@media` */
export const MASONRY_ONE_COLUMN = NAV_COMPACT_QUERY;

export interface Masonry {
  /** Every card showing, in order */
  order: string[];
  /** A card's width: 1 = a third, 2 = two thirds, 3 = the full width (unset = 1) */
  widths: Record<string, number>;
  /** The column a card starts in, 1–3 (unset = 1) */
  cols: Record<string, number>;
}

const width = (m: Masonry, k: string) => {
  const w = m.widths[k];
  return w === 2 || w === 3 ? w : 1;
};
/** A card's first column, kept inside the three columns for its width */
const column = (m: Masonry, k: string) => Math.max(1, Math.min(4 - width(m, k), Math.round(m.cols[k] ?? 1) || 1));

/** Every card with a valid width and a column that keeps it inside the three columns */
export function tidyMasonry(m: Masonry): Masonry {
  const widths: Record<string, number> = {};
  const cols: Record<string, number> = {};
  for (const k of m.order) { widths[k] = width(m, k); cols[k] = column(m, k); }
  return { order: [...m.order], widths, cols };
}

/**
 * A card let go with the pointer at `at` (page px): it takes the width of the space it is let go in.
 * - On another card: that card's width and column, and it goes above it (the card's upper half) or
 *   below it. On the outer quarter of a card wider than a column, it becomes one column wide at
 *   that side instead — a third inside the two-thirds space, with room for another beside it.
 * - On free space: the columns that are free there (as wide as the card above it in that column,
 *   when there is one).
 * `rects`: where each card is now. `stacked`: the cards are drawn in one column (phones), so the
 * card keeps its own width and column and is placed among all of them. Null when the card isn't
 * one of them.
 */
export function placeCard(
  m: Masonry, key: string,
  at: { x: number; y: number },
  grid: { left: number; width: number; gap: number },
  rects: Map<string, { top: number; height: number }>,
  stacked = false,
): Masonry | null {
  if (!m.order.includes(key)) return null;
  const t = tidyMasonry(m);
  const others = t.order.filter(k => k !== key && rects.has(k));
  const unit = (grid.width - 2 * grid.gap) / 3;
  const step = unit + grid.gap;
  let w = t.widths[key];
  let col = t.cols[key];
  if (!stacked && unit > 0) {
    // The column under the pointer (a gap counts with the column nearer to it)
    const under = Math.max(1, Math.min(3, Math.floor((at.x - grid.left + grid.gap / 2) / step) + 1));
    const covers = (k: string, c: number) => t.cols[k] <= c && c <= t.cols[k] + t.widths[k] - 1;
    const levelWith = (k: string) => { const r = rects.get(k)!; return r.top <= at.y && at.y <= r.top + r.height; };
    const target = others.find(k => covers(k, under) && levelWith(k));
    if (target) {
      const tc = t.cols[target], tw = t.widths[target];
      const left = grid.left + (tc - 1) * step;
      const part = (at.x - left) / (tw * unit + (tw - 1) * grid.gap);
      if (tw > 1 && part < 0.25) { w = 1; col = tc; }
      else if (tw > 1 && part > 0.75) { w = 1; col = tc + tw - 1; }
      else { w = tw; col = tc; }
    } else {
      // Free space: the run of columns with no card level with the pointer
      const free = (c: number) => !others.some(k => covers(k, c) && levelWith(k));
      let first = under, last = under;
      while (first > 1 && free(first - 1)) first--;
      while (last < 3 && free(last + 1)) last++;
      // Under a column's cards: as wide as the last card above, where that fits the free run
      const above = others.filter(k => covers(k, under) && rects.get(k)!.top + rects.get(k)!.height < at.y)
        .sort((a, b) => rects.get(b)!.top - rects.get(a)!.top)[0];
      if (above && t.cols[above] >= first && t.cols[above] + t.widths[above] - 1 <= last) { w = t.widths[above]; col = t.cols[above]; }
      else { w = last - first + 1; col = first; }
    }
  }
  const list = t.order.filter(k => k !== key);
  // Above the first card sharing its columns whose middle is below the pointer — else at the foot
  const below = list.find(k => {
    const c = t.cols[k], cw = t.widths[k];
    if (!stacked && (c + cw - 1 < col || c > col + w - 1)) return false; // shares none of its columns
    const r = rects.get(k);
    return !!r && at.y < r.top + r.height / 2;
  });
  if (below) list.splice(list.indexOf(below), 0, key);
  else list.push(key);
  return { order: list, widths: { ...t.widths, [key]: w }, cols: { ...t.cols, [key]: col } };
}

/** A card's width (and, from its left edge, its first column) changed */
export function resizeCard(m: Masonry, key: string, w: number, col?: number): Masonry {
  const t = tidyMasonry(m);
  if (!t.order.includes(key)) return t;
  const next = { ...t, widths: { ...t.widths, [key]: w === 2 || w === 3 ? w : 1 }, cols: { ...t.cols, [key]: col ?? t.cols[key] } };
  return tidyMasonry(next);
}

/** Whether two arrangements put every card in the same place at the same width (a drop or a
    resize that changed nothing isn't saved) */
export function sameMasonry(a: Masonry, b: Masonry): boolean {
  if (a.order.join(' ') !== b.order.join(' ')) return false;
  return a.order.every(k => (a.widths[k] ?? 1) === (b.widths[k] ?? 1) && (a.cols[k] ?? 1) === (b.cols[k] ?? 1));
}
