import { useState } from 'react';
import styled from 'styled-components';
import { LETTER_LENGTHS, type LetterLength, type LetterWriter } from '@chronicles/shared';
import { PillButton } from '../../../atoms/PillButton.js';
import { Textarea } from '../../../atoms/Textarea.js';
import { Toggle } from '../../../atoms/Toggle.js';
import { MaterialIcon } from '../../../atoms/MaterialIcon.js';
import { Icon } from '../../../atoms/core/Icon.jsx';
import { JoinedGroup, JoinedBtn } from '../../../molecules/fields/formKit.js';
import { QuietLink } from '../../../molecules/SettingsGroup.js';
import { HeaderOrb } from '../../AssistantHeader.js';
import { Note } from '../parts.js';
import { LENGTH_LABELS, kindLabel, nextPrompt, toneWords, writerName } from '../../../../utils/letterWriters.js';
import { WriterPicture, letterDay, writtenOn, type StoredLetter } from './letterParts.js';

/*
 * Write (2026-12-26, the user's mockup). Left: who it's from (the assistant or a character, as
 * small pills, with New character), a note to them (optional, with "Need a prompt?"), then, for a character, this letter's length and whether it draws on the day (both
 * start at the character's own settings and change this letter only), and Write letter. Right: who
 * was picked, how their last letter began, and their recent ones (each opens in the Inbox).
 */

const Layout = styled.div`
  container-type: inline-size;
  & > div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(280px, 380px);
    gap: 44px;
    align-items: start;
  }
  @container (max-width: 860px) { & > div { grid-template-columns: minmax(0, 1fr); gap: 28px; } }
`;

/* A section's small label: tracked capitals */
const Label = styled.h4`
  margin: 28px 0 12px;
  font: 600 11px var(--font-sans);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
`;

const FromGrid = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`;

/* Who it's from: a small pill each (picture, name, kind). The one picked keeps the same solid outline
   as the others and adds a tick in the accent */
const FromCard = styled.button<{ $active?: boolean; $dashed?: boolean }>`
  /* ($active only marks the one picked for the tick: the outline never changes) */
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 14px 0 6px;
  border: 1px ${({ $dashed }) => ($dashed ? 'dashed' : 'solid')} ${({ $dashed }) => ($dashed ? 'var(--border-dashed, var(--border-default))' : 'var(--border-subtle)')};
  border-radius: 999px;
  background: ${({ $dashed }) => ($dashed ? 'transparent' : 'var(--bg-panel)')};
  font-family: var(--font-sans);
  text-align: left;
  color: var(--text-primary);
  cursor: pointer;
  ${({ $dashed }) => ($dashed ? 'padding-left: 12px; color: var(--text-secondary); font-size: 14px;' : '')}
  &:hover:not(:disabled) { border-color: var(--border-default); }
  &:disabled { color: var(--text-muted); cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > .who { min-width: 0; display: flex; align-items: baseline; gap: 6px; white-space: nowrap; }
  & .name { font-size: 14px; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
  & .kind { font-size: 12px; color: var(--text-muted); }
  & > .tick {
    flex: none;
    display: grid; place-items: center; width: 16px; height: 16px;
    color: var(--color-accent-soft, var(--color-accent));
  }
`;

const Round = styled.span<{ $size: number }>`
  flex: none;
  display: block;
  width: ${({ $size }) => $size}px;
  height: ${({ $size }) => $size}px;
  border-radius: 50%;
  overflow: hidden;
  & > span { border-radius: 50%; }
`;

const NoteBox = styled.section`
  margin-top: 28px;
  padding: 18px 20px 20px;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  background: var(--bg-panel);
  & h4, & label { margin-top: 0; }
`;

const NoteHead = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  & > h4 { margin-bottom: 12px; }
`;

const PromptLink = styled(QuietLink)`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-accent-soft);
  text-decoration: none;
  &:hover { color: var(--color-accent-soft); text-decoration: underline; }
`;

const Panel = styled.section`
  margin-top: 28px;
  padding: 4px 20px;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  background: var(--bg-panel);
  & > div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    padding: 16px 0;
  }
  & > div + div { border-top: 1px solid var(--border-subtle); }
  & b { display: block; font: 500 15px var(--font-sans); color: var(--text-primary); }
  & small { display: block; margin-top: 2px; font: 400 13px var(--font-sans); color: var(--text-muted); }
  & .end { display: flex; align-items: center; gap: 16px; }
`;

const Foot = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px 20px;
  margin-top: 20px;
  font: 400 14px var(--font-sans);
  color: var(--text-muted);
`;

const Preview = styled.section`
  padding: 22px 22px 20px;
  border: 1px solid var(--border-subtle);
  border-radius: 18px;
  background: var(--bg-panel);
  & > header { display: flex; align-items: center; gap: 14px; font-family: var(--font-sans); }
  & > header b { display: block; font-weight: 500; font-size: 16px; color: var(--text-primary); }
  & > header small { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
  & > blockquote { margin: 18px 0 0; font: italic 300 19px/1.55 var(--font-display); color: var(--text-primary); overflow-wrap: anywhere; }
  & > p { margin: 14px 0 0; font: 400 13px var(--font-sans); color: var(--text-muted); }
`;

const Recent = styled.section`
  margin-top: 18px;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  background: var(--bg-panel);
  overflow: hidden;
  & > h4 { margin: 0; padding: 16px 20px 12px; font: 400 14px var(--font-sans); color: var(--text-muted); }
  & > button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    padding: 14px 20px;
    border: none;
    border-top: 1px solid var(--border-subtle);
    background: none;
    text-align: left;
    font-family: var(--font-sans);
    color: var(--text-primary);
    cursor: pointer;
  }
  & > button:hover .title { color: var(--color-accent-soft); }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  & .title { display: block; font-size: 15px; overflow-wrap: anywhere; }
  & .day { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
  & svg { flex: none; color: var(--text-muted); }
`;

const openingOf = (body: string): string => body.replace(/[*_#`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);

export interface WriteChoices {
  /** This letter's length and whether it draws on the day: a character's letters only */
  length?: LetterLength;
  drawOnMyDay?: boolean;
}

interface WritingProps {
  assistantName: string;
  writers: LetterWriter[];
  letters: StoredLetter[];
  /** Who writes it: a writer's id, or null for the assistant itself */
  fromId: string | null;
  onFrom: (id: string | null) => void;
  note: string;
  onNote: (note: string) => void;
  busy: boolean;
  problem: string;
  onWrite: (choices: WriteChoices) => void;
  /** Add a character, then show it in Characters */
  onNewCharacter: () => void;
  /** Why one can't be added now (still loading, or the list is full); null when it can */
  noNewCharacter: string | null;
  /** Characters, on the one picked */
  onCustomize: () => void;
  onOpenLetter: (id: string) => void;
}

export function LetterWriting({ assistantName, writers, letters, fromId, onFrom, note, onNote, busy, problem, onWrite, onNewCharacter, noNewCharacter, onCustomize, onOpenLetter }: WritingProps) {
  const chosen = writers.find(w => w.id === fromId);
  const signed = writerName(chosen, assistantName);
  // This letter's own length and "draw on my day": they start at the character's, and start again with another character
  const [own, setOwn] = useState<{ forId: string | null; length?: LetterLength; draw?: boolean }>({ forId: fromId });
  if (own.forId !== (chosen?.id ?? null)) setOwn({ forId: chosen?.id ?? null });
  const length = own.length ?? chosen?.length;
  const draw = own.draw ?? chosen?.drawOnMyDay;

  // Theirs: whose letters these are (the assistant's own are the ones with no character still there)
  const theirs = letters.filter(letter => (chosen ? letter.value.writerId === chosen.id : !letter.value.writerId || !writers.some(w => w.id === letter.value.writerId)));
  const last = theirs[0];
  const noteLabel = `A note to ${signed}, optional`;

  return (
    <Layout>
      <div>
        <section aria-label="Write">

          <Label id="letter-from" style={{ marginTop: 6 }}>To:</Label>
          <FromGrid>
            <div role="radiogroup" aria-label="To" style={{ display: 'contents' }}>
            <FromCard type="button" role="radio" aria-checked={!chosen} aria-label={assistantName} $active={!chosen} onClick={() => onFrom(null)}>
              <HeaderOrb size={28} />
              <span className="who"><span className="name">{assistantName}</span><span className="kind">Companion</span></span>
              {!chosen && <span className="tick" aria-hidden="true"><Icon name="check" size={15} strokeWidth={2.4} /></span>}
            </FromCard>
            {writers.map(writer => {
              const active = chosen?.id === writer.id;
              const name = writerName(writer, assistantName);
              return (
                <FromCard key={writer.id} type="button" role="radio" aria-checked={active} aria-label={name} $active={active} onClick={() => onFrom(writer.id)}>
                  <Round $size={28}><WriterPicture wallpaper={writer.wallpaper} name={name} size={28} /></Round>
                  <span className="who"><span className="name">{name}</span><span className="kind">{kindLabel(writer.kind)}</span></span>
                  {active && <span className="tick" aria-hidden="true"><Icon name="check" size={15} strokeWidth={2.4} /></span>}
                </FromCard>
              );
            })}
            </div>
            <FromCard type="button" $dashed disabled={noNewCharacter !== null} title={noNewCharacter ?? undefined} onClick={onNewCharacter}>
              <Icon name="plus" size={14} strokeWidth={2} aria-hidden="true" />New correspondent
            </FromCard>
          </FromGrid>

          {/* The note, in a card of its own */}
          <NoteBox aria-label="A note">
          <NoteHead>
            <Label as="label" htmlFor="letter-note" style={{ display: 'block' }}>A note to {signed} · Optional</Label>
            <PromptLink type="button" title="Start the note from a prompt" onClick={() => onNote(nextPrompt(note))}>
              <MaterialIcon $size={18} aria-hidden="true">auto_awesome</MaterialIcon>Need a prompt?
            </PromptLink>
          </NoteHead>
          <Textarea id="letter-note" aria-label={noteLabel} value={note}
            placeholder="Anything you want to tell them first, or what you’d like it to be about…"
            onChange={e => onNote(e.target.value.slice(0, 4_000))} style={{ minHeight: 150 }} />
          </NoteBox>

          {problem && <Note $error role="alert" style={{ marginTop: 16 }}>{problem}</Note>}
          <Foot>
            {/* The app's standard outlined pill, at its usual size */}
            <PillButton type="button" disabled={busy} onClick={() => onWrite(chosen ? { length, drawOnMyDay: !!draw } : {})}>
              {busy ? 'Sending…' : 'Send'}
            </PillButton>
          </Foot>
        </section>

        <aside aria-label="Preview">
          <Label as="h4" style={{ marginTop: 6 }}>Preview</Label>
          <Preview>
            <header>
              {chosen
                ? <Round $size={48}><WriterPicture wallpaper={chosen.wallpaper} name={signed} size={48} /></Round>
                : <HeaderOrb size={48} />}
              <span>
                <b>From {signed}</b>
                <small>{chosen && length ? LENGTH_LABELS[length] : 'Companion'}</small>
              </span>
            </header>
            {last ? (<>
              <blockquote>{openingOf(last.value.body)}…</blockquote>
              <p>How {signed}’s last one began, not the new one.</p>
            </>) : (
              <p>{signed} hasn’t written to you yet.</p>
            )}
          </Preview>
        {/* A character's letter, in the right column under the preview: its length and whether it draws on the day, for this letter only */}
        {chosen && (
          <Panel aria-label="Tone and length" style={{ marginTop: 18 }}>
            <div>
              <span>
                <b>Tone &amp; length</b>
                <small>Using {signed}’s defaults · {toneWords(chosen)}</small>
              </span>
              <JoinedGroup role="radiogroup" aria-label="Length">
                {LETTER_LENGTHS.map(each => (
                  <JoinedBtn key={each} type="button" role="radio" aria-checked={length === each} $active={length === each} $fill
                    onClick={() => setOwn(now => ({ ...now, length: each }))}>{LENGTH_LABELS[each]}</JoinedBtn>
                ))}
              </JoinedGroup>
            </div>
            <div>
              <span>
                <b>Draw on my day</b>
                <small>Uses your recent activity and journal</small>
              </span>
              <span className="end">
                <Toggle checked={!!draw} aria-label="Draw on my day" onChange={on => setOwn(now => ({ ...now, draw: on }))} />
                <PromptLink type="button" onClick={onCustomize}>Customize</PromptLink>
              </span>
            </div>
          </Panel>
        )}
          {theirs.length > 0 && (
            <Recent aria-label={`Recent from ${signed}`}>
              <h4>Recent from {signed}</h4>
              {theirs.slice(0, 3).map(letter => (
                <button key={letter.id} type="button" onClick={() => onOpenLetter(letter.id)}>
                  <span>
                    <span className="title">{letter.value.title || 'Untitled'}</span>
                    <span className="day">{letterDay(writtenOn(letter))}</span>
                  </span>
                  <Icon name="chevron-right" size={16} aria-hidden="true" />
                </button>
              ))}
            </Recent>
          )}
        </aside>
      </div>
    </Layout>
  );
}
