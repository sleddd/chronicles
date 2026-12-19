import styled from 'styled-components';
import type { LetterWriter } from '@chronicles/shared';
import { PillButton } from '../../../atoms/PillButton.js';
import { Textarea } from '../../../atoms/Textarea.js';
import { MaterialIcon } from '../../../atoms/MaterialIcon.js';
import { Chip } from '../../../molecules/fields/formKit.js';
import { QuietLink } from '../../../molecules/SettingsGroup.js';
import { Actions, Card, Note } from '../parts.js';
import { nextPrompt, writerName } from '../../../../utils/letterWriters.js';
import { PaneTitle } from './letterParts.js';

/*
 * Write (Smith's Create tab): who it's from — the assistant itself or one of the characters — a
 * note to them (optional, with "Need a prompt?"), and Write. One column, the page's own width.
 */

const Lead = styled.p`
  margin: 8px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  font-style: italic;
  line-height: 1.5;
  color: var(--text-muted);
`;

const FromRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 18px 0 22px;
  & > .label { margin-right: 4px; font-family: var(--font-sans); font-size: 14px; color: var(--text-muted); }
`;

const NoteHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-primary);
`;

const PromptLink = styled(QuietLink)`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-accent-soft);
  text-decoration: none;
  &:hover { color: var(--color-accent-soft); text-decoration: underline; }
`;

interface WritingProps {
  assistantName: string;
  writers: LetterWriter[];
  /** Who writes it: a writer's id, or null for the assistant itself */
  fromId: string | null;
  onFrom: (id: string | null) => void;
  note: string;
  onNote: (note: string) => void;
  busy: boolean;
  problem: string;
  onWrite: () => void;
  onCharacters: () => void;
}

export function LetterWriting({ assistantName, writers, fromId, onFrom, note, onNote, busy, problem, onWrite, onCharacters }: WritingProps) {
  const chosen = writers.find(w => w.id === fromId);
  const signed = writerName(chosen, assistantName);

  return (
    <section aria-label="Write">
      <PaneTitle style={{ fontSize: 30 }}>Write a letter</PaneTitle>
      <Lead>A personal letter written just for you, by {signed}.</Lead>
      <FromRow role="radiogroup" aria-label="From">
        <span className="label" aria-hidden="true">From</span>
        <Chip type="button" role="radio" aria-checked={!chosen} $active={!chosen} onClick={() => onFrom(null)}>{assistantName}</Chip>
        {writers.map(writer => (
          <Chip key={writer.id} type="button" role="radio" aria-checked={chosen?.id === writer.id} $active={chosen?.id === writer.id}
            onClick={() => onFrom(writer.id)}>{writerName(writer, assistantName)}</Chip>
        ))}
        {writers.length === 0 && <QuietLink type="button" onClick={onCharacters}>Add a character</QuietLink>}
      </FromRow>
      <Card aria-label="A note to them">
        <NoteHead>
          <label htmlFor="letter-note">A note to them (optional)</label>
          <PromptLink type="button" title="Start the note from a prompt" onClick={() => onNote(nextPrompt(note))}>
            <MaterialIcon $size={18} aria-hidden="true">auto_awesome</MaterialIcon>Need a prompt?
          </PromptLink>
        </NoteHead>
        <Textarea id="letter-note" value={note} placeholder="Anything you want to tell them first, or what you’d like it to be about…"
          onChange={e => onNote(e.target.value.slice(0, 4_000))} style={{ minHeight: 180 }} />
      </Card>
      {problem && <Note $error role="alert" style={{ marginTop: 14 }}>{problem}</Note>}
      <Actions>
        <PillButton type="button" disabled={busy} onClick={onWrite}>{busy ? 'Writing…' : 'Write'}</PillButton>
      </Actions>
    </section>
  );
}
