import { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import type { AiLetter, LetterWriter } from '@chronicles/shared';
import { PillButton } from '../../../atoms/PillButton.js';
import { TextInput } from '../../../atoms/TextInput.js';
import { Textarea } from '../../../atoms/Textarea.js';
import { FormField } from '../../../molecules/FormField.js';
import { QuietLink } from '../../../molecules/SettingsGroup.js';
import { FilterPick } from '../../../molecules/FilterPick.js';
import { RoundSearch } from '../../../molecules/RoundSearch.js';
import { ChatMarkdown } from '../../../molecules/ChatMarkdown.js';
import { Icon } from '../../../atoms/core/Icon.jsx';
import { Actions, DeleteLink, Note, Prose } from '../parts.js';
import { writerName } from '../../../../utils/letterWriters.js';
import { useSpeechState } from '../../../../hooks/useSpeech.js';
import { speak, speechState, stop as stopSpeech, unlockAudio } from '../../../../services/speech.js';
import { storedReplyWithheld } from '../../../../services/replyScreen.js';

const speechStateTag = () => speechState().tag;
import {
  FavoriteHeart, WriterPicture, letterDay, letterFrom, letterPicture, writtenOn, type StoredLetter,
} from './letterParts.js';

/*
 * The letters (Smith's Inbox), with the app's usual filter row over them — Show (All / Favourites),
 * From (every writer, the assistant itself, or one character) and the rounded search — then the
 * letters newest first (each with its writer's picture, title, who it's from, when, and its heart)
 * beside the one open to read: its writer's picture across the top, the title, who it's from and
 * when, the letter, and Favourite / Hear it / Copy / Edit / Delete (Hear it reads it in the letters
 * voice, Settings → Voice; Stop while it plays). Narrow, the list alone, a letter opening
 * on its own.
 */

/** Which letters show: all or the favourites, from everyone or one writer ('self' = the assistant itself) */
export interface InboxFilter { show: 'all' | 'favorites'; from: 'all' | string }
export const ALL_LETTERS: InboxFilter = { show: 'all', from: 'all' };
const SELF = 'self';

const Frame = styled.div`
  container-type: inline-size;
`;

const Columns = styled.div`
  display: grid;
  grid-template-columns: minmax(240px, 340px) minmax(0, 1fr);
  align-items: start;
  & > * { min-width: 0; }
  & > * + * { border-left: 1px solid var(--border-subtle); padding-left: 28px; }
  & > *:first-child { padding-right: 28px; }
  /* A phone: the list alone, or the letter opened from it alone */
  @container (max-width: 640px) {
    grid-template-columns: minmax(0, 1fr);
    & > * + * { border-left: none; padding-left: 0; }
    & > *:first-child { padding-right: 0; }
    &[data-reading] > .inbox-list { display: none; }
    &:not([data-reading]) > .inbox-reader { display: none; }
  }
  .inbox-back { display: none; }
  @container (max-width: 640px) { .inbox-back { display: inline-flex; margin-bottom: 14px; } }
`;

/* The filter row, as on the app's other lists (EntryTableList): pills, then the search at its end */
const FilterRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  margin: 0 0 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border-subtle);
`;

const Search = styled(RoundSearch)`
  margin-left: auto;
  width: 320px;
  @media (max-width: 768px) { margin-left: 0; width: 100%; order: -1; }
`;





/** How a letter opens, as plain words */
const List = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  & > li + li { border-top: 1px solid var(--border-subtle); }
`;

/* A letter in the list: the app's one plain row (an accent outline on hover and on the open one) */
/* A letter in the list. The one open has an accent bar down its right edge, never an outline */
const LetterRow = styled.div<{ $active?: boolean }>`
  position: relative;
  ${({ $active }) => ($active ? `&::after { content: ''; position: absolute; top: 0; right: 0; bottom: 0; width: 3px; border-radius: 2px; background: var(--color-accent-nav, var(--color-accent)); }` : '')}
  padding-right: 14px;
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 12px 0;
`;

const RowOpen = styled.button`
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  font-family: var(--font-sans);
  color: inherit;
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 4px; }
  & > span:last-child { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .title { font-size: 15px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { font-size: 13px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

const Reader = styled.article`
  min-width: 0;
`;

const ReaderPicture = styled.div`
  height: 190px;
  margin-bottom: 18px;
  border-radius: var(--r-lg, 6px);
  overflow: hidden;
  /* The picture fades into the page at its foot */
  mask-image: linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%);
`;

const ReaderTitle = styled.h3`
  margin: 0 0 6px;
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 300;
  line-height: 1.15;
  color: var(--text-primary);
  overflow-wrap: anywhere;
`;

const ReaderMeta = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

const ReaderTools = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  /* A line above the controls and one under them */
  margin-top: 16px;
  padding: 14px 0;
  border-top: 1px solid var(--border-default);
  border-bottom: 1px solid var(--border-default);
  margin-bottom: 18px;
`;

const YouWroteLabel = styled.span`
  font-style: normal;
  font-weight: 600;
`;

const YouWrote = styled.p`
  margin: 0 0 16px;
  font-family: var(--font-sans);
  font-size: 14px;
  font-style: italic;
  line-height: 1.55;
  color: var(--text-muted);
  white-space: pre-wrap;
`;

/** How many the list shows at a time */
export const PAGE_SIZE = 10;

/* Newer | 1–15 of 52 | Older, under the list */
const Pager = styled.nav`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  font: 400 13px var(--font-sans);
  color: var(--text-muted);
  & > button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 6px 4px;
    border: none;
    background: none;
    font: 500 14px var(--font-sans);
    color: var(--color-accent-soft);
    cursor: pointer;
  }
  & > button:disabled { color: var(--text-disabled); cursor: default; }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

interface InboxProps {
  letters: StoredLetter[];
  writers: LetterWriter[];
  assistantName: string;
  openId: string | null;
  onOpen: (id: string | null) => void;
  filter: InboxFilter;
  onFilter: (filter: InboxFilter) => void;
  busy: boolean;
  onFavorite: (letter: StoredLetter) => void;
  onSave: (letter: StoredLetter, change: Pick<AiLetter, 'title' | 'body'>) => Promise<boolean>;
  onDelete: (id: string) => void;
  onCopy: (letter: StoredLetter) => void;
  onWrite: () => void;
  /** Arriving with a letter to read (one just written, or picked on Write): it opens to read, on a phone too */
  startReading?: boolean;
}

/** Whose a letter is, as the filter knows it: a writer still there, else the assistant itself */
const ownerKey = (letter: AiLetter, writers: LetterWriter[]): string =>
  letter.writerId && writers.some(w => w.id === letter.writerId) ? letter.writerId : SELF;

export function LetterInbox(props: InboxProps) {
  const { letters, writers, assistantName, openId, onOpen, filter, onFilter } = props;
  const [search, setSearch] = useState('');
  const [reading, setReading] = useState(() => !!props.startReading && !!openId);

  const owners = useMemo(() => [
    { key: SELF, name: assistantName },
    ...writers.map(w => ({ key: w.id, name: writerName(w, assistantName) })),
  ], [writers, assistantName]);
  // A writer since deleted: back to everyone's
  const from = filter.from === 'all' || owners.some(o => o.key === filter.from) ? filter.from : 'all';

  const words = search.trim().toLowerCase();
  const shown = letters.filter(letter => {
    if (filter.show === 'favorites' && !letter.value.favorite) return false;
    if (from !== 'all' && ownerKey(letter.value, writers) !== from) return false;
    if (!words) return true;
    return [letter.value.title, letter.value.body, letter.value.yourMessage ?? ''].some(text => text.toLowerCase().includes(words));
  });
  // 10 at a time. It starts on the page holding the open letter, and goes back to the first page
  // when the search or a filter changes
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const [pageAt, setPageAt] = useState(() => Math.max(0, Math.floor(shown.findIndex(l => l.id === openId) / PAGE_SIZE)));
  const [pageFor, setPageFor] = useState(`${words}|${filter.show}|${from}`);
  if (pageFor !== `${words}|${filter.show}|${from}`) { setPageFor(`${words}|${filter.show}|${from}`); setPageAt(0); }
  const page = Math.min(pageAt, pages - 1);
  const onPage = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const open = shown.find(l => l.id === openId) ?? onPage[0];
  const fromName = from === 'all' ? 'Everyone' : owners.find(o => o.key === from)?.name ?? 'Everyone';

  const choose = (letter: StoredLetter) => { onOpen(letter.id); setReading(true); };

  return (
    <Frame>
      <FilterRow role="group" aria-label="Filters">
        <FilterPick name="Show" value={filter.show === 'favorites' ? 'Favourites' : 'All'} set={filter.show === 'favorites'}>
          <select aria-label="Show" value={filter.show} onChange={e => onFilter({ ...filter, show: e.target.value as InboxFilter['show'] })}>
            <option value="all">All</option>
            <option value="favorites">Favourites</option>
          </select>
        </FilterPick>
        <FilterPick name="From" value={fromName} set={from !== 'all'}>
          <select aria-label="From" value={from} onChange={e => onFilter({ ...filter, from: e.target.value })}>
            <option value="all">Everyone</option>
            {owners.map(owner => <option key={owner.key} value={owner.key}>{owner.name}</option>)}
          </select>
        </FilterPick>
        <Search ariaLabel="Search" value={search} onChange={setSearch} placeholder="Search" />
      </FilterRow>

      <Columns data-reading={reading && open ? '' : undefined}>
        <section className="inbox-list" aria-label="Inbox">
          {shown.length === 0 && (
            <Note style={{ padding: '12px 0' }}>
              {words ? 'Nothing matches.' : filter.show === 'favorites' ? 'No favourites yet. Tap the heart on one to keep it here.' : 'Nothing here yet.'}
            </Note>
          )}
          {letters.length === 0 && !words && (
            <Actions><PillButton type="button" onClick={props.onWrite}>Write</PillButton></Actions>
          )}
          <List aria-label="Letters">
            {onPage.map(letter => {
              const writtenBy = letterFrom(letter.value, writers, assistantName);
              const isOpen = open?.id === letter.id;
              return (
                <li key={letter.id}>
                  <LetterRow $active={isOpen}>
                    <RowOpen type="button" aria-current={isOpen ? 'true' : undefined} onClick={() => choose(letter)}>
                      <WriterPicture wallpaper={letterPicture(letter.value, writtenBy.writer)} name={writtenBy.name} size={48} />
                      <span>
                        <span className="title">{letter.value.title || 'A letter'}</span>
                        <span className="meta">{writtenBy.name} · {letterDay(writtenOn(letter))}</span>
                      </span>
                    </RowOpen>
                  </LetterRow>
                </li>
              );
            })}
          </List>
          {pages > 1 && (
            <Pager aria-label="Pages">
              <button type="button" disabled={page === 0} onClick={() => setPageAt(page - 1)}>
                <Icon name="chevron-left" size={15} aria-hidden="true" />Newer
              </button>
              <span aria-live="polite">{page * PAGE_SIZE + 1}–{Math.min(shown.length, (page + 1) * PAGE_SIZE)} of {shown.length}</span>
              <button type="button" disabled={page >= pages - 1} onClick={() => setPageAt(page + 1)}>
                Older<Icon name="chevron-right" size={15} aria-hidden="true" />
              </button>
            </Pager>
          )}
        </section>

        <div className="inbox-reader">
          <QuietLink type="button" className="inbox-back" onClick={() => setReading(false)}>Back</QuietLink>
          {open
            ? <LetterReader key={open.id} {...props} letter={open} />
            : <Note>Nothing to read here yet.</Note>}
        </div>
      </Columns>
    </Frame>
  );
}

function LetterReader({ letter, writers, assistantName, busy, onFavorite, onSave, onDelete, onCopy }: InboxProps & { letter: StoredLetter }) {
  const [editing, setEditing] = useState<{ title: string; body: string } | null>(null);
  const from = letterFrom(letter.value, writers, assistantName);
  const picture = letterPicture(letter.value, from.writer);
  const title = letter.value.title || 'A letter';
  const speech = useSpeechState();
  const tag = `letter-${letter.id}`;
  const hearing = speech.speaking && speech.tag === tag;
  // Reading another letter (or leaving the letters) stops this one being read
  useEffect(() => () => { if (speechStateTag() === tag) stopSpeech(); }, [tag]);
  // A letter as written (not edited by them) that the chat's patterns find harm in: never shown or read aloud
  const withheld = !letter.value.editedByPerson && storedReplyWithheld(letter.value.body);

  if (editing) {
    return (
      <Reader aria-label={`Editing ${title}`}>
        <FormField label="Title" htmlFor="letter-edit-title">
          <TextInput id="letter-edit-title" value={editing.title} maxLength={200} onChange={e => setEditing(ed => ed && { ...ed, title: e.target.value })} />
        </FormField>
        <FormField label="Letter" htmlFor="letter-edit-body">
          <Textarea id="letter-edit-body" value={editing.body} onChange={e => setEditing(ed => ed && { ...ed, body: e.target.value.slice(0, 100_000) })} style={{ minHeight: 320 }} />
        </FormField>
        <Actions>
          <PillButton type="button" disabled={busy || !editing.body.trim()}
            onClick={() => { void onSave(letter, { title: editing.title.trim() || title, body: editing.body }).then(ok => { if (ok) setEditing(null); }); }}>
            {busy ? 'Saving…' : 'Save'}
          </PillButton>
          <PillButton type="button" $variant="neutral" disabled={busy} onClick={() => setEditing(null)}>Cancel</PillButton>
        </Actions>
      </Reader>
    );
  }

  return (
    <Reader aria-label={title}>
      {picture && <ReaderPicture><WriterPicture wallpaper={picture} name={from.name} large /></ReaderPicture>}
      <ReaderTitle>{title}</ReaderTitle>
      <ReaderMeta>
        From {from.name} · {letterDay(writtenOn(letter), true)}{letter.value.editedByPerson ? ' · Edited by you' : ''}
      </ReaderMeta>
      <ReaderTools>
        <FavoriteHeart on={!!letter.value.favorite} onToggle={() => onFavorite(letter)} />
        {!withheld && (<>
          <QuietLink type="button" aria-pressed={hearing}
            onClick={() => { if (hearing) { stopSpeech(); return; } unlockAudio(); speak(letter.value.body, { voice: 'letters', tag }); }}>
            {hearing ? 'Stop' : 'Hear it'}
          </QuietLink>
          <QuietLink type="button" onClick={() => onCopy(letter)}>Copy</QuietLink>
          <QuietLink type="button" onClick={() => setEditing({ title: letter.value.title, body: letter.value.body })}>Edit</QuietLink>
        </>)}
        <DeleteLink onDelete={() => onDelete(letter.id)} />
      </ReaderTools>
      {letter.value.yourMessage?.trim() && <YouWrote><YouWroteLabel>You wrote: </YouWroteLabel>{letter.value.yourMessage}</YouWrote>}
      {withheld
        ? <Note>This letter was withheld because it wasn’t safe to show.</Note>
        : <Prose><ChatMarkdown text={letter.value.body} /></Prose>}
    </Reader>
  );
}
