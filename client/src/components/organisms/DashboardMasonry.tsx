import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import styled from 'styled-components';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { MASONRY_GAP, MASONRY_ONE_COLUMN, placeCard, resizeCard, sameMasonry, type Masonry } from '../../utils/dashboardMasonry.js';

/* The dashboard's one widget area: every card in a single masonry grid — three columns (one on
   phones, and on a phone or tablet held upright) over small row units, each card in its own column (--col) and width (--w), spanning the
   units its measured height needs. With the dense flow a card sits at the first free place from the
   top of its column, so a column is a stack in the cards' order and no rows or sections form.
   A card dragged by its grip (the card itself calls useSortable) goes wherever it is let go and
   takes the width of the space it lands in; an edge dragged sideways (or double-clicked) changes
   its width. All the maths is in utils/dashboardMasonry (pure). */

const MASONRY_ROW = 4;
/** About where a card's grip is, in from its top-right corner (px) */
const GRIP_INSET = 36;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-auto-rows: ${MASONRY_ROW}px;
  grid-auto-flow: row dense;
  column-gap: ${MASONRY_GAP}px;
  align-items: start;
  @media ${MASONRY_ONE_COLUMN} { grid-template-columns: minmax(0, 1fr); }
`;

const Cell = styled.div`
  position: relative;
  grid-column: var(--col) / span var(--w);
  min-width: 0;
  @media ${MASONRY_ONE_COLUMN} { grid-column: 1 / -1; }
`;

/* A card's edge: drag it sideways to change the width, or double-click it for the next width
   (a third → two thirds → full → a third). It fills most of the gap beside the card, so it is easy
   to catch; a quiet line shows where it is while the pointer is anywhere on the card, and turns
   accent on the edge itself */
const Edge = styled.div`
  position: absolute;
  top: 0;
  width: 24px;
  cursor: col-resize;
  touch-action: none;
  z-index: 3;
  /* At the page's edge it sits inside the card: narrower, clear of the card's own buttons */
  &[data-inside] { width: 12px; }
  &::after { content: ''; position: absolute; top: 12px; bottom: 12px; left: calc(50% - 1.5px); width: 3px; border-radius: 2px; background: transparent; transition: background 120ms; }
  ${Cell}:hover > &::after { background: var(--border-strong); }
  && { &:hover::after, &[data-active]::after, &:focus-visible::after { background: var(--color-accent-line, var(--color-accent)); } }
  &:focus-visible { outline: none; }
  @media ${MASONRY_ONE_COLUMN} { display: none; }
`;

/* While an edge is dragged: the width it will snap to, outlined */
const Ghost = styled.div`
  position: absolute;
  top: 0;
  border: 1px dashed var(--color-accent);
  border-radius: 16px;
  pointer-events: none;
  z-index: 2;
`;

type Side = 'left' | 'right';

function Item({ id, w, col, label, onResize, children }: { id: string; w: number; col: number; label: string; onResize: (key: string, w: number, col: number) => void; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [span, setSpan] = useState(1);
  // While an edge is dragged: the width and column it will snap to
  const [preview, setPreview] = useState<{ w: number; col: number; px: number } | null>(null);
  const measure = useRef<{ gridLeft: number; unit: number; gap: number; side: Side } | null>(null);
  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const fit = () => setSpan(Math.max(1, Math.ceil((inner.getBoundingClientRect().height + MASONRY_GAP) / MASONRY_ROW)));
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);
  const end = col + w - 1;
  const px = (n: number) => (measure.current ? n * measure.current.unit + (n - 1) * measure.current.gap : 0);
  /** Where an edge at x snaps: the right edge keeps the card's first column, the left edge its last */
  const snapAt = (x: number): { w: number; col: number } => {
    const m = measure.current!;
    const step = m.unit + m.gap;
    if (m.side === 'right') {
      const last = Math.max(col, Math.min(3, Math.round((x - m.gridLeft + m.gap) / step)));
      return { w: last - col + 1, col };
    }
    const first = Math.max(1, Math.min(end, Math.round((x - m.gridLeft) / step) + 1));
    return { w: end - first + 1, col: first };
  };
  const stop = () => { measure.current = null; setPreview(null); };
  const onDown = (side: Side) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const grid = boxRef.current?.parentElement;
    if (!grid) return;
    e.preventDefault();
    e.stopPropagation();
    try { (e.currentTarget as Element).setPointerCapture?.(e.pointerId); } catch { /* no capture: the moves still reach it while over it */ }
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const g = grid.getBoundingClientRect();
    measure.current = { gridLeft: g.left, unit: (g.width - 2 * gap) / 3, gap, side };
    setPreview({ w, col, px: px(w) });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!measure.current) return;
    const n = snapAt(e.clientX);
    setPreview(p => (p?.w === n.w && p.col === n.col ? p : { ...n, px: px(n.w) }));
  };
  const onUp = (e: React.PointerEvent) => {
    // Read where it ended from the event itself, never from state that may not have caught up
    const n = measure.current ? snapAt(e.clientX) : null;
    stop();
    if (n && (n.w !== w || n.col !== col)) onResize(id, n.w, n.col);
  };
  // Arrow keys: the right edge widens / narrows to the right, the left edge to the left
  const onKey = (side: Side) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); nextWidth(); return; }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const d = e.key === 'ArrowRight' ? 1 : -1;
    if (side === 'right') {
      const last = Math.max(col, Math.min(3, end + d));
      if (last !== end) onResize(id, last - col + 1, col);
    } else {
      const first = Math.max(1, Math.min(end, col + d));
      if (first !== col) onResize(id, end - first + 1, first);
    }
  };
  // Double-click (or Enter): the next width — a third, two thirds, full, then a third again —
  // moved left when it would otherwise run past the third column
  const nextWidth = () => { const n = (w % 3) + 1; onResize(id, n, Math.min(col, 4 - n)); };
  const edge = (side: Side) => {
    // In the gap beside the card; just inside it where the page's edge is (the third column's right, the first column's left)
    const inside = side === 'left' ? col === 1 : end >= 3;
    return (
      <Edge role="separator" aria-orientation="vertical" tabIndex={0} aria-valuemin={1} aria-valuemax={3} aria-valuenow={w}
        data-inside={inside ? '' : undefined} style={{ bottom: MASONRY_GAP, [side]: inside ? 0 : -28 }}
        title="Drag to change the width. Double-click for the next width"
        aria-label={`Width of ${label}: ${w} of 3, from its ${side} edge. Arrow keys change it, Enter gives the next width`} data-active={preview ? '' : undefined}
        onPointerDown={onDown(side)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={stop} onLostPointerCapture={stop}
        onDoubleClick={nextWidth} onKeyDown={onKey(side)} />
    );
  };
  return (
    <Cell ref={boxRef} style={{ gridRowEnd: `span ${span}`, '--col': col, '--w': w } as CSSProperties} data-card-key={id}>
      <div ref={innerRef}>{children}</div>
      {edge('right')}
      {/* A card not in the first column grows and shrinks from its left edge too */}
      {col > 1 && edge('left')}
      {preview && (
        <Ghost aria-hidden="true" style={{ width: preview.px, bottom: MASONRY_GAP, ...(measure.current?.side === 'left' ? { right: 0 } : { left: 0 }) }} />
      )}
    </Cell>
  );
}

const stayPut = () => null;

/* What a dragged card is over: the card under the pointer, else the area (so a drop always lands) */
const collision: CollisionDetection = args => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCorners(args);
};

export function DashboardMasonry({ masonry, render, label, onChange }: {
  masonry: Masonry;
  /** One card (it calls useSortable itself, so its grip drags it) */
  render: (key: string, w: number) => ReactNode;
  label: (key: string) => string;
  /** A card was dropped somewhere or its width changed: the whole arrangement, to save */
  onChange: (next: Masonry) => void;
}) {
  const { setNodeRef } = useDroppable({ id: 'masonry' });
  const gridRef = useRef<HTMLDivElement | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active }: DragEndEvent) => {
    const grid = gridRef.current;
    const key = String(active.id);
    // Where the pointer let go, read from the dragged card's own box as moved (which follows the
    // page's scrolling): the grip is near the card's top-right corner
    const moved = active.rect.current.translated;
    if (!grid || !moved) return;
    const pointer = { x: moved.left + moved.width - GRIP_INSET, y: moved.top + GRIP_INSET };
    const g = grid.getBoundingClientRect();
    const rects = new Map<string, { top: number; height: number }>();
    for (const el of grid.querySelectorAll<HTMLElement>(':scope > [data-card-key]')) {
      const r = el.getBoundingClientRect();
      rects.set(el.dataset.cardKey!, { top: r.top, height: r.height });
    }
    const style = getComputedStyle(grid);
    // Phones draw every card in one column: the drop is then among all of them, columns untouched
    const stacked = style.gridTemplateColumns.trim().split(/\s+/).length === 1;
    const next = placeCard(masonry, key, pointer,
      { left: g.left, width: g.width, gap: parseFloat(style.columnGap) || 0 }, rects, stacked);
    if (next && !sameMasonry(next, masonry)) onChange(next);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={onDragEnd}>
      <SortableContext id="masonry" items={masonry.order} strategy={stayPut}>
        <Grid ref={el => { gridRef.current = el; setNodeRef(el); }} data-masonry="">
          {masonry.order.map(k => (
            <Item key={k} id={k} w={masonry.widths[k] ?? 1} col={masonry.cols[k] ?? 1} label={label(k)}
              onResize={(key, w, col) => {
                const next = resizeCard(masonry, key, w, col);
                if (!sameMasonry(next, masonry)) onChange(next);
              }}>
              {render(k, masonry.widths[k] ?? 1)}
            </Item>
          ))}
        </Grid>
      </SortableContext>
    </DndContext>
  );
}
