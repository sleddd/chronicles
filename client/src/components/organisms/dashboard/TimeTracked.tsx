import { useMemo, useState } from 'react';
import styled from 'styled-components';
import type { DecryptedPost } from '@shared/crypto/types';
import { Icon } from '../../atoms/core/Icon.jsx';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { useStartTimerFor } from '../../../hooks/useStartTimerFor.js';
import { useNow } from '../../../hooks/useTimeTracking.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { useTimeStore } from '../../../stores/timeStore.js';
import { cardLabel } from '../../../styles/cardLabel.js';
import { deleteEntryWithImages } from '../../../utils/entryActions.js';
import { fieldsOf } from '../../../utils/entryFields.js';
import { entryTitleText } from '../../../utils/entryTitle.js';
import { builtinEntryName } from '../../../utils/stripHtml.js';
import {
  formatClock, formatSpent, isTimeTrackingTopic, runningSession, sessionMs, startTimer, stopTimer,
  timeByEntry, timePeriodStart, type TimePeriod,
} from '../../../utils/timeTracking.js';
import { CardAdd } from './CardAdd.js';
import { HeadTitle, Muted, Row } from './cardParts.js';

const TimeHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
  h2 { margin: 0; ${cardLabel} }
`;

const MoreLink = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 16px;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 500;
  color: var(--color-accent-link);
  cursor: pointer;
  &:hover { text-decoration: underline; }
`;

/* Time tracked: what had time this period (and every Time Tracking activity), most first,
   each with its own start / stop; a box under them starts a timer for a new or existing activity */
const TimeTotal = styled.div`
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-top: 6px;
  /* Room under the total, then a divider */
  padding-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  /* The period after the total: its word and a small chevron, the real select invisible over them */
  label { position: relative; display: inline-flex; align-items: center; gap: 7px; font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); cursor: pointer; }
  label:hover, label:focus-within { color: var(--text-primary); }
  label i { width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); }
  label select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
  b { font-family: var(--font-display); font-size: 23px; font-weight: 300; line-height: 1.05; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  span { font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); }
`;

const TimeRow = styled(Row)`
  /* Tighter rows */
  padding-top: 6px;
  padding-bottom: 6px;
  & > .title { flex: 1; min-width: 0; padding: 0; border: none; background: none; text-align: left; font: inherit; color: inherit;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
  & > .title:hover { text-decoration: underline; }
  & > .spent { flex: none; font-size: 14px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
  & > .spent.on { color: var(--color-accent-soft); font-weight: 600; }
  &:hover .x, & .x:focus-visible { opacity: 1; }
`;

const TimerBtn = styled.button<{ $on: boolean }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid ${({ $on }) => ($on ? 'var(--color-accent-line)' : 'var(--border-card)')};
  border-radius: 50%;
  background: transparent;
  color: ${({ $on }) => ($on ? 'var(--color-accent-soft)' : 'var(--text-muted)')};
  cursor: pointer;
  &:hover { color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* A row's quiet × (shown on hover, always on touch); a second click confirms */
const TimeRemove = styled.button<{ $confirm?: boolean }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: ${({ $confirm }) => ($confirm ? '0 10px' : '0')};
  border: none;
  border-radius: 6px;
  background: none;
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 600;
  color: ${({ $confirm }) => ($confirm ? 'var(--color-danger)' : 'var(--text-muted)')};
  cursor: pointer;
  &:hover { color: ${({ $confirm }) => ($confirm ? 'var(--color-danger)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  &.x { opacity: 0; transition: opacity 120ms; }
  @media (hover: none) { &.x { opacity: 1; } }
`;

const TIME_ROWS = 8;

export function TimeTracked() {
  const openInJournal = useOpenInJournal();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const sessions = useTimeStore(s => s.sessions);
  const loaded = useTimeStore(s => s.loaded);
  const apply = useTimeStore(s => s.apply);
  // Today's time to start; the word after the total is a picker (today / the last 7 days / this month)
  const [period, setPeriod] = useState<TimePeriod>('today');
  const [showAll, setShowAll] = useState(false);
  const startFor = useStartTimerFor();
  const running = runningSession(sessions);
  const now = useNow(!!running);

  const trackingTopics = useMemo(() => new Set(allTopics.filter(t => isTimeTrackingTopic(t.name)).map(t => t.id)), [allTopics]);
  // The entries that can have a row: any with tracked time, and every Time Tracking activity.
  // Worked out when the journal or the sessions change — never each second while a timer runs
  const candidates = useMemo(() => {
    const timed = new Set(sessions.map(x => x.entryId));
    return entries
      .filter(e => timed.has(e.id) || trackingTopics.has((e.metadata as Record<string, unknown>)?._taxonomyId as number))
      .map(e => ({ entry: e, name: entryTitleText(e.content) || builtinEntryName(fieldsOf(e)) || 'Untitled' }));
  }, [entries, sessions, trackingTopics]);
  const byEntry = timeByEntry(sessions, timePeriodStart(period, now), now);
  const rows = candidates
    .filter(({ entry: e }) => byEntry.has(e.id) || running?.entryId === e.id || trackingTopics.has((e.metadata as Record<string, unknown>)?._taxonomyId as number))
    .map(({ entry, name }) => ({ entry, ms: byEntry.get(entry.id) ?? 0, name }))
    .sort((a, b) => Number(running?.entryId === b.entry.id) - Number(running?.entryId === a.entry.id) || b.ms - a.ms || a.name.localeCompare(b.name));
  const total = [...byEntry.values()].reduce((t, v) => t + v, 0);
  const shown = showAll ? rows : rows.slice(0, TIME_ROWS);

  const [confirming, setConfirming] = useState<number | null>(null);
  const isActivity = (e: DecryptedPost) => trackingTopics.has((e.metadata as Record<string, unknown>)?._taxonomyId as number);
  // A Time Tracking activity is deleted (its time goes with it); anything else just loses its tracked time
  const removeRow = (e: DecryptedPost) => {
    setConfirming(null);
    if (isActivity(e)) void deleteEntryWithImages(e.id).catch(() => { /* the flash note says so */ });
    else apply(list => list.filter(x => x.entryId !== e.id));
  };
  const toggle = (id: number) => apply(list => (running?.entryId === id ? stopTimer(list, new Date()) : startTimer(list, id, new Date(), crypto.randomUUID())));

  const periodWord = period === 'today' ? 'today' : period === 'week' ? 'in the last 7 days' : 'this month';
  return (
    <section aria-label="Time tracked">
      {/* The title alone over its hairline, then today's total */}
      <TimeHead>
        <HeadTitle><MaterialIcon $size={24} aria-hidden="true">timer</MaterialIcon><h2>Time tracked</h2></HeadTitle>
      </TimeHead>
      <TimeTotal>
        <b>{formatSpent(total)}</b>
        {/* "today ⌄": the period, changed right here */}
        <label>
          {periodWord}<i aria-hidden="true" />
          <select aria-label="Time tracked for" value={period} onChange={e => setPeriod(e.target.value as TimePeriod)}>
            <option value="today">Today</option>
            <option value="week">Week (last 7 days)</option>
            <option value="month">Month</option>
          </select>
        </label>
      </TimeTotal>
      {rows.length === 0
        ? <Muted>Nothing timed {periodWord}. Start a timer on a task, goal or exercise, or type an activity below.</Muted>
        : <div style={{ marginTop: 2 }}>
          {shown.map(({ entry, ms: spent, name }) => {
            const on = running?.entryId === entry.id;
            return (
              <TimeRow key={entry.id}>
                <button type="button" className="title" onClick={() => openInJournal(entry.id)}>{name}</button>
                <span className={on ? 'spent on' : 'spent'}>{on ? formatClock(sessionMs(running!, now)) : spent ? formatSpent(spent) : '—'}</span>
                <TimerBtn type="button" $on={on} disabled={!loaded} aria-label={on ? `Stop the timer on ${name}` : `Start a timer on ${name}`} title={on ? 'Stop' : 'Start timer'}
                  onClick={() => toggle(entry.id)}>
                  <MaterialIcon $size={18} aria-hidden="true">{on ? 'stop' : 'play_arrow'}</MaterialIcon>
                </TimerBtn>
                {confirming === entry.id ? (
                  <TimeRemove type="button" $confirm autoFocus onBlur={() => setConfirming(null)} onClick={() => removeRow(entry)}
                    aria-label={isActivity(entry) ? `Confirm deleting ${name}` : `Confirm clearing the time on ${name}`}>
                    {isActivity(entry) ? 'Delete?' : 'Clear time?'}
                  </TimeRemove>
                ) : (
                  <TimeRemove type="button" className="x" disabled={!loaded} onClick={() => setConfirming(entry.id)}
                    aria-label={isActivity(entry) ? `Delete ${name}` : `Clear the time on ${name}`}
                    title={isActivity(entry) ? 'Delete activity' : 'Clear its time'}>
                    <Icon name="x" size={14} strokeWidth={2} />
                  </TimeRemove>
                )}
              </TimeRow>
            );
          })}
          {rows.length > TIME_ROWS && (
            <MoreLink type="button" onClick={() => setShowAll(v => !v)}>{showAll ? 'Show fewer' : `Show all ${rows.length}`}</MoreLink>
          )}
        </div>}
      {/* A divider above Start a timer for… */}
      <div style={{ marginTop: 8, paddingTop: 0, borderTop: '1px solid var(--border-subtle)' }}>
        <CardAdd label="Start a timer for…" failed="That timer didn’t start. Try again." run={startFor} gap={6} />
      </div>
    </section>
  );
}
