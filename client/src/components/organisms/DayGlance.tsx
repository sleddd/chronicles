import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { TickMark } from '../atoms/TickMark.js';
import { PillButton } from '../atoms/PillButton.js';
import { cardLabel } from '../../styles/cardLabel.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { usePlanData } from '../../hooks/usePlanData.js';
import { useEncryptedSetting } from '../../hooks/useEncryptedSetting.js';
import { usePopover } from '../../hooks/usePopover.js';
import { useTickTask } from '../../hooks/useTickTask.js';
import { useCreateEntry } from '../../hooks/useCreateEntry.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { useFinance } from '../../hooks/useFinance.js';
import { useTodayDoses } from '../../hooks/useTodayDoses.js';
import { useAsNeededDoses } from '../../hooks/useAsNeededDoses.js';
import { AsNeededList } from './AsNeededMeds.js';
import { useRoutineChecklist } from '../../hooks/useRoutineChecklist.js';
import { showFlash } from '../../services/flashNotice.js';
import { useTimeStore } from '../../stores/timeStore.js';
import { useRunningTimer } from '../../hooks/useTimeTracking.js';
import { startTimer } from '../../utils/timeTracking.js';
import { toDateStr, formatTime12h } from '../../utils/dateUtils.js';
import { isEventTopic, calendarDayFor } from '../../utils/calendarItems.js';
import { repeatRuleOf, occurrencesBetween } from '../../utils/recurrence.js';
import { holidaysBetween } from '../../utils/holidays.js';
import { entryTitleText } from '../../utils/entryTitle.js';
import { topicEntries } from '../../utils/topicIndex.js';
import { builtinEntryName } from '../../utils/stripHtml.js';
import { billOccurrences, formatCents } from '../../utils/finance.js';
import type { ScheduledDose } from '../../types/health.js';
import { taskFieldsForStatus } from '../../types/goals.js';
import { PlannerBoard, type PlannerCard } from './PlannerBoard.js';
import { usePlannerBoard } from '../../hooks/usePlannerBoard.js';
import { weekOf } from '../../utils/planner.js';
import { blockedByText } from '../../utils/taskBlockers.js';
import { blockedBy } from '../atoms/BlockedTag.js';
import { addDays, layoutDay, parsePlannerOrder, plannerFacts, tasksByDay, hoursLabel, hhmm, type PlannerOrder } from '../../utils/planner.js';

/* Day at a glance (the home dashboard, under the add row): one panel for a day —
   its schedule (events, meetings and the Planner's tasks on one timeline, med
   doses and bills as small icons beside it that open a list), the priorities,
   the tasks due that day and what's coming up. A week strip picks the day. The
   Priorities and Coming up widgets are passed in, so they are the same ones
   the cards show. */

const NO_ORDER: PlannerOrder = {};
/** Tasks are laid out from 8 AM (or the day's first event, when earlier), as in the Planner */
const TASK_START = 8 * 60;
/* The schedule shows one day (with doses, the small hours and the evening), or four days / the
   week as the Planner's board — remembered per browser */
type ScheduleMode = 'today' | 'week' | 'up' | 'none';
/* Today (the default): the day as a short list down a line — doses, events and tasks at their times,
   the free time between them */
const SCHEDULE_MODES: { value: ScheduleMode; label: string }[] = [
  { value: 'today', label: 'Today' }, { value: 'week', label: 'Week' },
  // Coming up: what the calendar has over the two weeks after the chosen day, as a list
  { value: 'up', label: 'Coming up' },
  // Tasks: the unfinished tasks not planned for any day
  { value: 'none', label: 'Tasks' },
];
/* The board shows just the days here (no Unscheduled list: the right column lists the tasks with no day) */
const NO_CARDS: PlannerCard[] = [];
/** Coming up: the two weeks after the chosen day */
const UP_DAYS = 14;
const WEEK_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "December 6, 2026" */
function longDate(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
const dow = (day: string) => new Date(`${day}T12:00:00`).getDay();

/** "14:30" → minutes from midnight; anything else → undefined */
function minutesOf(hhmm: unknown): number | undefined {
  const m = typeof hhmm === 'string' ? /^(\d{1,2}):(\d{2})/.exec(hhmm) : null;
  if (!m) return undefined;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return mins >= 0 && mins < 24 * 60 ? mins : undefined;
}
const clock = (mins: number) => formatTime12h(`${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`);
/** "1 PM" (no minutes when on the hour) */
const shortClock = (mins: number) => clock(mins).replace(':00', '');

type Kind = 'meeting' | 'event' | 'task';

interface Block { key: string; id: number; kind: Kind; title: string; start: number; end: number; note?: string; done?: boolean; /** What it's waiting on (Blocked by) */ blocked?: string }

/* ── Styles: the dashboard's own card, labels and pills ── */

const Panel = styled.section`
  min-width: 0;
  padding: 24px 32px 48px;
  border-radius: 16px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-card);
  @media (max-width: 760px) { padding: 20px 18px 34px; }
  /* Light: the card colour on the cool page (it had no fill on the cream one) */
  /* The day's list, in the widget and in the dashboard's tab view alike (the user's mockup): outlined
     cards down a quiet line, past ones' dots grey, the block under way tinted and headed "Now" */
  --agenda-card: var(--bg-tile);
  & ol[data-day] { padding-left: 30px; }
  & ol[data-day]::before { left: 6px; width: 1px; background: var(--border-default); }
  & ol[data-day] > li { padding: 6px 0; }
  & ol[data-day] > li[data-dot]::before { left: -29px; top: 12px; width: 11px; height: 11px; background: var(--color-accent-fill, var(--color-accent)); opacity: 0.75; }
  & ol[data-day] > li[data-card]::before { top: 24px; }
  & ol[data-day] > li[data-gone]::before { background: var(--text-muted); opacity: 0.6; }
  & ol[data-day] > li[data-now]::before { opacity: 1; box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 28%, transparent); }
  & ol[data-day] .dose { left: -33px; }
  & ol[data-day] .card { width: 100%; margin-left: 0; padding: 12px 16px 14px; border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--agenda-card); }
  & ol[data-day] .card small { font-size: 13px; margin-bottom: 4px; }
  & ol[data-day] .card span { font-weight: 500; line-height: 1.4; }
  & ol[data-day] li[data-now] .card { border-color: color-mix(in srgb, var(--color-accent) 40%, var(--border-subtle)); background: color-mix(in srgb, var(--color-accent) 10%, var(--agenda-card)); }
  & ol[data-day] li[data-now] .card small { color: var(--color-accent-soft, var(--color-accent)); }
  & ol[data-day] li:has(.tick) .card { padding-right: 54px; }
  /* The first thing still to do today (under way, else the next one): the highlighted card — its
     time in tracked capitals in the accent, its title, then Start focus (filled) and Mark done */
  & ol[data-day] > li[data-active]::before { opacity: 1; box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 28%, transparent); }
  & ol[data-day] li[data-active] .card { display: block; padding: 16px 18px 18px; border-color: color-mix(in srgb, var(--color-accent) 40%, var(--border-subtle)); background: color-mix(in srgb, var(--color-accent) 10%, var(--agenda-card)); cursor: default; }
  & ol[data-day] li[data-active] .card small { margin-bottom: 8px; font-size: 12px; font-weight: 500; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-accent-soft, var(--color-accent)); }
  & ol[data-day] li[data-active] .title { display: block; width: 100%; padding: 0; border: none; background: none; text-align: left; font-family: var(--font-sans); font-size: 18px; font-weight: 500; line-height: 1.4; color: var(--text-primary); cursor: pointer; }
  & ol[data-day] li[data-active] .title:hover { color: var(--color-accent-link); }
  & ol[data-day] li[data-active] .acts { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
  & ol[data-day] li[data-active] .acts button { min-height: 42px; padding: 0 20px; border: 1px solid var(--border-control, var(--border-strong)); border-radius: 999px; background: none; font-family: var(--font-sans); font-size: 15px; font-weight: 600; color: var(--text-primary); cursor: pointer; }
  & ol[data-day] li[data-active] .acts button[data-main] { border-color: var(--color-accent); background: var(--color-accent); color: var(--on-accent, #15181d); }
  html[data-theme='dark'] & ol[data-day] li[data-active] .acts button[data-main] { color: #10161a; }
  & ol[data-day] li[data-active] .acts button:disabled { opacity: 0.5; cursor: default; }
  & ol[data-day] li[data-active] .acts button:focus-visible, & ol[data-day] li[data-active] .title:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & ol[data-day] > li.foot { padding-top: 12px; text-align: center; }
  & ol[data-day] > li.foot button { font-size: 14px; font-weight: 500; }
`;

/* The two buttons under the day: add a task to it, or see the tasks with no day */
const PageActions = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 6px 0 0 -30px;
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 46px;
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    background: var(--bg-panel);
    font-family: var(--font-sans);
    font-size: 15px;
    font-weight: 500;
    color: var(--text-primary);
    cursor: pointer;
  }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The title, then the Meds / Move row under it (lined up with the title, a divider above and below) */
const Head = styled.div`
  display: block;
`;

const TitleRow = styled.div`
  display: flex;
  flex-wrap: wrap; /* narrow: Meds, Move and the button drop under the title */
  align-items: center;
  /* Room between the title and the Meds row when it wraps under it */
  gap: 14px 18px;
  /* A grey calendar, then the name in 26px Work Sans Light */
  .title { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .title > span { flex: none; font-size: 24px; color: var(--text-muted); }
  h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 26px;
    font-weight: 300;
    line-height: 34px;
    color: var(--text-primary);
  }
  /* Phones / tablets: the title on its own line with a hairline under it, Meds / Move below */
  ${NAV_COMPACT} {
    row-gap: 4px;
    .title { flex-basis: 100%; padding-bottom: 18px; border-bottom: 1px solid var(--border-subtle); }
  }
  /* Phones: nothing sits between the title and the date, so no rule between them */
  @media (max-width: 640px) { .title { padding-bottom: 0; border-bottom: none; } }
  /* Only its own spans: a broad span rule here turned the pills' icons into their names */
  > span { font-family: var(--font-sans); font-size: 16px; color: var(--text-muted); }
`;

const HeadActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px 24px;
  margin-left: auto;
  align-self: center;
  /* Phones and tablets: under the title, from the left, lined up with its text */
  @media (max-width: 640px) { margin-left: 0; width: 100%; justify-content: flex-start; margin-top: 12px; }
  ${NAV_COMPACT} { margin-left: 0; width: 100%; justify-content: flex-start; margin-top: 12px; }
  /* …with the expand button still at the right */
  & > button[aria-label='Open this day in the Planner'] { margin-left: auto; }

  /* The pills' figures: the count quiet, what's due in amber */
  em { font-style: normal; color: var(--text-muted); margin-left: 6px; }
  strong { margin-left: 8px; font-weight: 600; color: var(--chart-amber); }
  /* Phones: the whole row is left out (meds, minutes and the Planner button): the Meds and Exercise tabs
     have the first two, the menu the Planner */
  @media (max-width: 640px) { display: none; }
`;

/* Meds / Move: a small icon and plain words (sentence case); the meds icon amber while a dose is due */
const HeadStat = styled.button<{ $due?: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 17px;
  color: var(--text-primary);
  cursor: pointer;
  & > span:first-child { color: ${({ $due }) => ($due ? 'var(--chart-amber)' : 'var(--color-accent)')}; }
  /* "· 5 PM due": quiet grey */
  strong { font-weight: 400; color: var(--text-muted); }
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

/* Opens the day in the Planner: just the icon */
const ExpandBtn = styled.button`
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

/* The schedule: all of Your Agenda's card (the cards beside it are outside it, in Split) */
const Body = styled.div`
  /* Room under the tabs' hairline before the list */
  margin-top: 24px;
  /* Room under each heading's line (Schedule, Priorities, Tasks due, Coming up…) before its content */
`;


/* The Today list: one line down the left with a dot for each item — a dose or free time as a line of
   text ("8:00 AM · Medication"), an event or task as a tinted card (its times over its title) */
const DayList = styled.ol`
  position: relative;
  list-style: none;
  margin: 6px 0 0;
  padding: 4px 0 0 44px;
  font-family: var(--font-sans);
  &::before {
    content: '';
    position: absolute;
    left: 6px;
    top: 0;
    bottom: 34px;
    width: 2px;
    border-radius: 1px;
    background: color-mix(in srgb, var(--color-accent-fill, var(--color-accent)) 45%, transparent);
  }
  & > li { position: relative; padding: 14px 0; }
  /* The dot, on the line, level with the item's first line (a card's: its times) */
  & > li[data-dot]::before {
    content: '';
    position: absolute;
    left: -44px;
    top: 19px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--color-accent-fill, var(--color-accent));
  }
  & > li[data-card]::before { top: 33px; }
  .line { display: block; width: 100%; padding: 0; border: none; background: none; text-align: left; font: inherit; font-size: 16px; line-height: 24px; color: var(--text-primary); }
  button.line { cursor: pointer; }
  button.line:hover { color: var(--color-accent-link); }
  li[data-past] .line { color: var(--text-muted); }
  /* A dose is not an event: just a small pill icon on the line at its place in the day — no text.
     Grey; amber while it's due; the accent once taken. It opens that time's medications to tick */
  & > li[data-dose] { height: 24px; padding: 0; }
  & > li[data-dose]::before { content: none; }
  /* A small circle on the line with the icon drawn filled in its centre, in the accent (amber while
     it's due; faded once taken). The circle is a faint tint of that colour — never a bright fill */
  .dose { --dose: var(--color-accent-soft); position: absolute; left: -46px; top: 2px; display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: none; border-radius: 50%; background: color-mix(in srgb, var(--dose) 14%, var(--bg-panel)); color: var(--dose); cursor: pointer; }
  html[data-theme='light'] & .dose { background: color-mix(in srgb, var(--dose) 12%, var(--bg-app)); }
  /* Easier to tap: the icon looks the same, but answers a touch 36px around it */
  .dose::before { content: ''; position: absolute; inset: -9px; border-radius: 50%; }
  .dose > span { font-variation-settings: 'FILL' 1, 'wght' 400, 'GRAD' 0, 'opsz' 20; font-weight: 400; }
  .dose[data-state='due'] { --dose: var(--chart-amber); }
  /* Taken: the same, faded back */
  .dose[data-state='taken'] { opacity: 0.5; }
  .dose:hover { background: color-mix(in srgb, var(--dose) 28%, var(--bg-panel)); }
  .dose:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* Coming up: no line or dots down the left — a line an item (the day once, its name, its time or
     kind), with a hairline between one day and the next */
  &[data-plain] { padding-left: 0; }
  &[data-plain]::before, &[data-plain] > li::before { content: none; }
  & > li.up { display: grid; grid-template-columns: 104px minmax(0, 1fr); column-gap: 12px; align-items: baseline; padding: 7px 0; }
  & > li.up[data-first] { margin-top: 10px; padding-top: 17px; border-top: 1px solid var(--border-subtle); }
  .up .when { font-size: 14px; color: var(--text-muted); white-space: nowrap; }
  .up button { min-width: 0; padding: 0; border: none; background: none; text-align: left; font: inherit; font-size: 16px; line-height: 24px; color: var(--text-primary); cursor: pointer; }
  .up button small { margin-left: 10px; font-size: 14px; color: var(--text-muted); }
  .up button[data-done] { text-decoration: line-through; color: var(--text-muted); }
  .up button:hover { color: var(--color-accent-link); }
  .up button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* No day: a line a task, hairlines between */
  & > li.nd { padding: 0; border-bottom: 1px solid var(--border-subtle); }
  .nd button { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; width: 100%; padding: 12px 0; border: none; background: none; text-align: left; font: inherit; font-size: 16px; line-height: 24px; color: var(--text-primary); cursor: pointer; }
  .nd button small { flex: 0 1 auto; min-width: 0; max-width: 55%; font-size: 14px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: right; }
  .nd button:hover { color: var(--color-accent-link); }
  .nd button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .card {
    position: relative;
    display: block;
    /* The whole width of the list (no narrow column of cards with empty room beside them) */
    width: calc(100% + 6px);
    margin-left: -6px;
    padding: 14px 20px 18px;
    border: none;
    border-radius: 12px;
    background: var(--bg-tile);
    text-align: left;
    font: inherit;
    cursor: pointer;
  }
  .card small { display: block; margin-bottom: 6px; font-size: 14px; color: var(--text-muted); }
  .card span { display: block; font-size: 16px; line-height: 1.6; color: var(--text-primary); }
  .card[data-done] span, .card[data-blocked] span { text-decoration: line-through; color: var(--text-muted); }
  .card:hover span { color: var(--color-accent-link); }
  .card:focus-visible, button.line:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* A task's tick, at the card's right */
  .tick { position: absolute; top: 50%; right: 14px; transform: translateY(-50%); display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: none; border-radius: 50%; background: none; cursor: pointer; }
  li:has(.tick) .card { padding-right: 52px; }
  /* The link at the foot, clear of the line */
  & > li.foot { padding: 18px 0 0; }
  & > li.foot button { padding: 0; border: none; background: none; font: inherit; font-size: 16px; color: var(--color-accent-link); cursor: pointer; }
  & > li.foot button:hover { text-decoration: underline; }
  .none { margin: 0; font-size: 15px; color: var(--text-muted); }
`;

/* The chosen day written out above the schedule ("December 6th, 2026"): thin Work Sans */
/* The date at the left, the Today / Day / 4 days / Week switch level with it at the right
   (under it when the card is too narrow for both) */
/* "‹ December 6, 2026 ›" at the left, "+ Add task" at the right, between two full-width hairlines */
const DateNav = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  /* A hairline above and below it, running the card's full width (past its side padding) */
  margin: 22px -32px 0;
  padding: 14px 32px;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  @media (max-width: 760px) { margin-left: -18px; margin-right: -18px; padding-left: 18px; padding-right: 18px; }
  .nav { display: flex; align-items: center; gap: 12px; min-width: 0; }
  /* Phones: the date and the view picker on one line, level with each other (Add task is at the list's foot there) */
  @media (max-width: 640px) {
    flex-wrap: nowrap;
    gap: 10px;
    margin-top: 8px;
    border-top: none;
    .nav { flex: 1 1 auto; gap: 8px; }
    .nav > :not(button) { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    [data-phone-hide] { display: none; }
  }
`;

const NavArrow = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: 0 -6px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* "Today ⌄": which view the schedule shows (Today / Week / Coming up / Tasks), a filled box with
   its chevron, the real <select> invisible over it (like the dashboard's other pickers) */
const ModePick = styled.label`
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 14px 0 16px;
  border-radius: 10px;
  background: var(--bg-tile);
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-primary);
  cursor: pointer;
  & > svg { color: var(--text-muted); }
  &:hover > svg { color: var(--text-primary); }
  /* No ring round the box while its list is open or after a choice (the user's call): focus shows
     as the chevron brightening instead */
  &&&:has(select:focus-visible) { outline: none; }
  &:has(select:focus-visible) > svg { color: var(--text-primary); }
  select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
`;

/* The right of the date row: the view picker, then + Add task */
const DateTools = styled.div`
  display: flex;
  align-items: center;
  gap: 18px;
  margin-left: auto;
`;

const DayTitle = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 300;
  line-height: 1.3;
  color: var(--text-primary);
`;

/* Schedule's +: just the plus in the accent (no circle), across from the heading */
/* "+ Add task", across from the date: a quiet accent link */
const AddTask = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:hover { color: var(--color-accent); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

/* The + opens this under the heading: one outlined box (what | time), then Add / Cancel */
const AddForm = styled.form`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  margin-top: 14px;
  /* Room under Add / Cancel before the schedule starts */
  margin-bottom: 26px;
  .box {
    flex: 1 1 260px;
    display: flex;
    align-items: center;
    min-width: 0;
    height: 44px;
    border: 1px solid var(--border-card);
    border-radius: 10px;
    &:focus-within { border-color: var(--color-accent-line); }
  }
  input {
    min-width: 0;
    height: 100%;
    padding: 0 14px;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-primary);
  }
  input[type='text'] { flex: 1; }
  input[type='time'] { flex: none; width: 128px; border-left: 1px solid var(--border-card) !important; color-scheme: inherit; }
  input::placeholder { color: var(--text-placeholder, var(--text-muted)); }
  .acts { display: flex; gap: 8px; }
`;

/* The list a marker opens: a small floating panel, like the app's other menus */
const Pop = styled.div`
  position: fixed;
  z-index: 60;
  width: min(320px, calc(100vw - 32px));
  padding: 14px 16px 10px;
  border: 1px solid var(--border-pop);
  border-radius: 12px;
  background: var(--bg-tile);
  box-shadow: var(--shadow-lg);
  font-family: var(--font-sans);
  /* Never taller than the room on screen: the heading stays, the rows scroll (PopBody) */
  display: flex;
  flex-direction: column;
  h4 { flex: none; margin: 0 0 8px; padding-right: 28px; ${cardLabel} }
  /* Light: its own warm fill, and the lines between its rows a step darker so they show on it
     (set as --border-subtle here, so the as-needed rows inside follow too) */
  html[data-theme='light'] & { background: var(--bg-tile); }
  html[data-theme='light'] &:not([data-meds]) { --border-subtle: var(--border-card); }
  /* Light, the Medications list only: near-white, its row lines lighter */
  html[data-theme='light'] &[data-meds] { background: var(--bg-panel); }
`;

/* The rows of a pop-up: they scroll inside it when there are more than fit, so the last
   ones can always be reached and ticked (scrolling here never scrolls the page under it) */
const PopBody = styled.div`
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  margin: 0 -16px;
  padding: 0 16px;
`;

/* The pop-up's close button: a small × in its top-right corner */
const PopClose = styled.button`
  position: absolute;
  top: 8px;
  right: 8px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); background: var(--bg-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

const PopRow = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 0;
  & + & { border-top: 1px solid var(--border-subtle); }
  font-size: 15px;
  color: var(--text-secondary);
  > span { flex: 1; min-width: 0; }
  small { display: block; font-size: 13px; color: var(--text-muted); }
`;

/* "As needed", over the as-needed medications in the Meds list */
const PopHead = styled.h5`
  margin: 14px 0 4px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  ${cardLabel}
  &:first-child { margin-top: 0; padding-top: 0; border-top: none; }
`;

const PopLink = styled.button`
  margin-top: 6px;
  padding: 6px 0 2px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--color-accent-link);
  cursor: pointer;
`;

/* ── The list a marker opens ── */

function MarkerList({ anchor, title, onClose, triggerRef, children }: {
  anchor: DOMRect; title: string; onClose: () => void;
  /** The marker that opened it (focus goes back to it) */
  triggerRef: React.RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const t = setTimeout(() => document.addEventListener('mousedown', away));
    return () => { clearTimeout(t); document.removeEventListener('mousedown', away); };
  }, [onClose]);
  // Keyboard: into the list, Escape back to the marker, focus leaving closes it
  usePopover({ open: true, onClose, triggerRef, panelRef: ref });
  // Placed again when the window changes size (a phone turning, a keyboard opening)
  const [, setSize] = useState(0);
  useEffect(() => {
    const again = () => setSize(n => n + 1);
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, []);
  const GAP = 8, EDGE = 16;
  const left = Math.max(EDGE, Math.min(anchor.left, window.innerWidth - 336));
  // Under the button when there's room, else on whichever side has more; never taller than that room
  const roomBelow = window.innerHeight - anchor.bottom - GAP - EDGE;
  const roomAbove = anchor.top - GAP - EDGE;
  const below = roomBelow >= 260 || roomBelow >= roomAbove;
  const maxHeight = Math.max(140, below ? roomBelow : roomAbove);
  const place: React.CSSProperties = below
    ? { left, top: anchor.bottom + GAP, maxHeight }
    : { left, bottom: window.innerHeight - anchor.top + GAP, maxHeight };
  return createPortal(
    <Pop ref={ref} role="dialog" aria-label={title} style={place} data-meds={title.startsWith('Medications') || undefined}>
      <h4>{title}</h4>
      <PopClose type="button" aria-label="Close" title="Close" onClick={onClose}>
        <Icon name="x" size={15} strokeWidth={2} />
      </PopClose>
      <PopBody>{children}</PopBody>
    </Pop>,
    document.body,
  );
}

/* ── The panel ── */

export function DayGlance({ financeOn, medsOn, exerciseOn }: {
  financeOn: boolean;
  medsOn: boolean;
  exerciseOn: boolean;
}) {
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const createEntry = useCreateEntry();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const { tasks, goals } = usePlanData();
  // A task's goal by name (through its milestone too); none = a todo
  const goalNames = useMemo(() => new Map(goals.map(g => [g.id, g.title])), [goals]);
  const [savedOrder] = useEncryptedSetting<PlannerOrder>('plannerOrder', NO_ORDER);
  const order = useMemo(() => parsePlannerOrder(savedOrder), [savedOrder]);
  const { records: bills } = useFinance('bills', { enabled: financeOn });

  const [now, setNow] = useState(() => new Date());
  const timer = useRunningTimer();
  const timeLoaded = useTimeStore(s => s.loaded);
  const applyTime = useTimeStore(s => s.apply);
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(id); }, []);
  const today = toDateStr(now);
  // The day picked lives in the address (?day=), so opening a task in the
  // journal and coming back — Save, Close, Back — lands on that day, not today
  const [params, setParams] = useSearchParams();
  const [picked, setPicked] = useState<string | null>(() => {
    const d = params.get('day');
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null;
  });
  useEffect(() => {
    const inUrl = params.get('day');
    if ((inUrl ?? null) === picked) return;
    setParams(p => {
      const next = new URLSearchParams(p);
      if (picked) next.set('day', picked); else next.delete('day');
      return next;
    }, { replace: true, state: null });
  }, [picked]); // eslint-disable-line react-hooks/exhaustive-deps
  // Always opens on Today: the view isn't remembered (Week, Coming up and Tasks are a click away)
  const [mode, setMode] = useState<ScheduleMode>('today');
  const day = picked ?? today;
  const isToday = day === today;
  // Sunday to Saturday, the week holding the chosen day: the same week as the Week board and the Planner
  const week = weekOf(day);

  // ‹ › beside the date: a day back or ahead (a week in Week)
  const stepDay = (n: number) => {
    const next = addDays(day, n * (mode === 'week' ? 7 : 1));
    setPicked(next === today ? null : next);
  };

  /* Doses: the day's logs follow the chosen day back to today (never ahead) */
  const doses = useTodayDoses(medsOn);
  useEffect(() => {
    const target = day > today ? today : day;
    if (doses.day === target) return;
    const diff = Math.round((new Date(`${target}T12:00:00`).getTime() - new Date(`${doses.day}T12:00:00`).getTime()) / 86_400_000);
    if (diff) doses.shiftDay(diff);
  }, [day, today, doses.day]); // eslint-disable-line react-hooks/exhaustive-deps
  const dosesForDay = doses.day === day;
  /* As-needed medications: taken (Take one) from the Meds list, for today or a day already past */
  const asNeeded = useAsNeededDoses(day > today ? today : day);
  const asNeededShown = medsOn && day <= today && asNeeded.meds.length > 0;
  const routines = useRoutineChecklist(day);

  /* Events and meetings on the days of the week shown (repeats included) */
  const eventsIn = (from: string, to: string) => {
    const map = new Map<string, { id: number; kind: Kind; title: string; start?: number; end?: number; where?: string }[]>();
    // Only the event and meeting topics' entries are read (topicEntries: one shared pass per journal change)
    for (const topic of allTopics.filter(t => isEventTopic(t.name))) for (const e of topicEntries(entries, topic.id)) {
      const meta = e.metadata as Record<string, unknown> | undefined;
      const name = topic.name;
      const first = calendarDayFor(e, name);
      if (!first) continue;
      const cf = (meta?._customFields as Record<string, unknown>) ?? {};
      const rule = repeatRuleOf(cf);
      const on = rule ? occurrencesBetween(first, rule, from, to) : first >= from && first <= to ? [first] : [];
      const start = cf.allDay ? undefined : minutesOf(cf.startTime);
      const endAt = minutesOf(cf.endTime);
      const end = start === undefined ? undefined : endAt !== undefined && endAt > start ? endAt : start + 60;
      const kind: Kind = (name ?? '').toLowerCase().startsWith('meeting') ? 'meeting' : 'event';
      const where = [cf.location, kind === 'meeting' ? cf.meetingTopic : undefined].filter(v => typeof v === 'string' && v.trim()).join(' · ');
      for (const d of on) {
        const list = map.get(d) ?? [];
        list.push({ id: e.id, kind, title: entryTitleText(e.content) || builtinEntryName(cf) || name || 'Event', start, end, where: where || undefined });
        map.set(d, list);
      }
    }
    return map;
  };
  const eventsByDay = useMemo(() => eventsIn(week[0], week[6]), [entries, allTopics, week[0]]); // eslint-disable-line react-hooks/exhaustive-deps
  // …and over the two weeks after the chosen day (the Coming up tab; not worked out otherwise)
  const laterEvents = useMemo(() => (mode === 'up' ? eventsIn(addDays(day, 1), addDays(day, UP_DAYS)) : new Map() as ReturnType<typeof eventsIn>), [entries, allTopics, day, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  /* The Planner's tasks on each day (unfinished, in the day's order) */
  const planned = useMemo(() => tasks.map(t => ({ ...t, ...plannerFacts(t.id, t.fields, t.created) })), [tasks]);
  // What each task is waiting on (Blocked by): the other tasks, to tell which are done
  const blockerTasks = useMemo(() => new Map(tasks.map(t => [t.id, { title: t.title, isCompleted: !!t.fields.isCompleted }])), [tasks]);
  // Done ones stay on the agenda, struck through, so a tick can be undone there
  const byDay = useMemo(() => tasksByDay(planned, week, today, order), [planned, week[0], today, order]); // eslint-disable-line react-hooks/exhaustive-deps

  /* The chosen day: events and meetings at their times, tasks in the free time around them */
  const dayEvents = eventsByDay.get(day) ?? [];
  const timedEvents = dayEvents.filter(ev => ev.start !== undefined);
  const allDay = dayEvents.filter(ev => ev.start === undefined);
  // The day's holidays (when Holidays is on in Settings → Features), first among the all-day items
  const holidaysOn = useEntriesStore(s => s.featureFlags.holidaysEnabled !== false);
  const dayHolidays = useMemo(() => (holidaysOn ? holidaysBetween(day, day).get(day) ?? [] : []), [day, holidaysOn]);
  const dayTasks = byDay.get(day) ?? [];
  const taskStart = Math.min(TASK_START, ...timedEvents.map(ev => Math.floor(ev.start! / 60) * 60));
  const taskAt = layoutDay(dayTasks.map(t => ({ id: t.id, hours: t.hours, at: t.at })), timedEvents.map(ev => ({ start: ev.start!, end: ev.end! })), taskStart);
  const blocks: Block[] = [
    ...timedEvents.map((ev, i) => ({
      key: `e${ev.id}-${i}`, id: ev.id, kind: ev.kind, title: ev.title, start: ev.start!, end: ev.end!,
      note: [`${clock(ev.start!)} – ${clock(ev.end!)}`, ev.where].filter(Boolean).join(' · '),
    })),
    ...dayTasks.map(t => {
      const start = taskAt.get(t.id) ?? taskStart;
      const end = start + Math.round(t.hours * 60);
      return {
        key: `t${t.id}`, id: t.id, kind: 'task' as const, title: t.title, start, end, note: `${clock(start)} – ${clock(end)} · ${hoursLabel(t.hours)}`, done: t.done,
        blocked: t.done ? undefined : blockedBy(blockedByText(t.fields as Record<string, unknown>, blockerTasks)),
      };
    }),
  ];


  /* Doses as icons at their times (one per time) */
  const doseGroups = medsOn ? doses.groups.map(g => ({ ...g, mins: minutesOf(g.time) })).filter(g => g.mins !== undefined) : [];
  const pendingOf = (g: { doses: ScheduledDose[] }) => (dosesForDay ? g.doses.filter(d => !doses.isTaken(d)) : g.doses);
  /* Bills due that day: one icon at the top of the day */
  const dayBills = financeOn ? billOccurrences(bills, day, day).map(o => o.bill) : [];

  const nowMins = now.getHours() * 60 + now.getMinutes();
  /* Today's list: the day's doses, events and tasks in time order (no "Free time" lines) */
  type DayItem = { key: string; at: number; order: number } & (
    | { kind: 'dose'; time: string; label: string; pending: boolean }
    | { kind: 'block'; block: Block });
  const sortedBlocks = [...blocks].sort((a, c) => a.start - c.start || a.title.localeCompare(c.title));
  // The highlight: today's first block still to do — the one under way, else the next (never a done or blocked one)
  const activeKey = day === toDateStr(now) ? sortedBlocks.find(b => !b.done && !b.blocked && b.end > nowMins)?.key : undefined;
  const dayItems: DayItem[] = [
    ...doseGroups.map(g => ({
      key: `d${g.time}`, at: g.mins!, order: 0, kind: 'dose' as const, time: g.time, pending: pendingOf(g).length > 0,
      label: g.doses.length === 1 ? g.doses[0].medicationName : `${g.doses.length} medications`,
    })),
    ...sortedBlocks.map(b => ({ key: b.key, at: b.start, order: 1, kind: 'block' as const, block: b })),
  ];
  dayItems.sort((a, c) => a.at - c.at || a.order - c.order);

  /* The Coming up tab: what the calendar has over the two weeks after the chosen day — events and
     meetings, tasks planned for a day, unfinished tasks' deadlines and (Finance on) bills due */
  const upFrom = addDays(day, 1);
  const upTo = addDays(day, UP_DAYS);
  const upcoming = mode !== 'up' ? [] : [
    ...[...laterEvents].flatMap(([d, list]) => list.map((ev, i) => ({
      key: `e${ev.id}-${d}-${i}`, day: d, at: ev.start, title: ev.title, note: ev.start === undefined ? 'All day' : clock(ev.start), open: () => openInJournal(ev.id), done: false,
    }))),
    ...planned.filter(t => t.scheduled >= upFrom && t.scheduled <= upTo).map(t => ({
      key: `t${t.id}`, day: t.scheduled, at: t.at, title: t.title, note: t.at === undefined ? 'Task' : clock(t.at), open: () => openInJournal(t.id), done: t.done,
    })),
    ...planned.filter(t => !t.done && !t.scheduled && t.deadline >= upFrom && t.deadline <= upTo).map(t => ({
      key: `d${t.id}`, day: t.deadline, at: undefined as number | undefined, title: t.title, note: 'Task deadline', open: () => openInJournal(t.id), done: false,
    })),
    ...(financeOn ? billOccurrences(bills, upFrom, upTo).map(o => ({
      key: `b${o.bill.id}${o.date}`, day: o.date, at: undefined as number | undefined, title: o.bill.name, note: `${formatCents(o.bill.amountCents)} due`, open: () => navigate('/finance'), done: false,
    })) : []),
  ].sort((a, c) => a.day.localeCompare(c.day) || (a.at ?? 1e9) - (c.at ?? 1e9) || a.title.localeCompare(c.title));


  /* The header's pills: meds taken that day, and the exercise schedule's minutes */
  const medTotal = medsOn ? doses.groups.reduce((n, g) => n + g.doses.length, 0) : 0;
  const medTaken = dosesForDay ? doses.taken : 0;
  const nextDue = isToday && dosesForDay ? doseGroups.find(g => pendingOf(g).length > 0 && g.mins! <= nowMins + 60)?.mins : undefined;
  const moveTotal = exerciseOn ? routines.slots.reduce((n, s) => n + (s.routine.minutes || 0), 0) : 0;
  const moveDone = exerciseOn ? routines.slots.filter(routines.isDone).reduce((n, s) => n + (s.routine.minutes || 0), 0) : 0;


  const [open, setOpen] = useState<{ kind: 'dose' | 'bill' | 'meds'; key?: string; rect: DOMRect } | null>(null);
  const markerRef = useRef<HTMLElement | null>(null);
  const openFrom = (kind: 'dose' | 'bill' | 'meds', e: React.MouseEvent<HTMLElement>, key?: string) => {
    markerRef.current = e.currentTarget;
    setOpen({ kind, key, rect: e.currentTarget.getBoundingClientRect() });
  };

  /* Schedule's +: a task planned for the chosen day, at a time (blank = it follows the day's order) */
  const [adding, setAdding] = useState(false);
  const [addTitle, setAddTitle] = useState('');
  const [addTime, setAddTime] = useState('');
  const openAdd = () => {
    if (adding) { setAdding(false); return; }
    // Today: the next quarter hour; another day: 9 AM
    const next = Math.min(23 * 60 + 45, Math.ceil((nowMins + 1) / 15) * 15);
    setAddTime(isToday ? hhmm(next) : '09:00');
    setAddTitle('');
    setAdding(true);
  };
  const addPlanned = async () => {
    const text = addTitle.trim();
    if (!text) return;
    const time = addTime;
    setAddTitle('');
    setAdding(false);
    const id = await createEntry({ name: 'Task', icon: 'circle-check' }, text, {
      taskDescription: text, ...taskFieldsForStatus('todo'), isAutoMigrating: false,
      parentGoalId: null, parentMilestoneId: null, deadline: '', priority: 'none',
      // No length of its own: an hour to start, or its estimate once it has one
      scheduledDate: day, scheduledTime: time,
    });
    if (id === null) showFlash('That task didn’t save. Try again.');
  };

  /* Carrying a task (from Tasks due, or the ones with no day) onto the schedule: pointer events,
     so it works with touch too. Dropped on the schedule it's planned for this day at that time */
  // The tasks with no day yet, listed so they can be dragged on (a few; the Planner has the rest)
  // Ideas last, newest first within each
  const noDayTasks = planned.filter(t => !t.done && !t.scheduled).sort((x, y) => Number(x.backlog) - Number(y.backlog) || y.created - x.created);
  const tickTask = useTickTask();
  const tick = (id: number) => {
    const task = tasks.find(t => t.id === id);
    if (task) void tickTask(task.entry, !task.fields.isCompleted);
  };


  const dayWord = isToday ? 'today' : `on ${WEEK_NAMES[dow(day)]}`;
  const [, mm, dd] = day.split('-').map(Number);

  const doseRow = (d: ScheduledDose) => (
    <PopRow key={`${d.medicationPostId}-${d.time}`}>
      <span>{d.medicationName}{d.dosage && <small>{d.dosage} · {clock(minutesOf(d.time) ?? 0)}</small>}</span>
      {/* Every dose has its tick. A day ahead can't be taken yet, so its tick is shown but off;
          while the day's logs are still loading it waits too */}
      <Checkbox checked={dosesForDay && doses.isTaken(d)} disabled={!dosesForDay}
        title={day > today ? 'Doses can be marked taken on the day' : undefined}
        aria-label={dosesForDay && doses.isTaken(d) ? `Mark ${d.medicationName} not taken` : `Mark ${d.medicationName} taken`}
        onChange={() => { if (dosesForDay) void doses.setTaken(d, !doses.isTaken(d)); }} />
    </PopRow>
  );

  return (
    <>
    <Panel aria-label="Day at a glance">
      {/* Room at the title row's right for the card's grip in the corner */}
      <Head style={{ paddingRight: 30 }}>
        {/* "Today's Plan" (the agenda); Meds, Move and the Planner button at the right (the week row shows the day) */}
        <TitleRow>
          <div className="title">
            <MaterialIcon $size={24} aria-hidden="true">calendar_month</MaterialIcon>
            <h2>Today’s Plan</h2>
          </div>
          <HeadActions>
            {(medTotal > 0 || asNeededShown) && (
              <HeadStat type="button" $due={nextDue !== undefined} onClick={e => openFrom('meds', e)}
                title={nextDue !== undefined ? `Medications · ${shortClock(nextDue)} due` : 'Medications'}
                aria-label={medTotal > 0 ? `Medications: ${medTaken} of ${medTotal} taken${nextDue !== undefined ? `, ${shortClock(nextDue)} due` : ''}` : 'Medications as needed'}>
                <MaterialIcon $size={22} aria-hidden="true">health_and_safety</MaterialIcon>
                {/* "0/9": taken of the day's doses (amber icon while one is due; when, in its tooltip) */}
                {medTotal > 0 ? `${medTaken}/${medTotal}` : 'As needed'}
              </HeadStat>
            )}
            {moveTotal > 0 && (
              <HeadStat type="button" onClick={() => navigate('/health/exercise/schedule')} aria-label={`Move: ${moveDone} of ${moveTotal} minutes`} title="Exercise schedule">
                <MaterialIcon $size={22} aria-hidden="true">footprint</MaterialIcon>
                {moveDone} min
              </HeadStat>
            )}
            <ExpandBtn type="button" aria-label="Open this day in the Planner" title="Open in the Planner"
              onClick={() => navigate('/goals/planner', { state: { plannerDay: day } })}>
              <Icon name="maximize" size={18} strokeWidth={1.8} />
            </ExpandBtn>
          </HeadActions>
        </TitleRow>

        {/* ‹ December 6, 2026 › — a day at a time (a week in Week) — with + Add task across from it */}
        <DateNav>
          <div className="nav">
            <NavArrow type="button" aria-label={mode === 'week' ? 'Previous week' : 'Previous day'} title={mode === 'week' ? 'Previous week' : 'Previous day'} onClick={() => stepDay(-1)}>
              <Icon name="chevron-left" size={20} strokeWidth={2} />
            </NavArrow>
            <DayTitle aria-live="polite">{longDate(day)}</DayTitle>
            <NavArrow type="button" aria-label={mode === 'week' ? 'Next week' : 'Next day'} title={mode === 'week' ? 'Next week' : 'Next day'} onClick={() => stepDay(1)}>
              <Icon name="chevron-right" size={20} strokeWidth={2} />
            </NavArrow>
          </div>
          <DateTools>
            {/* Today / Week / Coming up / Tasks as a drop-down. Today always goes back to the current day */}
            <ModePick>
              {SCHEDULE_MODES.find(m => m.value === mode)?.label ?? 'Today'}
              <Icon name="chevron-down" size={18} strokeWidth={1.8} />
              {/* On another day in Today, nothing is selected, so choosing Today still fires (back to the current day) */}
              <select aria-label="Show" value={mode === 'today' && !isToday ? '' : mode}
                onChange={e => { const m = e.target.value as ScheduleMode; if (m === 'today') setPicked(null); setMode(m); }}>
                {mode === 'today' && !isToday && <option value="" hidden>Today</option>}
                {SCHEDULE_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </ModePick>
            {/* In every view: it plans a task for the chosen day */}
            <AddTask type="button" data-phone-hide={mode === 'today' ? '' : undefined} aria-label={`Add a task to ${isToday ? 'today' : `${WEEK_NAMES[dow(day)]} ${mm}/${dd}`}`} aria-expanded={adding}
              onClick={openAdd}>
              <Icon name={adding ? 'x' : 'plus'} size={18} strokeWidth={2} />{adding ? 'Cancel' : 'Add task'}
            </AddTask>
          </DateTools>
        </DateNav>
      </Head>


      <Body>
        {/* The schedule */}
        <section aria-label="Schedule">
          {adding && (
            <AddForm onSubmit={e => { e.preventDefault(); void addPlanned(); }}
              onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setAdding(false); } }}>
              <div className="box">
                <input type="text" autoFocus value={addTitle} maxLength={200} onChange={e => setAddTitle(e.target.value)}
                  placeholder="What needs doing?" aria-label="Task" />
                <input type="time" value={addTime} step={900} onChange={e => setAddTime(e.target.value)} aria-label="Time" />
              </div>
              <div className="acts">
                <PillButton type="submit" disabled={!addTitle.trim()}>Add</PillButton>
                <PillButton type="button" $variant="neutral" onClick={() => setAdding(false)}>Cancel</PillButton>
              </div>
            </AddForm>
          )}
          {mode === 'today' ? (
            <DayList aria-label={isToday ? 'Today' : 'The day'} data-day="">
              {dayHolidays.map(h => (
                <li key={`h${h.name}`} data-dot=""><span className="line">{h.name} · {h.federal ? 'Federal holiday' : 'Holiday'}</span></li>
              ))}
              {allDay.map(ev => (
                <li key={`a${ev.id}`} data-dot=""><button type="button" className="line" onClick={() => openInJournal(ev.id)}>All day · {ev.title}</button></li>
              ))}
              {/* Bills due that day (Finance on): one bill icon on the line, opening their list (as a dose's pill does) */}
              {dayBills.length > 0 && (
                <li data-dose="">
                  <button type="button" className="dose" data-state="due"
                    title={`${dayBills.length} bill${dayBills.length === 1 ? '' : 's'} due: ${dayBills.map(b => b.name).join(', ')}`}
                    aria-label={`${dayBills.length} bill${dayBills.length === 1 ? '' : 's'} due`}
                    onClick={e => openFrom('bill', e)}>
                    <MaterialIcon $size={12} aria-hidden="true">receipt_long</MaterialIcon>
                  </button>
                </li>
              )}
              {dayItems.map(it => it.kind === 'dose' ? (
                <li key={it.key} data-dot="" data-dose="" data-past={it.pending ? undefined : ''}>
                  {/* A dose time: a pill icon on the line (its time and medications are the tooltip and the list it
                      opens) — amber while due, the accent once taken */}
                  <button type="button" className="dose" title={`${clock(it.at)} · ${it.label}${!it.pending && dosesForDay ? ' · taken' : ''}`}
                    data-state={!it.pending && dosesForDay ? 'taken' : it.pending && dosesForDay && isToday && it.at <= nowMins ? 'due' : undefined}
                    aria-label={`${clock(it.at)}, ${it.label}${!it.pending && dosesForDay ? ', taken' : ''}`}
                    onClick={e => openFrom('dose', e, it.time)}>
                    <MaterialIcon $size={12} aria-hidden="true">pill</MaterialIcon>
                  </button>
                </li>
              ) : it.block.key === activeKey ? (
                <li key={it.key} data-dot="" data-card="" data-active="">
                  <div className="card" role="group" aria-label={`Up now: ${it.block.title}`}>
                    <small>{it.block.start <= nowMins ? 'Now · ' : ''}{clock(it.block.start)} – {clock(it.block.end)}</small>
                    <button type="button" className="title" onClick={() => openInJournal(it.block.id)}>{it.block.title}</button>
                    <div className="acts">
                      {it.block.kind === 'task' ? (<>
                        {/* Start focus times the task (one timer at a time); Stop focus while it runs */}
                        {timer.running?.entryId === it.block.id
                          ? <button type="button" data-main="" onClick={timer.stop}>Stop focus</button>
                          : <button type="button" data-main="" disabled={!timeLoaded} onClick={() => applyTime(list => startTimer(list, it.block.id, new Date(), crypto.randomUUID()))}>Start focus</button>}
                        <button type="button" onClick={() => tick(it.block.id)}>Mark done</button>
                      </>) : (
                        <button type="button" onClick={() => openInJournal(it.block.id)}>Open</button>
                      )}
                    </div>
                  </div>
                </li>
              ) : (
                <li key={it.key} data-dot="" data-card=""
                  data-now={isToday && it.block.start <= nowMins && nowMins < it.block.end ? '' : undefined}
                  data-gone={day < today || (isToday && it.block.end <= nowMins) ? '' : undefined}>
                  <button type="button" className="card" data-done={it.block.done ? '' : undefined} data-blocked={it.block.blocked ? '' : undefined}
                    title={it.block.blocked ? `Blocked by ${it.block.blocked}` : undefined} onClick={() => openInJournal(it.block.id)}>
                    <small>{isToday && it.block.start <= nowMins && nowMins < it.block.end ? 'Now · ' : ''}{clock(it.block.start)} – {clock(it.block.end)}{it.block.blocked ? ' · Blocked' : ''}</small>
                    <span>{it.block.title}</span>
                  </button>
                  {it.block.kind === 'task' && (
                    <button type="button" className="tick" role="checkbox" aria-checked={!!it.block.done}
                      aria-label={it.block.done ? `Mark “${it.block.title}” not done` : `Mark “${it.block.title}” done`}
                      onClick={() => tick(it.block.id)}>
                      <TickMark checked={!!it.block.done} size={18} />
                    </button>
                  )}
                </li>
              ))}
              {dayHolidays.length + allDay.length + dayBills.length + dayItems.length === 0 && (
                <li><p className="none">Nothing planned {isToday ? 'today' : 'this day'}. Use + to add a task.</p></li>
              )}
              <li>
                <PageActions>
                  <button type="button" onClick={openAdd}><Icon name="plus" size={18} strokeWidth={2} />Add task</button>
                  <button type="button" onClick={() => setMode('none')}><Icon name="list" size={18} strokeWidth={1.8} />Unscheduled</button>
                </PageActions>
              </li>
              <li className="foot"><button type="button" onClick={() => navigate('/calendar')}>View full calendar</button></li>
            </DayList>
          ) : mode === 'up' ? (
            /* Coming up: the same line and dots, a line an item, each day named once */
            <DayList aria-label="Coming up" data-plain="">
              {upcoming.length === 0 && <li><p className="none">Nothing in the two weeks after {isToday ? 'today' : 'this day'}.</p></li>}
              {upcoming.map((u, i) => {
                const d = new Date(`${u.day}T12:00:00`);
                const first = i === 0 || upcoming[i - 1].day !== u.day;
                return (
                  <li key={u.key} className="up" data-dot={first ? '' : undefined} data-first={first && i > 0 ? '' : undefined}>
                    <span className="when">{first ? (u.day === addDays(today, 1) ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })) : ''}</span>
                    <button type="button" data-done={u.done ? '' : undefined} onClick={u.open}>{u.title}<small>{u.note}</small></button>
                  </li>
                );
              })}
              <li className="foot"><button type="button" onClick={() => navigate('/calendar')}>View full calendar</button></li>
            </DayList>
          ) : mode === 'none' ? (
            /* Tasks: every unfinished task with no day — ideas last, newest first within each — a line each */
            <DayList aria-label="Tasks with no day" data-plain="">
              {/* What the list is, above it */}
              <li><p className="none" style={{ paddingBottom: 10 }}>{noDayTasks.length === 0
                ? 'Every task has been scheduled or planned.'
                : 'These tasks have not been scheduled or planned yet.'}</p></li>
              {noDayTasks.map(t => (
                <li key={t.id} className="nd">
                  <button type="button" onClick={() => openInJournal(t.id)}>{t.title}
                    {/* What it belongs to: its goal's name, or "Todo" with none — then its deadline, if it has one */}
                    <small>{(t.goalId && goalNames.get(t.goalId)) || 'Todo'}{t.deadline ? ` · due ${new Date(`${t.deadline}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}</small>
                  </button>
                </li>
              ))}
              <li className="foot"><button type="button" onClick={() => navigate('/goals/planner')}>Place them in the Planner</button></li>
            </DayList>
          ) : (
            <AgendaBoard day={day} onPickDay={d => { setPicked(d === today ? null : d); setMode('today'); }}
              onStep={dir => setPicked(addDays(day, dir * 7))} />
          )}
        </section>

      </Body>

      {open?.kind === 'bill' && (
        <MarkerList anchor={open.rect} triggerRef={markerRef} title={`Bills due ${dayWord}`} onClose={() => setOpen(null)}>
          {dayBills.map(b => (
            <PopRow key={b.id}><span>{b.name}<small>{formatCents(b.amountCents)}</small></span></PopRow>
          ))}
          <PopLink type="button" onClick={() => navigate('/finance')}>Open Budget &amp; bills</PopLink>
        </MarkerList>
      )}
      {open?.kind === 'dose' && (
        <MarkerList anchor={open.rect} triggerRef={markerRef} title={`Medications · ${clock(minutesOf(open.key) ?? 0)}`} onClose={() => setOpen(null)}>
          {(doses.groups.find(g => g.time === open.key)?.doses ?? []).map(doseRow)}
          <PopLink type="button" onClick={() => navigate('/health/meds')}>Med list</PopLink>
        </MarkerList>
      )}
      {open?.kind === 'meds' && (
        <MarkerList anchor={open.rect} triggerRef={markerRef} title={`Medications ${dayWord}`} onClose={() => setOpen(null)}>
          {doses.groups.flatMap(g => g.doses).map(doseRow)}
          {asNeededShown && (
            <>
              <PopHead>As needed</PopHead>
              <AsNeededList state={asNeeded} />
            </>
          )}
          <PopLink type="button" onClick={() => navigate('/health/meds')}>Med list</PopLink>
        </MarkerList>
      )}
    </Panel>
    </>
  );
}

/* ── The week: the Planner's own board ── */

/** The chosen day's week (Sun–Sat), as the Planner shows it: tasks dragged between days, up and
 *  down within one, or to a time; a lane's name opens that day */
function AgendaBoard({ day, onPickDay, onStep }: {
  day: string;
  onPickDay: (day: string) => void;
  onStep: (dir: 1 | -1) => void;
}) {
  const openInJournal = useOpenInJournal();
  const days = useMemo(() => weekOf(day), [day]);
  const { lanes, schedule, toggleDone, resize, addTask } = usePlannerBoard(days);
  return (
    // Room under the Schedule heading before the days begin
    <div style={{ marginTop: 22 }}>
    <PlannerBoard
      lanes={lanes} overdue={NO_CARDS} open={NO_CARDS} hideUnscheduled
      onOpen={openInJournal} onOpenEvent={openInJournal} onSchedule={schedule} onToggleDone={toggleDone} onResize={resize}
      onAdd={(d, text) => addTask(d, text)}
      onPrev={() => onStep(-1)} onNext={() => onStep(1)}
      onPickDay={onPickDay}
    />
    </div>
  );
}
