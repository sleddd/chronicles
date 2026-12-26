import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styled from 'styled-components';
import { cardLabel } from '../../../styles/cardLabel.js';

/* The Today page's shared pieces (FocusTab, HabitsTab, MedsTab, ListsTab, WinsTab): its cards
   on the page, the dashed "add" rows, the wide main button and the small label over a group. */

/* A card on the page: the panel colour with a hairline, softly rounded like the chat's panel */
export const TCard = styled.div<{ $tint?: boolean }>`
  position: relative;
  padding: 14px 16px;
  border: 1px solid ${({ $tint }) => ($tint ? 'color-mix(in srgb, var(--color-accent) 35%, var(--border-subtle))' : 'var(--border-subtle)')};
  border-radius: 14px;
  /* On the page (the tab view) the panel colour; inside a widget's card, a tile (--today-card, set by TodayWidget) */
  background: ${({ $tint }) => ($tint ? 'color-mix(in srgb, var(--color-accent) 9%, var(--today-card, var(--bg-panel)))' : 'var(--today-card, var(--bg-panel))')};
  font-family: var(--font-sans);
  color: var(--text-primary);
`;

export const TStack = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
`;

/* The row over a tab's content: what it is on the left, where it stands on the right */
export const TRow = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  font-family: var(--font-sans);
  h2 { margin: 0; font-size: 17px; font-weight: 600; color: var(--text-primary); }
  span { font-size: 13px; color: var(--text-muted); white-space: nowrap; }
`;

export const TLabel = styled.h3`
  ${cardLabel}
  margin: 22px 4px 10px;
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  button {
    padding: 0;
    border: none;
    background: none;
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
    color: var(--color-accent-soft, var(--color-accent));
    cursor: pointer;
  }
`;

/* "+ Add priority", "+ New habit", "+ Add medication": a dashed outline the width of the cards */
export const DashedAdd = styled.button`
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 50px;
  padding: 0 16px;
  border: 1px dashed var(--border-dashed, var(--border-strong));
  border-radius: 14px;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-muted);
  text-align: left;
  cursor: pointer;
  & > svg { color: var(--color-accent-soft, var(--color-accent)); }
  @media (hover: hover) { &:hover { color: var(--text-primary); border-color: var(--color-accent-line, var(--color-accent)); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The same outline holding a field while something is being added */
export const DashedForm = styled.form`
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 50px;
  padding: 0 8px 0 16px;
  border: 1px solid var(--color-accent-line, var(--color-accent));
  border-radius: 14px;
  input {
    flex: 1;
    min-width: 0;
    height: 46px;
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-primary);
    background: transparent;
  }
  button {
    flex: none;
    padding: 8px 10px;
    border: none;
    background: none;
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 600;
    color: var(--color-accent-soft, var(--color-accent));
    cursor: pointer;
  }
  button:disabled { color: var(--text-disabled); cursor: default; }
  button[data-quiet] { font-weight: 400; color: var(--text-muted); }
`;

/* The one filled button in a tab: its main action, the width of its card */
export const WideButton = styled.button<{ $quiet?: boolean }>`
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-height: 46px;
  padding: 0 18px;
  border-radius: 999px;
  border: 1px solid ${({ $quiet }) => ($quiet ? 'var(--border-control, var(--border-strong))' : 'var(--color-accent)')};
  background: ${({ $quiet }) => ($quiet ? 'transparent' : 'var(--color-accent)')};
  color: ${({ $quiet }) => ($quiet ? 'var(--text-primary)' : 'var(--on-accent, #15181d)')};
  html[data-theme='dark'] & { color: ${({ $quiet }) => ($quiet ? 'var(--text-primary)' : '#10161a')}; }
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  &:disabled { opacity: 0.5; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

export const CenterLink = styled.button`
  display: block;
  margin: 14px auto 0;
  padding: 6px 8px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 500;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
`;

/* A round tick button in a card (TickMark inside) */
export const TickBtn = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  cursor: pointer;
  &:disabled { cursor: default; opacity: 0.5; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

export const Quiet = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-muted);
`;

export const Problem = styled.p`
  margin: 8px 4px 0;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--color-danger);
`;

/** Where a tab or widget says where it stands ("0/4 priorities", "1 dose"): the element its place gives it —
 *  the tab view's head, across from the date, or the widget's own title row (TodayPanel, TodayWidget) */
export const TodayStatusSlot = createContext<HTMLElement | null>(null);

/** Its standing, drawn in that place (nothing where there is none, e.g. a test of the tab alone) */
export function TodayStatus({ children }: { children: ReactNode }) {
  const slot = useContext(TodayStatusSlot);
  return slot ? createPortal(children, slot) : null;
}
