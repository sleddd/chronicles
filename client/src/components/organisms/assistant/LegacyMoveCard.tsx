import { useEffect, useMemo, useState } from 'react';
import { PillButton } from '../../atoms/PillButton.js';
import { Modal } from '../../atoms/Modal.js';
import { Actions, Card, CardLabel, Note, problemText } from './parts.js';
import { useSam } from '../../../hooks/useSam.js';
import { useAiPrivacy } from '../../../hooks/useAiPrivacy.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { isHiddenFromAi } from '../../../services/aiPrivacy.js';
import {
  legacyMoveCandidates, planHasWork, planLegacyMove, removeOld, runMove, type LegacyMovePlan, type MoveOutcome, type RemoveOutcome,
} from '../../../services/legacyAiMove.js';
import { textFromHtml } from '../../../utils/smithRecords.js';

/*
 * "Move Smith's AI Memory here" — the one-time move of what the assistant kept before its AI store (Smith's
 * AI Memory and older topics, its letters, conversation summaries and saved chats) into the store, on the
 * assistant's Settings tab (services/legacyAiMove.ts). Shown only while there may be something to move or remove:
 * a quick look at where entries are (legacyMoveCandidates) decides that; the whole move is worked out
 * (planLegacyMove, which reads every candidate's text) only once the card is opened with Show what moves.
 * Two steps, never combined: Move (nothing in Chronicles changes), then — separately, after asking — Remove the
 * old topics (only the entries now in the store, and the topics left empty). Moving needs Extended (the store).
 */

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const list = (parts: string[]): string =>
  parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** "42 memories, 5 letters, 12 conversation summaries and 30 saved chats" */
export function movingWords(counts: LegacyMovePlan['counts']): string {
  return list([
    counts.memories ? plural(counts.memories, 'memory', 'memories') : '',
    counts.letters ? plural(counts.letters, 'letter', 'letters') : '',
    counts.summaries ? plural(counts.summaries, 'conversation summary', 'conversation summaries') : '',
    counts.savedChats ? plural(counts.savedChats, 'saved chat', 'saved chats') : '',
  ].filter(Boolean));
}

/** "3 reminders and 8 change records stay in Chronicles." */
export function stayingWords(staying: LegacyMovePlan['staying']): string {
  const parts = [
    staying.reminders ? plural(staying.reminders, 'reminder', 'reminders') : '',
    staying.changes ? plural(staying.changes, 'change record', 'change records') : '',
    staying.keptFromAi ? `${staying.keptFromAi} kept from AI (Don’t share with AI)` : '',
    staying.cantMove.length ? `${staying.cantMove.length} that can’t be moved` : '',
  ].filter(Boolean);
  if (parts.length === 0) return '';
  const total = staying.reminders + staying.changes + staying.keptFromAi + staying.cantMove.length;
  return `${list(parts)} ${total === 1 ? 'stays' : 'stay'} in Chronicles.`;
}

/** "Moved 40 memories, 5 letters and 42 conversations. 2 were already there." */
export function resultWords(result: MoveOutcome['result']): string {
  const added = list([
    result.memories.added ? plural(result.memories.added, 'memory', 'memories') : '',
    result.letters.added ? plural(result.letters.added, 'letter', 'letters') : '',
    result.conversations.added ? plural(result.conversations.added, 'conversation', 'conversations') : '',
  ].filter(Boolean));
  const already = result.memories.alreadyThere + result.letters.alreadyThere + result.conversations.alreadyThere;
  return [added ? `Moved ${added}.` : 'Nothing new to move.', already ? `${already} ${already === 1 ? 'was' : 'were'} already there.` : '']
    .filter(Boolean).join(' ');
}

const dayOf = (value: Date | string | undefined) => {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

/** An entry as the person would know it: its day and first words. */
function useEntryLabel() {
  const entries = useEntriesStore(s => s.decryptedEntries);
  return (entryId: number) => {
    const entry = entries.find(candidate => candidate.id === entryId);
    if (!entry) return `Entry ${entryId}`;
    const words = textFromHtml(entry.content).replace(/\s+/g, ' ');
    const start = words.length > 60 ? `${words.slice(0, 60)}…` : words;
    return [dayOf(entry.createdAt), start ? `“${start}”` : ''].filter(Boolean).join(' ');
  };
}

export function LegacyMoveCard({ extended }: { extended: boolean }) {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const entries = useEntriesStore(s => s.decryptedEntries);
  const topics = useEntriesStore(s => s.allTopics);
  const ready = useEntriesStore(s => s.isInitialized);
  const privacy = useAiPrivacy();
  const labelOf = useEntryLabel();

  const [expanded, setExpanded] = useState(false);
  const candidates = useMemo(() => legacyMoveCandidates({
    entries, topics, assistantName: name, hiddenFromAi: metadata => isHiddenFromAi(metadata, privacy),
  }), [entries, topics, name, privacy]);
  // The whole move is worked out only while the card is open (it reads every candidate's text)
  const plan = useMemo(() => (expanded ? planLegacyMove({
    entries, topics, assistantName: name, hiddenFromAi: metadata => isHiddenFromAi(metadata, privacy),
  }) : null), [expanded, entries, topics, name, privacy]);

  const [storeEnabled, setStoreEnabled] = useState<boolean | null>(null);
  const [step, setStep] = useState<'idle' | 'moving' | 'removing'>('idle');
  const [moved, setMoved] = useState<MoveOutcome | null>(null);
  const [removed, setRemoved] = useState<RemoveOutcome | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState('');

  const hasWork = plan ? planHasWork(plan) : false;
  useEffect(() => {
    if (!extended || !hasWork) return;
    let live = true;
    sam.store.status().then(status => { if (live) setStoreEnabled(status.enabled); }).catch(() => { if (live) setStoreEnabled(null); });
    return () => { live = false; };
  }, [sam, extended, hasWork]);

  const toRemove = moved?.movedEntryIds.length ?? 0;
  if (!ready || (candidates === 0 && !moved && !removed)) return null;

  if (!plan) {
    return (
      <Card aria-label={`Move Smith’s AI Memory here`}>
        <CardLabel><span>Move Smith’s AI Memory here</span></CardLabel>
        <Note>{plural(candidates, 'entry', 'entries')} from Smith’s AI Memory or saved chats may move into {name}’s memory.</Note>
        <Actions>
          <PillButton type="button" $variant="neutral" onClick={() => setExpanded(true)}>Show what moves</PillButton>
        </Actions>
      </Card>
    );
  }

  const move = async () => {
    if (!plan) return;
    setStep('moving');
    setProblem('');
    setRemoved(null);
    try {
      setMoved(await runMove(plan, sam));
    } catch (err) {
      setProblem(problemText(err, 'The move didn’t finish. Try again.'));
    } finally {
      setStep('idle');
    }
  };

  const remove = async () => {
    if (!moved) return;
    setAsking(false);
    setStep('removing');
    setProblem('');
    try {
      setRemoved(await removeOld(moved));
      setMoved(null);
    } catch (err) {
      setProblem(problemText(err, 'The old entries weren’t all removed. Try again.'));
    } finally {
      setStep('idle');
    }
  };

  const records = plan.batch.memories.length + plan.batch.letters.length + plan.batch.conversations.length;
  const canMove = extended && storeEnabled !== false;
  const result = moved?.result;

  return (
    <Card aria-label={`Move Smith’s AI Memory here`}>
      <CardLabel><span>Move Smith’s AI Memory here</span></CardLabel>

      {hasWork && (
        <Note>
          Found in Chronicles: {movingWords(plan.counts)}.{' '}
          {stayingWords(plan.staying)}
        </Note>
      )}
      {hasWork && !extended && <Note style={{ marginTop: 10 }}>Turn Extended {name} on first: they move into its memory, which only Extended has.</Note>}
      {hasWork && extended && storeEnabled === false && (
        <Note style={{ marginTop: 10 }}>{name}’s memory isn’t set up for this account yet. Turn Extended off and on again first.</Note>
      )}

      {result && (
        <div role="status" style={{ marginTop: 14 }}>
          <Note>{resultWords(result)}</Note>
          {moved.failures.length > 0 && (
            <>
              <Note $error style={{ marginTop: 10 }}>{plural(moved.failures.length, 'entry wasn’t', 'entries weren’t')} moved, and {moved.failures.length === 1 ? 'stays' : 'stay'} in Chronicles:</Note>
              <ul aria-label="Not moved" style={{ margin: '6px 0 0', paddingLeft: 20 }}>
                {moved.failures.map(failure => (
                  <li key={failure.entryId}><Note as="span">{labelOf(failure.entryId)}: {failure.problem}</Note></li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {plan.staying.cantMove.length > 0 && !result && (
        <ul aria-label="Can’t be moved" style={{ margin: '10px 0 0', paddingLeft: 20 }}>
          {plan.staying.cantMove.map(item => (
            <li key={item.entryId}><Note as="span">{labelOf(item.entryId)}: {item.detail}</Note></li>
          ))}
        </ul>
      )}

      {removed && (
        <Note role="status" style={{ marginTop: 14 }}>
          Removed {plural(removed.deletedEntries, 'entry', 'entries')} from Chronicles
          {removed.deletedTopics.length ? ` and the ${list(removed.deletedTopics)} ${removed.deletedTopics.length === 1 ? 'topic' : 'topics'}` : ''}.
          {removed.entriesLeft > 0 && ` ${plural(removed.entriesLeft, 'entry wasn’t', 'entries weren’t')} removed; try again.`}
          {removed.keptTopics.length > 0 && ` Kept ${list(removed.keptTopics)}: something is still in ${removed.keptTopics.length === 1 ? 'it' : 'them'}.`}
        </Note>
      )}

      {step === 'moving' && <Note role="status" style={{ marginTop: 14 }}>Moving {plural(records, 'record', 'records')}…</Note>}
      {step === 'removing' && <Note role="status" style={{ marginTop: 14 }}>Removing the old entries…</Note>}
      {problem && <Note $error role="alert" style={{ marginTop: 14 }}>{problem}</Note>}

      <Actions>
        {hasWork && canMove && (
          <PillButton type="button" disabled={step !== 'idle'} onClick={() => void move()}>{moved ? 'Move again' : 'Move'}</PillButton>
        )}
        {toRemove > 0 && (
          <PillButton type="button" $variant="neutral" disabled={step !== 'idle'} onClick={() => setAsking(true)}>Remove the old topics</PillButton>
        )}
      </Actions>

      <Modal open={asking} onClose={() => setAsking(false)} title="Remove the old topics?" size="sm"
        footer={<>
          <PillButton type="button" $variant="neutral" onClick={() => setAsking(false)}>Cancel</PillButton>
          <PillButton type="button" onClick={() => void remove()}>Remove</PillButton>
        </>}>
        <p style={{ margin: 0 }}>
          Deletes the {plural(toRemove, 'moved entry', 'moved entries')} from Chronicles and the topics that are left empty.
          Reminders and change records stay.
        </p>
      </Modal>
    </Card>
  );
}
