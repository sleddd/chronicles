import { useCallback, useEffect, useState } from 'react';
import styled from 'styled-components';
import type { AiLetter, Stored } from '@chronicles/sam';
import { useSam } from '../../../hooks/useSam.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { PillButton } from '../../atoms/PillButton.js';
import { TextInput } from '../../atoms/TextInput.js';
import { Textarea } from '../../atoms/Textarea.js';
import { FormField } from '../../molecules/FormField.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { ChatMarkdown } from '../../molecules/ChatMarkdown.js';
import { WALLPAPERS, wallpaperById, wallpaperThumb } from '../../../utils/wallpapers.js';
import { Actions, Card, CardLabel, DeleteLink, Loading, Note, Prose, Row, RowButton, RowMeta, RowTitle, problemText } from './parts.js';

/* Letters from the assistant, kept apart from memories and the journal: read them, ask for a new
   one (what it's about, and optionally a title, who it's written as and a picture to go with it),
   edit one, delete one. A letter's picture is only ever one of the app's own backgrounds, looked
   up by id — never an address stored in the letter, so nothing loads from elsewhere. */

const Letter = styled.article`
  margin-top: 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg, 6px);
  overflow: hidden;
`;

const LetterPicture = styled.div<{ $src: string }>`
  height: 120px;
  background: center / cover no-repeat url(${({ $src }) => $src});
`;

const LetterBody = styled.div`
  padding: 20px 22px;
  h4.title { margin: 0 0 4px; font-family: var(--font-display); font-size: 26px; font-weight: 300; color: var(--text-primary); }
`;

const Pictures = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
`;

const PictureTile = styled.button<{ $src?: string }>`
  height: 60px;
  border: 1px solid var(--border-card);
  border-radius: var(--r-lg, 6px);
  background: ${({ $src }) => ($src ? `center / cover no-repeat url(${$src})` : 'transparent')};
  color: var(--text-muted);
  font: 400 13px var(--font-sans);
  cursor: pointer;
  &[aria-pressed='true'] { outline: 2px solid var(--color-accent-line); outline-offset: 1px; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

/** The app's own picture for a letter, or none (an unknown value — a link, say — is never loaded) */
const pictureFor = (wallpaper: string | undefined) => {
  const known = wallpaperById(wallpaper);
  return known ? wallpaperThumb(known.id) : null;
};

export function LettersTab() {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const [letters, setLetters] = useState<Stored<AiLetter>[] | null>(null);
  const [problem, setProblem] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; title: string; body: string } | null>(null);
  const [asking, setAsking] = useState<{ prompt: string; title: string; character: string; wallpaper: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const all = await sam.store.letters();
      // A letter moved in keeps the day it was written (writtenAt); the row's createdAt is when it moved
      setLetters([...all].sort((a, b) => (b.value.writtenAt ?? b.createdAt).localeCompare(a.value.writtenAt ?? a.createdAt)));
    } catch (err) {
      setLetters([]);
      setProblem(problemText(err, 'The letters couldn’t be loaded.'));
    }
  }, [sam]);
  useEffect(() => { void load(); }, [load]);

  const write = async () => {
    if (!asking || !asking.prompt.trim()) return;
    setBusy(true);
    setProblem('');
    try {
      const letter = await sam.writeLetter({
        prompt: asking.prompt.trim(),
        ...(asking.title.trim() ? { title: asking.title.trim() } : {}),
        ...(asking.character.trim() ? { character: asking.character.trim() } : {}),
        ...(asking.wallpaper ? { wallpaper: asking.wallpaper } : {}),
      });
      setLetters(prev => [letter, ...(prev ?? [])]);
      setAsking(null);
      setOpenId(letter.id);
    } catch (err) {
      setProblem(problemText(err, 'The letter couldn’t be written. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (letter: Stored<AiLetter>) => {
    if (!editing) return;
    setBusy(true);
    setProblem('');
    try {
      const saved = await sam.store.saveLetter(
        { ...letter.value, title: editing.title.trim(), body: editing.body, editedByPerson: true },
        { id: letter.id, version: letter.version },
      );
      setLetters(prev => prev?.map(l => (l.id === saved.id ? saved : l)) ?? prev);
      setEditing(null);
    } catch (err) {
      setProblem(problemText(err, 'That didn’t save. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setProblem('');
    try {
      await sam.store.deleteLetter(id);
      setLetters(prev => prev?.filter(l => l.id !== id) ?? prev);
      if (openId === id) setOpenId(null);
    } catch (err) {
      setProblem(problemText(err, 'That letter couldn’t be deleted. Try again.'));
    }
  };

  if (!letters) return <Loading />;

  return (
    <>
      <Card aria-label="Ask for a letter">
        <CardLabel><span>Ask for a letter</span></CardLabel>
        {asking ? (
          <>
            <FormField label="What it’s about" htmlFor="letter-prompt">
              <Textarea id="letter-prompt" value={asking.prompt} onChange={e => setAsking(a => a && { ...a, prompt: e.target.value.slice(0, 4000) })}
                style={{ minHeight: 110 }} />
            </FormField>
            <FormField label="Title (optional)" htmlFor="letter-title">
              <TextInput id="letter-title" value={asking.title} maxLength={200} onChange={e => setAsking(a => a && { ...a, title: e.target.value })} />
            </FormField>
            <FormField label="Written as (optional)" htmlFor="letter-character">
              <TextInput id="letter-character" value={asking.character} maxLength={120} placeholder={name}
                onChange={e => setAsking(a => a && { ...a, character: e.target.value })} />
            </FormField>
            <FormField label="Picture (optional)">
              <Pictures role="group" aria-label="Picture">
                <PictureTile type="button" aria-pressed={!asking.wallpaper} onClick={() => setAsking(a => a && { ...a, wallpaper: '' })}>None</PictureTile>
                {WALLPAPERS.slice(0, 11).map((w, i) => (
                  <PictureTile key={w.id} type="button" $src={wallpaperThumb(w.id)} aria-pressed={asking.wallpaper === w.id}
                    aria-label={`Picture ${i + 1}`} onClick={() => setAsking(a => a && { ...a, wallpaper: w.id })} />
                ))}
              </Pictures>
            </FormField>
            <Actions>
              <PillButton type="button" disabled={busy || !asking.prompt.trim()} onClick={() => void write()}>{busy ? 'Writing…' : 'Write it'}</PillButton>
              <PillButton type="button" $variant="neutral" disabled={busy} onClick={() => setAsking(null)}>Cancel</PillButton>
            </Actions>
          </>
        ) : (
          <>
            <Note>{name} writes you a letter about whatever you ask, in its own voice.</Note>
            <Actions>
              <PillButton type="button" onClick={() => setAsking({ prompt: '', title: '', character: '', wallpaper: '' })}>Write a letter</PillButton>
            </Actions>
          </>
        )}
      </Card>

      <Card aria-label="Letters">
        <CardLabel><span>Letters</span></CardLabel>
        {problem && <Note $error role="alert" style={{ marginBottom: 12 }}>{problem}</Note>}
        {letters.length === 0 && !problem && <Note>No letters yet.</Note>}
        {letters.map(letter => {
          const picture = pictureFor(letter.value.wallpaper);
          const isOpen = openId === letter.id;
          return (
            <Row key={letter.id}>
              <RowButton type="button" aria-expanded={isOpen} onClick={() => { setOpenId(isOpen ? null : letter.id); setEditing(null); }}>
                <RowTitle>{letter.value.title || 'A letter'}</RowTitle>
                <RowMeta>{[letter.value.character ? `From ${letter.value.character}` : '', day(letter.value.writtenAt ?? letter.createdAt), letter.value.editedByPerson ? 'Edited by you' : ''].filter(Boolean).join(' · ')}</RowMeta>
              </RowButton>
              {isOpen && (editing?.id === letter.id ? (
                <div style={{ marginTop: 14 }}>
                  <FormField label="Title" htmlFor={`letter-edit-title-${letter.id}`}>
                    <TextInput id={`letter-edit-title-${letter.id}`} value={editing.title} maxLength={200} onChange={e => setEditing(ed => ed && { ...ed, title: e.target.value })} />
                  </FormField>
                  <FormField label="Letter" htmlFor={`letter-edit-body-${letter.id}`}>
                    <Textarea id={`letter-edit-body-${letter.id}`} value={editing.body} onChange={e => setEditing(ed => ed && { ...ed, body: e.target.value.slice(0, 100_000) })} style={{ minHeight: 240 }} />
                  </FormField>
                  <Actions>
                    <PillButton type="button" disabled={busy} onClick={() => void saveEdit(letter)}>{busy ? 'Saving…' : 'Save'}</PillButton>
                    <PillButton type="button" $variant="neutral" disabled={busy} onClick={() => setEditing(null)}>Cancel</PillButton>
                  </Actions>
                </div>
              ) : (
                <Letter aria-label={letter.value.title || 'A letter'}>
                  {picture && <LetterPicture $src={picture} aria-hidden="true" />}
                  <LetterBody>
                    <h4 className="title">{letter.value.title || 'A letter'}</h4>
                    {letter.value.character && <Note style={{ marginBottom: 12 }}>From {letter.value.character}</Note>}
                    <Prose><ChatMarkdown text={letter.value.body} /></Prose>
                    <Actions>
                      <QuietLink type="button" onClick={() => setEditing({ id: letter.id, title: letter.value.title, body: letter.value.body })}>Edit</QuietLink>
                      <DeleteLink onDelete={() => void remove(letter.id)} />
                    </Actions>
                  </LetterBody>
                </Letter>
              ))}
            </Row>
          );
        })}
      </Card>
    </>
  );
}
