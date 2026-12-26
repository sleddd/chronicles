import styled from 'styled-components';
import { cardLabel } from '../../../styles/cardLabel.js';

/* Pieces the home dashboard's cards share: the title row, a row of a list, a muted line, the
   period pill and the row at a card's foot. */

export const SectionHead = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
  h2 { margin: 0; ${cardLabel} }
  span { font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); }
  /* The title row's links: quiet grey at a normal weight, the accent on hover */
  button { padding: 0; border: none; background: none; font-family: var(--font-sans); font-size: 14px; font-weight: 400; color: var(--text-muted); cursor: pointer; white-space: nowrap; transition: color 120ms; }
  button:hover { color: var(--color-accent-link); }
  button:disabled { opacity: 0.6; cursor: default; }
`;

/* A card title with its icon before it (the icon grey, like WidgetHead's) */
export const HeadTitle = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  /* (the icon font and size said again: a card head's own rule for spans — small grey text — would
     otherwise turn the icon into its name, "shopping_cart") */
  && > span:first-child { flex: none; font-family: 'Material Symbols Outlined'; font-size: 24px; color: var(--text-muted); }
`;

/* Hairlines between rows only — none under the last one */
export const Row = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 52px;
  & + & { border-top: 1px solid var(--border-subtle); }
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-secondary);
`;

export const Muted = styled.p`
  margin: 14px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* "This week ⌄": a small outlined pill — the choice and a chevron, the real select invisible over it
   (no span inside: the card's title rule styles a label's span as a title) */
export const PeriodPick = styled.label`
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border-pill, var(--border-card));
  border-radius: 999px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  &:hover, &:focus-within { border-color: var(--control-border); color: var(--text-primary); }
  i { width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); }
  select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
`;

/* A card's foot: an action on the left, a link on the right, ruled off from the rows above */
export const CardFootRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 6px;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
  button { display: inline-flex; align-items: center; gap: 8px; padding: 0; border: none; background: none; font-family: var(--font-sans); font-size: 15px; color: var(--text-secondary); cursor: pointer; white-space: nowrap; transition: color 120ms; }
  button:hover { color: var(--color-accent-link); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;
