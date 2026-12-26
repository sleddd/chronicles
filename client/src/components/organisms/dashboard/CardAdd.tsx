import { useState, type ComponentProps } from 'react';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { AutoTextarea } from '../../molecules/fields/AutoTextarea.js';
import { Muted, Row } from './cardParts.js';

/* The add boxes' text: wraps and grows to show everything typed; Enter adds
   the item (no line break) */
const BareAreaBox = styled(AutoTextarea)`
  && {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 16px;
    line-height: 1.4;
    color: var(--text-secondary);
  }
  &::placeholder { color: var(--text-hint); }
`;

function BareArea({ onEnter, ...rest }: Omit<ComponentProps<typeof AutoTextarea>, 'onKeyDown' | 'rows'> & { onEnter: (el: HTMLTextAreaElement) => void }) {
  return <BareAreaBox rows={1} {...rest}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onEnter(e.currentTarget); } }} />;
}

/* A card's add box ("Add a priority", "Add a win", "Write a mantra", "Start a timer for…"):
   a standard outlined text box (the border on the box — inputs are flat app-wide) */
const AddBox = styled.label`
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 52px;
  cursor: text;
  /* Ruled off from the rows above it, like they are from each other */
  ${Row} + & { border-top: 1px solid var(--border-subtle); }
  & > svg { flex: none; width: 18px; color: var(--text-muted); }
  &:focus-within > svg { color: var(--color-accent-link); }
`;

/** Type and press Enter (or, with `addOnBlur`, leave the box) to add; a failed add puts the text back */
export function CardAdd({ label, failed, run, gap = 12, addOnBlur, roomy }: {
  label: string; failed: string; run: (text: string) => Promise<unknown>; gap?: number; addOnBlur?: boolean; roomy?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setError('');
    run(text).catch(err => {
      console.error(`${label} failed:`, err);
      setDraft(text);
      setError(failed);
    });
  };
  return (<>
    <AddBox style={{ marginTop: gap, minHeight: roomy ? 64 : undefined }}>
      <Icon name="plus" size={18} strokeWidth={1.8} aria-hidden="true" />
      <BareArea value={draft} placeholder={label} aria-label={label} maxLength={500}
        onChange={e => setDraft(e.target.value)} onBlur={addOnBlur ? add : undefined} onEnter={add} />
    </AddBox>
    {error && <Muted role="alert" style={{ color: 'var(--color-danger)' }}>{error}</Muted>}
  </>);
}
