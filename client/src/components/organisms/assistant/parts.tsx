import { useId, useState, type ReactNode } from 'react';
import styled from 'styled-components';
import { AI_STORE_FULL, AI_STORE_NOT_ENABLED } from '@chronicles/shared';
import { cardLabel } from '../../../styles/cardLabel.js';
import { entryRowPlain } from '../../../styles/entryRow.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { Icon } from '../../atoms/core/Icon.jsx';

/* Shared pieces of the assistant's page (views/AssistantView.tsx): the card, its label, the list
   rows (the app's one plain row style), the inline confirmation, and the words for a failure. */

/* A lifted panel: the card colour with a hairline, no shadow (resting panels never have one) */
export const Card = styled.section`
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg, 6px);
  padding: 24px 28px;
  & + & { margin-top: 20px; }
  @media (max-width: 480px) { padding: 18px 16px; }
`;

/* The dashboards' card label over a light rule, 16px above the content */
export const CardLabel = styled.h3`
  ${cardLabel}
  margin: 0 0 16px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 12px;
  & > span:last-child:not(:first-child) { margin-left: auto; text-transform: none; letter-spacing: normal; font-weight: 400; }
`;

/* A foldable card's head: the whole label row is the button, the chevron at its right */
const FoldHead = styled.button`
  ${cardLabel}
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  margin: 0;
  padding: 0 0 10px;
  border: none;
  border-bottom: 1px solid var(--border-subtle);
  background: none;
  text-align: left;
  cursor: pointer;
  &[aria-expanded='false'] { padding-bottom: 0; border-bottom-color: transparent; }
  &:hover { color: var(--text-secondary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 4px; }
  .aside { margin-left: auto; text-transform: none; letter-spacing: normal; font-weight: 400; }
  .aside + .chevron { margin-left: 0; }
  .chevron { margin-left: auto; display: inline-flex; color: var(--text-muted); transition: transform 160ms ease; }
  &[aria-expanded='true'] .chevron { transform: rotate(180deg); }
  @media (prefers-reduced-motion: reduce) { .chevron { transition: none; } }
`;

const FoldBody = styled.div`
  margin-top: 16px;
`;

function readFolds(storageKey: string): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, boolean>; } catch { return {}; }
}

/**
 * A card whose label opens and folds it, so a long page reads one section at a time. Open or
 * folded is remembered per browser under `storageKey` (`{ [id]: open }`); `defaultOpen` until then.
 */
export function FoldCard({ id, storageKey, title, aside, defaultOpen = false, children }: {
  id: string; storageKey: string; title: ReactNode; aside?: ReactNode; defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readFolds(storageKey)[id] ?? defaultOpen);
  const bodyId = useId();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try { localStorage.setItem(storageKey, JSON.stringify({ ...readFolds(storageKey), [id]: next })); } catch { /* storage unavailable */ }
  };
  return (
    <Card aria-label={typeof title === 'string' ? title : undefined}>
      <h3 style={{ margin: 0 }}>
        <FoldHead type="button" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          <span>{title}</span>
          {aside && <span className="aside">{aside}</span>}
          <span className="chevron" aria-hidden="true"><Icon name="chevron-down" size={18} strokeWidth={1.8} /></span>
        </FoldHead>
      </h3>
      <FoldBody id={bodyId} hidden={!open}>{children}</FoldBody>
    </Card>
  );
}

/* A list's row: flush with the list's edge, a hairline under it, the accent outline on hover */
export const Row = styled.div<{ $active?: boolean }>`
  ${entryRowPlain}
  --row-plain-bg: transparent;
  padding: 14px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-family: var(--font-sans);
`;

export const RowButton = styled.button`
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  font: inherit;
  cursor: pointer;
  color: inherit;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 4px; }
`;

export const RowTitle = styled.span`
  display: block;
  font-size: 15px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
`;

export const RowMeta = styled.span`
  display: block;
  margin-top: 3px;
  font-size: 13px;
  color: var(--text-muted);
`;

export const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
`;

export const Note = styled.p<{ $error?: boolean }>`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: ${({ $error }) => ($error ? 'var(--color-danger)' : 'var(--text-muted)')};
`;

/* Model text as the app shows it (ChatMarkdown) — paragraphs, lists, bold */
export const Prose = styled.div`
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  p { margin: 0; }
  p + p, p + ul, p + ol, ul + p, ol + p, h4 + *, * + h4 { margin-top: 10px; }
  h4 { margin: 0; font-size: 15px; font-weight: 600; }
  ul, ol { margin: 0; padding-left: 22px; }
  code { font-family: var(--mono, monospace); font-size: 13px; }
`;

export const Edited = styled.span`
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 400;
  letter-spacing: normal;
  text-transform: none;
  color: var(--text-muted);
`;

/** A failure in words: the AI store not set up for the account says so plainly */
export function problemText(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : '';
  const code = (err as { code?: unknown } | null)?.code;
  if (code === AI_STORE_FULL) return message || 'The AI store is full. Delete some conversations, letters or memories to make room.';
  if (message.includes(AI_STORE_NOT_ENABLED)) return 'The AI store isn’t set up for this account yet. Turn Extended off and on again.';
  if (message.includes(AI_STORE_FULL)) return 'The AI store is full. Delete some conversations, letters or memories to make room.';
  return message || fallback;
}

/** Delete with a second click to confirm (never window.confirm, which Safari on iPad blocks) */
export function DeleteLink({ onDelete, label = 'Delete', confirm = 'Delete for good?' }: { onDelete: () => void; label?: string; confirm?: string }) {
  const [armed, setArmed] = useState(false);
  return (
    <QuietLink type="button" $danger={armed} onBlur={() => setArmed(false)}
      onClick={() => { if (armed) { setArmed(false); onDelete(); } else setArmed(true); }}>
      {armed ? confirm : label}
    </QuietLink>
  );
}

export function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return <Note role="status">{children}</Note>;
}
