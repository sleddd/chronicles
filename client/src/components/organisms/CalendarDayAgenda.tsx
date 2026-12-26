import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import type { DecryptedPost } from '@shared/crypto/types';
import { useUIStore } from '../../stores/uiStore.js';
import { useTimeStore } from '../../stores/timeStore.js';
import { useRunningTimer } from '../../hooks/useTimeTracking.js';
import { useTickTask } from '../../hooks/useTickTask.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { BlockedTag, blockedBy } from '../atoms/BlockedTag.js';
import type { CalendarBillItem } from '../../types/finance.js';
import type { Topic } from '../../types/topics.js';
import { formatCents } from '../../utils/finance.js';
import type { Holiday } from '../../utils/holidays.js';
import { stripHtml, builtinEntryName } from '../../utils/stripHtml.js';
import { startTimer } from '../../utils/timeTracking.js';
import { formatTime12h, toDateStr } from '../../utils/dateUtils.js';
import { fieldsOf } from '../../utils/entryFields.js';
import { blockedByText } from '../../utils/taskBlockers.js';
import { topicEntries } from '../../utils/topicIndex.js';

/*
 * One day of the Calendar as a chained list (the Day view, and the month's side panel for the day
 * picked): the holiday and the bills due as plain italic lines on top, then the day's own items by time
 * (events, meetings and tasks only on the line) — and on today the
 * first timed item still to do highlighted, as on the dashboard's Today's Plan.
 */

function extractTitle(html: string, fallback?: string): string {
  const headingMatch = html.match(/<h[1-4][^>]*>(.*?)<\/h[1-4]>/i);
  if (headingMatch) {
    // Sanitized text extraction — never parse raw entry HTML into the live DOM
    const text = stripHtml(headingMatch[1]).trim();
    if (text) return text;
  }
  return stripHtml(html).trim().slice(0, 80) || fallback || 'Untitled';
}

/* The day as the dashboard's agenda draws it: outlined cards down a quiet line, a dot an item — its
   time (or kind) small over its name. The holiday first, then bills due, then the day's own items */
const HolidayLine = styled.p`
  margin: 16px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  font-style: italic;
  color: var(--text-muted);
  & + & { margin-top: 6px; }
  button { padding: 0; border: none; background: none; font: inherit; color: inherit; cursor: pointer; text-align: left; }
  button:hover { color: var(--color-accent-link); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

const Timeline = styled.ol`
  position: relative;
  list-style: none;
  max-width: 900px;
  margin: 18px 0 32px;
  padding: 0 0 0 30px;
  font-family: var(--font-sans);
  &::before { content: ''; position: absolute; left: 6px; top: 10px; bottom: 10px; width: 1px; background: var(--border-default); }
  & > li { position: relative; padding: 6px 0; }
  & > li::before {
    content: ''; position: absolute; left: -29px; top: 26px; width: 11px; height: 11px; border-radius: 50%;
    background: var(--color-accent-fill, var(--color-accent)); opacity: 0.75;
  }
  .card {
    display: block; width: 100%; padding: 12px 16px 14px; border: 1px solid var(--border-subtle); border-radius: 14px;
    background: var(--bg-panel); text-align: left; font: inherit; color: inherit;
  }
  button.card { cursor: pointer; }
  .card small { display: block; margin-bottom: 4px; font-size: 13px; color: var(--text-muted); }
  .card > span { display: block; font-size: 16px; font-weight: 500; line-height: 1.4; color: var(--text-primary); overflow-wrap: anywhere; }
  /* The name only: a blocked task's tag keeps its own look */
  .card[data-done] > span { text-decoration: line-through; color: var(--text-muted); }
  .card .blocked { margin-top: 6px; }
  @media (hover: hover) { button.card:hover > span { color: var(--color-accent-link); } }
  button.card:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* Today's first thing still to do (under way, else the next): the highlighted card, as on Today's Plan —
     its time in tracked capitals in the accent, its name, then Start focus (filled) and Mark done */
  & > li[data-active]::before { opacity: 1; box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 28%, transparent); }
  li[data-active] .card { padding: 16px 18px 18px; border-color: color-mix(in srgb, var(--color-accent) 40%, var(--border-subtle)); background: color-mix(in srgb, var(--color-accent) 10%, var(--bg-panel)); }
  li[data-active] .card small { margin-bottom: 8px; font-size: 12px; font-weight: 500; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-accent-soft, var(--color-accent)); }
  li[data-active] .title { display: block; width: 100%; padding: 0; border: none; background: none; text-align: left; font: 500 18px/1.4 var(--font-sans); color: var(--text-primary); cursor: pointer; }
  li[data-active] .title:hover { color: var(--color-accent-link); }
  li[data-active] .acts { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
  li[data-active] .acts button { min-height: 42px; padding: 0 20px; border: 1px solid var(--border-control, var(--border-strong)); border-radius: 999px; background: none; font: 600 15px var(--font-sans); color: var(--text-primary); cursor: pointer; }
  li[data-active] .acts button[data-main] { border-color: var(--color-accent); background: var(--color-accent); color: var(--on-accent, #15181d); }
  html[data-theme='dark'] & li[data-active] .acts button[data-main] { color: #10161a; }
  li[data-active] .acts button:disabled { opacity: 0.5; cursor: default; }
  li[data-active] .acts button:focus-visible, li[data-active] .title:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const addHours = (hhmm: string, hours: number): string => {
  const [h, m] = hhmm.split(':').map(Number);
  const total = Math.min(24 * 60 - 1, (h || 0) * 60 + (m || 0) + Math.round(hours * 60));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/** An item's place in the day and the line over its name: all-day ones first, then by start time, then what has no time */
function whenOf(cf: Record<string, unknown> | undefined, isTask: boolean): { at: string; text: string; end?: string } {
  const text = (value: unknown) => (typeof value === 'string' && /^\d{1,2}:\d{2}/.test(value) ? value.slice(0, 5).padStart(5, '0') : '');
  if (isTask) {
    const start = text(cf?.scheduledTime);
    if (!start) return { at: '99:99', text: cf?.isCompleted ? 'Task · Done' : 'Task · To do' };
    const hours = Number(cf?.scheduledHours) || (Number(cf?.estimatedMinutes) > 0 && Number(cf?.estimatedMinutes) <= 720 ? Number(cf?.estimatedMinutes) / 60 : 1);
    return { at: start, text: `${formatTime12h(start)} – ${formatTime12h(addHours(start, hours))}`, end: addHours(start, hours) };
  }
  const start = text(cf?.startTime);
  if (cf?.allDay === true || !start) return { at: '', text: 'All day' };
  const end = text(cf?.endTime);
  return { at: start, text: end ? `${formatTime12h(start)} – ${formatTime12h(end)}` : formatTime12h(start), end: end || addHours(start, 1) };
}

export function CalendarDayAgenda({ dateStr, label, entries, taskTopicIds, getTopicForEntry, bills, onBillClick, holidays }: {
  dateStr: string;
  /** The list's name for a screen reader ("Thursday, October 15") */
  label: string;
  entries: DecryptedPost[];
  taskTopicIds: Set<number>;
  getTopicForEntry: (entry: DecryptedPost) => Topic | undefined;
  bills: CalendarBillItem[];
  onBillClick?: (bill: CalendarBillItem) => void;
  holidays: Holiday[];
}) {
  const navigate = useNavigate();
  const setSelectedEntryId = useUIStore(s => s.setSelectedEntryId);
  // Today: the first timed item still to do (under way, else the next) is the highlighted card
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(id); }, []);
  const nowClock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const isToday = dateStr === toDateStr(now);
  const timer = useRunningTimer();
  const timeLoaded = useTimeStore(s => s.loaded);
  const applyTime = useTimeStore(s => s.apply);
  const tickTask = useTickTask();
  const open = (id: number) => { setSelectedEntryId(id); navigate('/journal', { state: { from: '/calendar' } }); };
  // Every task, to tell which of a task's blockers are still open
  const allEntries = useEntriesStore(s => s.decryptedEntries);
  const blockerTasks = useMemo(() => new Map([...taskTopicIds].flatMap(topicId => topicEntries(allEntries, topicId))
    .map(task => [task.id, { title: extractTitle(task.content, builtinEntryName(fieldsOf(task))), isCompleted: !!fieldsOf(task).isCompleted }])), [allEntries, taskTopicIds]);
  const items = entries.map(entry => {
    const meta = entry.metadata as Record<string, unknown>;
    const cf = meta?._customFields as Record<string, unknown> | undefined;
    const isTask = taskTopicIds.has(meta?._taxonomyId as number);
    // A task waiting on another isn't something to do now: struck through and tagged, as on Today's Plan
    const blocked = isTask && !cf?.isCompleted ? blockedBy(blockedByText(cf, blockerTasks)) : undefined;
    return { entry, cf, isTask, blocked, when: whenOf(cf, isTask) };
  }).sort((a, c) => a.when.at.localeCompare(c.when.at));
  const active = isToday ? items.find(it => it.when.end && it.when.end > nowClock && !it.blocked && !(it.isTask && it.cf?.isCompleted)) : undefined;

  return (
    <>
    {/* The day's holiday: a plain italic line over the list, never an item on it */}
    {holidays.map(h => <HolidayLine key={h.name}>{h.name} · {h.federal ? 'Federal holiday' : 'Holiday'}</HolidayLine>)}
    {/* Bills due, the same way: a plain italic line each, which still opens Budget & bills */}
    {bills.map(b => (
      <HolidayLine key={b.key}>
        <button type="button" onClick={() => onBillClick?.(b)}>{b.name} · {formatCents(b.amountCents)} due</button>
      </HolidayLine>
    ))}
    {items.length > 0 && (
    <Timeline aria-label={label}>
            {/* Then the day itself: all-day events, then everything by its time */}
            {items.map(({ entry, cf, isTask, blocked, when }) => {
              const topic = getTopicForEntry(entry);
              const name = extractTitle(entry.content, builtinEntryName(cf as Record<string, unknown>));
              const done = isTask && !!cf?.isCompleted;
              if (entry.id === active?.entry.id) return (
                <li key={entry.id} data-active="">
                  <div className="card" role="group" aria-label={`Up now: ${name}`}>
                    <small>{when.at <= nowClock ? 'Now · ' : ''}{when.text}</small>
                    <button type="button" className="title" onClick={() => open(entry.id)}>{name}</button>
                    <div className="acts">
                      {isTask ? (<>
                        {timer.running?.entryId === entry.id
                          ? <button type="button" data-main="" onClick={timer.stop}>Stop focus</button>
                          : <button type="button" data-main="" disabled={!timeLoaded} onClick={() => applyTime(list => startTimer(list, entry.id, new Date(), crypto.randomUUID()))}>Start focus</button>}
                        <button type="button" onClick={() => void tickTask(entry, true)}>Mark done</button>
                      </>) : <button type="button" onClick={() => open(entry.id)}>Open</button>}
                    </div>
                  </div>
                </li>
              );
              return (
                <li key={entry.id}>
                  <button type="button" className="card" data-done={done || blocked ? '' : undefined} onClick={() => open(entry.id)}>
                    <small>{when.text}{!isTask && topic ? ` · ${topic.name}` : isTask && when.at !== '99:99' ? (done ? ' · Done' : ' · Task') : ''}</small>
                    <span>{name}</span>
                    {blocked && <div className="blocked"><BlockedTag by={blocked} /></div>}
                  </button>
                </li>
              );
            })}
    </Timeline>
    )}
    </>
  );
}
