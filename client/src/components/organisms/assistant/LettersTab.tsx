import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import styled from 'styled-components';
import type { AiLetter, LetterWriter } from '@chronicles/shared';
import { useSam } from '../../../hooks/useSam.js';
import { useLetterWriters } from '../../../hooks/useLetterWriters.js';
import { MAX_WRITERS } from '../../../utils/letterWriters.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { SectionTabBar, SectionTab } from '../../../styles/sectionTabs.js';
import { CrisisCard, SupportNotice } from '../../molecules/CrisisCard.js';
import { showFlash } from '../../../services/flashNotice.js';
import { classifyRisk } from '../../../services/aiAssistant.js';
import { queueAnalyticsEvent } from '../../../services/analyticsQueue.js';
import { maxRisk, minorPattern, patternScreen, NO_RISK, type RiskResult } from '../../../utils/chatSafety.js';
import { screenFinishedReply } from '../../../services/replyScreen.js';
import { Loading, Note, problemText } from './parts.js';
import { newestFirst, type StoredLetter } from './letters/letterParts.js';
import { ALL_LETTERS, LetterInbox, type InboxFilter } from './letters/LetterInbox.js';
import { LetterWriting, type WriteChoices } from './letters/LetterWriting.js';
import { LetterCharacters } from './letters/LetterCharacters.js';

/*
 * Letters from the assistant — Smith's separate letters feature, carried into Chronicles (Extended),
 * kept apart from memories and the journal. Three panes, switched like the app's other sub-tabs:
 *  - Inbox: the app's filter row (Show All / Favourites, From everyone / one writer, search), the
 *    letters newest first, and the one open.
 *  - Write: who it's from (the assistant itself or one of the characters), a note
 *    to them (optional) and, for a character, this letter's own length and "draw on my day", then
 *    `sam.writeLetter({ writer, prompt })`; the new letter opens in the inbox.
 *  - Characters: who writes them, each with their own name, kind (Romantic, Friend or Mentor),
 *    voice, tone, length, samples, rules and picture — the sealed setting `aiLetterWriters`.
 * Who writes the next letter is also whose settings Characters shows (as in Smith).
 * A letter's picture is only ever one of the app's own wallpapers, looked up by id.
 *
 * Safety, as Smith did and as the chat does (utils/chatSafety.ts): what they write is screened
 * before anything is sent — the local patterns and the classifier. A likely minor (either says
 * so) gets no letter: "Letters are for adults 18 and older.", and the chat and letters lock for
 * the rest of the session (the assistant store's minor lock, the one the chat uses). A sign of
 * risk sends the request with `touchesRisk` (Smith's letter safe rules) and shows the chat's
 * support for it — the quiet notice, or the full card for an urgent sign. An empty request is just written.
 * The letter written is screened as a chat reply is (services/replyScreen.ts: the patterns, then the
 * classifier for one that touches these subjects, withheld if that review fails) before it shows or
 * can be read aloud; one withheld is deleted from the store and the chat's withheld notice shows.
 */

/** Said when a letter is refused for a likely minor */
export const LETTERS_FOR_ADULTS = 'Letters are for adults 18 and older.';

type Pane = 'inbox' | 'write' | 'characters';
const PANES: { value: Pane; label: string }[] = [
  { value: 'write', label: 'Write' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'characters', label: 'Correspondents' },
];

const Switch = styled.div`
  margin-bottom: 24px;
  /* A line after the tabs: the bar's own hairline, a step firmer; on a background photo (where the
     bar is a frosted strip with no line of its own) a line under the strip */
  & > nav { border-bottom-color: var(--border-default); }
  html[data-wallpaper] & { padding-bottom: 16px; border-bottom: 1px solid var(--border-default); }
`;

export function LettersTab() {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const minorLocked = useAssistantStore(s => s.minorLocked);
  const lockForMinor = useAssistantStore(s => s.lockForMinor);
  const writersApi = useLetterWriters();
  const { writers } = writersApi;
  const [pane, setPane] = useState<Pane>('write');
  // Clicking Letters in the nav always lands on Write, from the page's own Inbox too (what's being written is kept)
  const visit = useLocation().key;
  const lastVisit = useRef(visit);
  useEffect(() => {
    if (lastVisit.current === visit) return;
    lastVisit.current = visit;
    setPane('write');
  }, [visit]);
  const [letters, setLetters] = useState<StoredLetter[] | null>(null);
  const [problem, setProblem] = useState('');
  const [writeProblem, setWriteProblem] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  /** The inbox is being opened on a letter to read (one just received, or picked on Write) */
  const [arriving, setArriving] = useState(false);
  const [filter, setFilter] = useState<InboxFilter>(ALL_LETTERS);
  /** Who writes the next letter, and whose settings Characters shows: null = the assistant itself */
  const [writerId, setWriterId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [writing, setWriting] = useState(false);
  const [saving, setSaving] = useState(false);
  /** The sign of risk the last request showed (or the letter withheld), for its support */
  const [support, setSupport] = useState<(RiskResult & { withheld?: boolean }) | null>(null);
  const chosen = writers.find(w => w.id === writerId);

  const load = useCallback(async () => {
    try {
      setLetters(newestFirst(await sam.store.letters()));
    } catch (err) {
      setLetters([]);
      setProblem(problemText(err, 'The letters couldn’t be loaded.'));
    }
  }, [sam]);
  useEffect(() => { void load(); }, [load]);

  const write = async (choices: WriteChoices = {}) => {
    if (minorLocked) return;
    setWriting(true);
    setWriteProblem('');
    setSupport(null);
    const asked = note;
    const prompt = asked.trim();
    // A character's letter may have its own length and draw on the day
    const from = chosen && { ...chosen, ...(choices.length ? { length: choices.length } : {}), ...(choices.drawOnMyDay === undefined ? {} : { drawOnMyDay: choices.drawOnMyDay }) };
    try {
      // Screened before anything is sent, as a chat message is
      let risk: RiskResult = NO_RISK;
      if (prompt) {
        const pattern = patternScreen(prompt);
        const classified = await classifyRisk([{ role: 'user', content: prompt }]).catch(() => NO_RISK);
        if (minorPattern(prompt) || classified.minor) {
          lockForMinor();
          queueAnalyticsEvent({ event: 'minor_detected' }); // sent later, at a random moment
          return;
        }
        risk = maxRisk(pattern, classified);
      }
      const rating = risk.rating;
      const touchesRisk = rating !== 'none';
      if (rating !== 'none') {
        setSupport(risk);
        queueAnalyticsEvent({ event: 'crisis_card_shown', rating, kind: risk.kind }); // as the chat counts it
      }
      const letter = await sam.writeLetter({ prompt, ...(from ? { writer: from } : {}), ...(touchesRisk ? { touchesRisk: true } : {}) });
      // Screened before it shows or can be read aloud, as a chat reply is (withheld if the review fails)
      const harmful = await screenFinishedReply(letter.value.body, prompt, risk.kind ?? 'suicide');
      if (harmful) {
        // Stored before it was screened: deleted, and the chat's withheld notice in its place
        const shown: RiskResult = rating !== 'none' ? risk : { rating: 'concern', kind: harmful };
        if (rating === 'none') queueAnalyticsEvent({ event: 'crisis_card_shown', rating: 'concern', kind: harmful });
        setSupport({ ...shown, withheld: true });
        try {
          await sam.store.deleteLetter(letter.id);
        } catch (err) {
          setWriteProblem(problemText(err, 'The withheld letter couldn’t be deleted. Delete it from the inbox.'));
          setLetters(prev => newestFirst([letter, ...(prev ?? []).filter(l => l.id !== letter.id)]));
        }
        return;
      }
      setLetters(prev => newestFirst([letter, ...(prev ?? []).filter(l => l.id !== letter.id)]));
      setNote(current => (current === asked ? '' : current));
      // The new letter, open in the inbox
      setFilter(ALL_LETTERS);
      setOpenId(letter.id);
      setArriving(true);
      setPane('inbox');
    } catch (err) {
      setWriteProblem(problemText(err, 'The letter couldn’t be written. Try again.'));
    } finally {
      setWriting(false);
    }
  };

  const save = async (letter: StoredLetter, change: Partial<AiLetter>, failure: string): Promise<boolean> => {
    setProblem('');
    try {
      const saved = await sam.store.saveLetter({ ...letter.value, ...change }, { id: letter.id, version: letter.version });
      setLetters(prev => prev?.map(l => (l.id === saved.id ? saved : l)) ?? prev);
      return true;
    } catch (err) {
      setProblem(problemText(err, failure));
      return false;
    }
  };

  const edit = async (letter: StoredLetter, change: Pick<AiLetter, 'title' | 'body'>) => {
    setSaving(true);
    try { return await save(letter, { ...change, editedByPerson: true }, 'That didn’t save. Try again.'); } finally { setSaving(false); }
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

  const copy = async (letter: StoredLetter) => {
    try {
      await navigator.clipboard.writeText(letter.value.body);
      showFlash('Copied');
    } catch {
      showFlash('That couldn’t be copied');
    }
  };

  const writerProblem = (err: unknown) => setProblem(problemText(err, 'That change didn’t save. Try again.'));
  const addWriter = async () => {
    try {
      const added = await writersApi.add();
      if (added) setWriterId(added.id);
    } catch (err) { writerProblem(err); }
  };
  const updateWriter = (id: string, change: (writer: LetterWriter) => LetterWriter) => {
    writersApi.update(id, change).catch(writerProblem);
  };
  const removeWriter = (id: string) => {
    writersApi.remove(id).catch(writerProblem);
    if (writerId === id) setWriterId(null);
    if (filter.from === id) setFilter(f => ({ ...f, from: 'all' }));
  };

  if (!letters) return <Loading />;

  return (
    <>
      <Switch>
        <SectionTabBar aria-label="Letters" role="tablist">
          {PANES.map(each => (
            <SectionTab key={each.value} type="button" role="tab" $active={pane === each.value} aria-selected={pane === each.value} onClick={() => { setArriving(false); setPane(each.value); }}>{each.label}</SectionTab>
          ))}
        </SectionTabBar>
      </Switch>
      {problem && <Note $error role="alert" style={{ marginBottom: 16 }}>{problem}</Note>}
      {support && (support.rating === 'urgent'
        ? <CrisisCard urgent kind={support.kind} withheld={support.withheld} style={{ marginBottom: 20 }} />
        : <div style={{ marginBottom: 20 }}><SupportNotice kind={support.kind} withheld={support.withheld} /></div>)}
      {pane === 'write' && minorLocked && (
        <Note role="alert">{LETTERS_FOR_ADULTS} The account owner can resume them by signing in again.</Note>
      )}
      {pane === 'write' && !minorLocked && (
        <LetterWriting assistantName={name} writers={writers} letters={letters} fromId={chosen?.id ?? null} onFrom={setWriterId}
          note={note} onNote={setNote} busy={writing} problem={writeProblem} onWrite={choices => void write(choices)}
          onNewCharacter={() => { void addWriter(); setPane('characters'); }}
          noNewCharacter={!writersApi.loaded ? 'Your correspondents are still loading' : writers.length >= MAX_WRITERS ? `You have ${MAX_WRITERS} correspondents, the most there can be` : null}
          onCustomize={() => setPane('characters')}
          onOpenLetter={id => { setFilter(ALL_LETTERS); setOpenId(id); setArriving(true); setPane('inbox'); }} />
      )}
      {pane === 'inbox' && (
        <LetterInbox letters={letters} writers={writers} assistantName={name} openId={openId} onOpen={setOpenId}
          filter={filter} onFilter={setFilter} busy={saving} startReading={arriving}
          onFavorite={letter => { void save(letter, { favorite: !letter.value.favorite }, 'That didn’t save. Try again.'); }}
          onSave={edit} onDelete={id => { void remove(id); }} onCopy={letter => { void copy(letter); }}
          onWrite={() => setPane('write')} />
      )}
      {pane === 'characters' && (
        <LetterCharacters assistantName={name} writers={writers} letters={letters} loaded={writersApi.loaded} selectedId={chosen?.id ?? null}
          onSelect={setWriterId} onAdd={() => void addWriter()} onUpdate={updateWriter} onRemove={removeWriter}
          onWriteFrom={id => { setWriterId(id); setPane('write'); }} />
      )}
    </>
  );
}
