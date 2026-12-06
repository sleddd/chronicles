/*
 * The dashboard's one widget area (masonry): the cards' order, and each card's width (1–3 thirds)
 * and first column (1–3). The grid places each card, in order, at the first free place from the
 * top of its column — so a column is a stack in the cards' order. Pure.
 */

/** The space between cards (px) */
export const MASONRY_GAP = 32;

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
 * A card let go with its own top-left corner at `at` (page px). It goes to the column its left
 * edge is nearest and, among the cards sharing any of its columns, above the first whose top is at
 * or below its own (with a little slack) — else at the foot. `rects`: where each card is now.
 * Null when the card isn't one of them.
 */
export function placeCard(
  m: Masonry, key: string,
  at: { left: number; top: number },
  grid: { left: number; width: number; gap: number },
  rects: Map<string, { top: number; height: number }>,
): Masonry | null {
  if (!m.order.includes(key)) return null;
  const t = tidyMasonry(m);
  const w = t.widths[key];
  const unit = (grid.width - 2 * grid.gap) / 3;
  const col = unit > 0
    ? Math.max(1, Math.min(4 - w, Math.round((at.left - grid.left) / (unit + grid.gap)) + 1))
    : t.cols[key];
  const list = t.order.filter(k => k !== key);
  const below = list.find(k => {
    const c = t.cols[k], cw = t.widths[k];
    if (c + cw - 1 < col || c > col + w - 1) return false; // shares none of its columns
    const r = rects.get(k);
    if (!r) return false;
    return at.top < r.top + Math.min(60, Math.max(0, r.height - MASONRY_GAP) / 2);
  });
  if (below) list.splice(list.indexOf(below), 0, key);
  else list.push(key);
  return { order: list, widths: t.widths, cols: { ...t.cols, [key]: col } };
}

/** A card's width (and, from its left edge, its first column) changed */
export function resizeCard(m: Masonry, key: string, w: number, col?: number): Masonry {
  const t = tidyMasonry(m);
  if (!t.order.includes(key)) return t;
  const next = { ...t, widths: { ...t.widths, [key]: w === 2 || w === 3 ? w : 1 }, cols: { ...t.cols, [key]: col ?? t.cols[key] } };
  return tidyMasonry(next);
}
