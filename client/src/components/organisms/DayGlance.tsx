import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { useSaveFields } from '../../hooks/useSaveFields.js';
import { useCreateEntry } from '../../hooks/useCreateEntry.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { useFinance } from '../../hooks/useFinance.js';
import { useTodayDoses } from '../../hooks/useTodayDoses.js';
import { useAsNeededDoses } from '../../hooks/useAsNeededDoses.js';
import { AsNeededList } from './AsNeededMeds.js';
import { useRoutineChecklist } from '../../hooks/useRoutineChecklist.js';
import { showFlash } from '../../services/flashNotice.js';
import { toDateStr, formatTime12h } from '../../utils/dateUtils.js';
import { isEventTopic, calendarDayFor } from '../../utils/calendarItems.js';
import { repeatRuleOf, occurrencesBetween } from '../../utils/recurrence.js';
import { holidaysBetween } from '../../utils/holidays.js';
import { entryTitleText } from '../../utils/entryTitle.js';
import { builtinEntryName } from '../../utils/stripHtml.js';
import { billOccurrences, formatCents } from '../../utils/finance.js';
import type { ScheduledDose } from '../../types/health.js';
import { taskFieldsForStatus } from '../../types/goals.js';
import { FilterTabs } from '../molecules/FilterTabs.js';
import { PlannerBoard, type PlannerCard } from './PlannerBoard.js';
import { usePlannerBoard } from '../../hooks/usePlannerBoard.js';
import { weekOf } from '../../utils/planner.js';
import { blockedByText } from '../../utils/taskBlockers.js';
import { BlockedTag, blockedBy } from '../atoms/BlockedTag.js';
import { addDays, layoutDay, overlapColumns, startPatch, lengthPatch, dayPatch, parsePlannerOrder, plannerFacts, tasksByDay, hoursLabel, clampHours, hhmm, type PlannerOrder } from '../../utils/planner.js';

/* Day at a glance (the home dashboard, under the add row): one panel for a day —
   its schedule (events, meetings and the Planner's tasks on one timeline, med
   doses and bills as small icons beside it that open a list), the priorities,
   the tasks due that day and what's coming up. A week strip picks the day. The
   Priorities and Coming up widgets are passed in, so they are the same ones
   the cards show. */

const NO_ORDER: PlannerOrder = {};
/** One hour on the schedule, in px */
const HOUR_PX = 84;
/** The schedule always runs to 12 AM (no folding the evening); the early hours before 7 AM fold away */
const DAY_START = 0;
const DAY_END = 24 * 60;
/** …and the early hours (before 7 AM), folded until opened, per browser */
const MORNING = 7 * 60;
const MORNING_KEY = 'glance-early-open-v1';
function readMorningOpen(): boolean {
  try { return localStorage.getItem(MORNING_KEY) === '1'; } catch { return false; }
}
/** Tasks are laid out from 8 AM (or the day's first event, when earlier), as in the Planner */
const TASK_START = 8 * 60;
/* The schedule shows one day (with doses, the small hours and the evening), or four days / the
   week as the Planner's board — remembered per browser */
type ScheduleMode = 'today' | 'day' | 'days' | 'week' | 'up' | 'none';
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
/** The shortest a card is drawn (about 20 minutes), so even a 5-minute one can be read and grabbed */
const MIN_CARD = 30;
const hourName = (h: number) => (h === 0 || h === 24 ? '12 AM' : h === 12 ? '12 PM' : h < 12 ? `${h} AM` : `${h - 12} PM`);
const WEEK_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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
const KIND_COLOR: Record<Kind, string> = { meeting: 'var(--chart-blue)', event: 'var(--chart-violet)', task: 'var(--chart-green)' };
const KIND_NAME: Record<Kind, string> = { meeting: 'Meeting', event: 'Event', task: 'Task block' };

interface Block { key: string; id: number; kind: Kind; title: string; start: number; end: number; note?: string; done?: boolean; /** What it's waiting on (Blocked by) */ blocked?: string }

/* ── Styles: the dashboard's own card, labels and pills ── */

/* No card of its own: it sits straight on the page */
/* A divider across the top, like the wellness check-in's */
/* The Meds / Move pills in the Today row: no outline */
const BarePill = styled(PillButton)`
  &&& { border-color: transparent; }
`;

/* A trial: Your Agenda in a container of its own (a --bg-panel card with the light card shadow) */
/* Your Agenda (two thirds) beside the dashboard's own cards (a third) — each its own card; stacked ≤1200px */
const Split = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: 32px;
  align-items: start;
  margin-top: 20px;
  @media (max-width: 1200px) { grid-template-columns: minmax(0, 1fr); }
`;

/* The agenda alone: a card among the dashboard's cards (no row of its own) */
const Alone = styled.div`
  display: contents;
`;

const Panel = styled.section`
  min-width: 0;
  padding: 24px 32px 48px;
  border-radius: 16px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-card);
  @media (max-width: 760px) { padding: 20px 18px 34px; }
  /* Light: the card colour on the cool page (it had no fill on the cream one) */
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
  /* Only its own spans: a broad span rule here turned the pills' icons into their names */
  > span { font-family: var(--font-sans); font-size: 16px; color: var(--text-muted); }
`;

/* The picked day, between the title and the Meds / Move row */
const DateLine = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  font-style: italic;
  font-weight: 300;
  color: var(--text-muted);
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

const RoundBtn = styled.button`
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--border-pill, var(--border-strong));
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  &:hover { color: var(--text-primary); border-color: var(--control-border); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The week's month in full, the first cell of the week row (left of the days) */
const WeekMonth = styled.div`
  align-self: center;
  padding-right: 12px;
  ${cardLabel}
  /* The same size as the days' weekday and number */
  font-size: 14px;
  font-weight: 400;
  line-height: 1;
  color: var(--text-muted);
  white-space: nowrap;
`;

/* The week: a day's short name over its date, small marks for what it holds; the chosen day lifted */
const Week = styled.div`
  display: grid;
  /* The month, ‹, the days (a strip that scrolls through the calendar, a week in view), › */
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  /* A line between the title and the row, and one under it (room under the title first) */
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  container-type: inline-size;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
  /* A band a shade darker than the container, edge to edge across it */
  margin-left: -32px;
  margin-right: -32px;
  padding-left: 32px;
  padding-right: 32px;
  background: rgba(0, 0, 0, 0.1);
  html[data-theme='light'] & { background: rgba(20, 24, 32, 0.025); }
  @media (max-width: 760px) { margin-left: -18px; margin-right: -18px; padding-left: 18px; padding-right: 18px; }
  @media (max-width: 640px) { gap: 2px; }
  /* Phones / tablets: close under the Meds / Move row (a line under the title above it) */
  ${NAV_COMPACT} { margin-top: 16px; }
`;

/* The days: about four months back and eight ahead, scrolled sideways (or a day at a time with ‹ ›).
   Each day is one fixed width — never scaled so that seven fit — and snaps to the left edge */
const DayStrip = styled.div`
  display: flex;
  gap: 6px;
  min-width: 0;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  & > * { flex: 0 0 84px; scroll-snap-align: start; }
`;

/* ‹ › either side of the days: one day back or ahead */
const StripBtn = styled.button`
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const WeekDay = styled.button<{ $on: boolean; $today: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  padding: 16px 14px;
  border: none;
  border-radius: 10px;
  /* The current date: a soft lifted fill, always. Another day picked: a thin outline round it */
  background: ${({ $today }) => ($today ? 'var(--bg-hover, rgba(255, 255, 255, 0.05))' : 'transparent')};
  box-shadow: ${({ $on, $today }) => ($on && !$today ? 'inset 0 0 0 1px var(--border-default)' : 'none')};
  /* Light: the current date on its own warm tone, a shade darker than the row's band */
  html[data-theme='light'] & { background: ${({ $today }) => ($today ? '#e3eaf1' : 'transparent')}; }
  text-align: left;
  cursor: pointer;
  /* The month, small, above the weekday and date */
  /* The weekday (three letters), then the date's number (the chosen day is written out above the schedule); today's in the accent */
  .day { display: flex; align-items: baseline; gap: 8px; min-width: 0; white-space: nowrap; }
  /* (the same size as the number beside it) */
  .day > small { ${cardLabel} font-size: 14px; font-weight: 400; letter-spacing: 0; line-height: 1; color: ${({ $today }) => ($today ? 'var(--color-accent-soft)' : 'var(--text-muted)')}; white-space: nowrap; }
  .day > span { font-family: var(--font-sans); font-size: 14px; font-weight: 400; line-height: 1; color: ${({ $on, $today }) => ($today ? 'var(--color-accent-soft)' : $on ? 'var(--text-primary)' : 'var(--text-secondary)')}; }
  &:hover .day > span { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* Nothing ever spills out of a day's box into the next one's */
  overflow: hidden;
  @media (max-width: 640px) { padding: 12px 10px; }
`;

const Marks = styled.div`
  display: flex;
  gap: 4px;
  min-height: 4px;
  i { width: 18px; height: 4px; border-radius: 2px; }
  @media (max-width: 640px) { i { width: 10px; } }
`;

/* The schedule: all of Your Agenda's card (the cards beside it are outside it, in Split) */
const Body = styled.div`
  /* Room under the tabs' hairline before the list */
  margin-top: 24px;
  /* Room under each heading's line (Schedule, Priorities, Tasks due, Coming up…) before its content */
`;


/* The dashboard's widgets, under the schedule and priorities: a divider, then two across */
/* The dashboard's widgets, under Your Agenda's container (out of it, on the page) */
const Widgets = styled.div`
  min-width: 0;
  margin-top: 36px;
  /* Room between the cards (wellness, quote, On the menu, then the two columns) */
  display: flex;
  flex-direction: column;
  gap: 32px;
`;

const Col = styled.div`
  display: flex;
  flex-direction: column;
  gap: 34px;
  min-width: 0;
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

/* A section's head inside the panel: the card label over a light rule, an aside on the right */
const SubHead = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
  h3 { margin: 0; ${cardLabel} }
  > span { font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); }
`;

const Legend = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
  span { display: inline-flex; align-items: center; gap: 6px; }
  i { width: 9px; height: 9px; border-radius: 3px; }
`;

/* The timeline: hours down the left, a gutter for the dose / bill icons, then the blocks */
const Timeline = styled.div`
  position: relative;
  margin-top: 14px;
`;

/* All-day events on the left, the bills icon on the right */
const AllDayRow = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 16px;
  min-height: 30px;
  margin-bottom: 18px;
`;

const AllDayTile = styled.button`
  grid-column: 1;
  padding: 9px 14px;
  border: none;
  border-radius: 8px;
  background: var(--bg-tile);
  /* Dark: the nested surface, like every tile */
  text-align: left;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-secondary);
  cursor: pointer;
  & + & { margin-top: 6px; }
  &:hover { color: var(--text-primary); }
  /* A holiday: not an entry, so nothing to open */
  &[data-holiday] { cursor: default; &:hover { color: var(--text-secondary); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Hours = styled.div`
  position: relative;
`;

const HourLine = styled.div`
  position: absolute;
  left: 56px;
  right: 0;
  height: 1px;
  background: var(--border-subtle);
`;

const HourName = styled.span`
  position: absolute;
  left: 0;
  transform: translateY(-50%);
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

/* After the hours and a gutter wide enough for two icons side by side */
/* The cards from just after the hours; the dose icons on the right (room for two side by side) */
const Blocks = styled.div`
  position: absolute;
  top: 0;
  bottom: 0;
  left: 64px;
  right: 66px;
`;

const BlockBtn = styled.button<{ $kind: Kind }>`
  position: absolute;
  /* Dragged to another time; stretched or shortened by its foot */
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  &[data-dragging='true'] { z-index: 3; cursor: grabbing; }
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 4px;
  padding: 12px 16px;
  /* A solid tile, like the Menu's planned meals (--bg-tile), no colour fill or blur */
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--bg-tile);
  /* Dark: the nested surface, like every tile */
  text-align: left;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 400;
  line-height: 1.3;
  /* A step back from bright white */
  color: color-mix(in srgb, var(--text-primary) 72%, transparent);
  overflow: hidden;
  cursor: pointer;
  /* A little room between the title and its time */
  .body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  /* The time and place (an address can run to two or three lines) */
  small { margin-top: 4px; font-size: 13px; font-weight: 400; font-style: italic; line-height: 1.55; color: var(--text-muted); }
  &:hover { border-color: var(--border-default); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* A task card: room on the left for its tick; struck through once done */
  &[data-task='true'] { padding-left: 44px; }
  &[data-done='true'] .title { text-decoration: line-through; color: var(--text-tertiary); }
  /* Waiting on something (Blocked by): struck through like a done one, with its Blocked tag */
  &[data-blocked] .title { text-decoration: line-through; }
`;

/* A task card's tick, to the left of its title: an 18px circle in a 32px target, so it's
   small but easy to tap. A sibling of the card (never inside its button), placed over it */
const CardTick = styled.button`
  position: absolute;
  left: 6px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  touch-action: manipulation;
  &:hover { background: var(--bg-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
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

/* A task that can be dragged onto the schedule: its grip */
const DragGrip = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: -5px -6px -5px 0;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: grab;
  touch-action: none;
  &:hover { background: var(--bg-hover); color: var(--text-secondary); }
  &:active { cursor: grabbing; }
`;

/* Where a carried task would land: a dashed accent line across the schedule, with its time */
const DropLine = styled.div`
  position: absolute;
  left: 60px;
  right: 0;
  z-index: 4;
  border-top: 2px dashed var(--color-accent);
  pointer-events: none;
  span {
    position: absolute;
    left: 8px;
    top: -24px;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--color-accent);
    color: var(--on-accent, #fff);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
  }
`;

/* The task in hand while it's carried: a small floating tile under the pointer */
const Ghost = styled.div`
  position: fixed;
  z-index: 80;
  max-width: 260px;
  padding: 9px 14px;
  border: 1px solid var(--border-pop, var(--border-default));
  border-radius: 8px;
  background: var(--bg-tile);
  box-shadow: var(--shadow-lg);
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
`;

/* The foot of a schedule card: drag it down to stretch the card, up to shorten it */
const StretchGrip = styled.span`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 10px;
  cursor: ns-resize;
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 3px;
    width: 28px;
    height: 3px;
    margin-left: -14px;
    border-radius: 2px;
    background: var(--text-muted);
    opacity: 0;
    transition: opacity 120ms;
  }
  button:hover > &::after, button:focus-visible > &::after, button[data-dragging='true'] > &::after { opacity: 0.6; }
`;

/* A dose or bill marker in the gutter: just the icon, no circle — amber while something is
   still due, the accent once it's all taken, quiet grey on a day ahead */
const Marker = styled.button<{ $due: boolean; $ahead?: boolean }>`
  position: absolute;
  left: 60px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: ${({ $due, $ahead }) => ($ahead ? 'var(--text-muted)' : $due ? 'var(--chart-amber)' : 'var(--color-accent)')};
  &:hover { background: var(--bg-hover); }
  transform: translateY(-50%);
  cursor: pointer;
  z-index: 2;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Now, on today: a coral line with a dot */
const NowLine = styled.div`
  position: absolute;
  left: 60px;
  right: 0;
  height: 2px;
  background: var(--mood-1);
  z-index: 3;
  pointer-events: none;
  &::before { content: ''; position: absolute; left: -5px; top: -4px; width: 10px; height: 10px; border-radius: 50%; background: var(--mood-1); }
`;

/* Opens / folds the schedule's early hours (before 7 AM) */
/* Full width, with a hairline across the schedule above it */
const EveningBtn = styled.button`
  display: flex;
  width: 100%;
  align-items: center;
  gap: 4px;
  margin-top: 14px;
  padding: 14px 0 0;
  border: none;
  border-top: 1px solid var(--border-subtle);
  text-align: left;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--color-accent-link); }
`;

/* A hairline above it */
const LaterNote = styled.p`
  margin: 28px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

const ItemRow = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 17px 0;
  & + & { border-top: 1px solid var(--border-subtle); }
  font-family: var(--font-sans);
  /* The tick is as tall as the title's first line, so the two line up at the top */
  & > label { flex: none; height: 18px; }
`;

const ItemText = styled.button<{ $done?: boolean }>`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px; /* room between the title and its Due line */
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 18px; /* the tick's height: the title's first line sits level with it */
  color: ${({ $done }) => ($done ? 'var(--text-tertiary)' : 'var(--text-secondary)')};
  text-decoration: ${({ $done }) => ($done ? 'line-through' : 'none')};
  cursor: pointer;
  small { font-size: 13px; line-height: 1.35; color: var(--text-muted); text-decoration: none; }
  &:hover { color: var(--text-primary); }
`;


const Muted = styled.p`
  margin: 14px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* "4 tasks with no day yet", the list opening in place to show them all */
/* The tasks with no day: a widget card's section (the dashboard draws the card round it) — its title
   row, then the count, the list and Show all. A task dragged over it gets a dashed accent outline */
const NoDay = styled.section`
  border-radius: 10px;
  outline: 1px dashed transparent;
  outline-offset: 10px;
  transition: outline-color 120ms, background 120ms;
  &[data-over] { outline-color: var(--color-accent); background: color-mix(in srgb, var(--color-accent) 6%, transparent); }
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-secondary);
  /* The title row: like every widget's (the card styles its h2) */
  > .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--border-subtle); }
  > .head h2 { margin: 0; }
  > .count { margin: 0; font-size: 15px; color: var(--text-secondary); }
  /* Show all / Show fewer: under a hairline */
  > button { display: block; width: 100%; margin-top: 18px; padding: 14px 0 0; border: none; border-top: 1px solid var(--border-default); background: none; font: inherit; font-size: 15px; text-align: left; color: var(--color-accent-link); cursor: pointer; }
  > button:hover { text-decoration: underline; }
  ul { list-style: none; margin: 0 0 4px; padding: 0; }
  li { display: flex; align-items: center; gap: 10px; padding: 9px 0; font-size: 15px; }
  li + li { border-top: 1px solid var(--border-subtle); }
  li .name { flex: 1; min-width: 0; padding: 0; border: none; background: none; font: inherit; color: var(--text-secondary); text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  li .name:hover { color: var(--text-primary); }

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
  html[data-theme='light'] & { background: var(--bg-tile); --border-subtle: #d6dfe8; }
  /* Light, the Medications list only: near-white, its row lines lighter */
  html[data-theme='light'] &[data-meds] { background: #fcfdff; --border-subtle: #dee5ec; }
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

/** Is the point over the list of tasks with no day (where a task dropped leaves its day)? */
function overUnscheduleList(x: number, y: number): boolean {
  const r = document.querySelector('[data-unschedule-drop]')?.getBoundingClientRect();
  return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/* ── The panel ── */

/** The unfinished tasks with no day — ideas from the backlog last, newest first within each — as a
 *  card of its own on the dashboard (the first eight, Show all N for the rest). A card dragged here
 *  from the week's board leaves its day (`data-unschedule-drop`) */
export function NoDayTasks() {
  const openInJournal = useOpenInJournal();
  const { tasks } = usePlanData();
  const [all, setAll] = useState(false);
  const list = useMemo(() => tasks.map(t => ({ ...t, ...plannerFacts(t.id, t.fields, t.created) }))
    .filter(t => !t.done && !t.scheduled)
    .sort((x, y) => Number(x.backlog) - Number(y.backlog) || y.created - x.created), [tasks]);
  const SHOWN = 8;
  return (
    <NoDay aria-label="Tasks with no day" data-unschedule-drop="">
      <div className="head"><h2>Tasks with no day</h2></div>
      {list.length === 0 && <p className="count">No tasks without a day</p>}
      {list.length > 0 && <ul>
        {(all ? list : list.slice(0, SHOWN)).map(t => (
          <li key={t.id}><button type="button" className="name" onClick={() => openInJournal(t.id)}>{t.title}</button></li>
        ))}
      </ul>}
      {list.length > SHOWN && (
        <button type="button" aria-expanded={all} onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>
      )}
    </NoDay>
  );
}

export function DayGlance({ side, widgets, weather, financeOn, medsOn, exerciseOn }: {
  /** The right column: the dashboard's cards there (Priorities, Wins… — dragged in and out), handed
   *  the tasks-with-no-day list to place among them (null when there are none) */
  /** A column drawn beside the agenda (the tasks with no day handed to it). Left out on the dashboard,
   *  where the agenda is a card like the others and the tasks with no day are `NoDayTasks` */
  side?: (noDay: ReactNode) => ReactNode;
  /** The dashboard's draggable widgets, under Your Agenda */
  widgets?: ReactNode;
  /** Today's weather at home ("56° and cloudy in Portland"), shown after today's date */
  weather?: string;
  financeOn: boolean;
  medsOn: boolean;
  exerciseOn: boolean;
}) {
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const saveFields = useSaveFields();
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
  // A schedule card carried over the tasks-with-no-day list (shown under the pointer)
  const [offTo, setOffTo] = useState<{ title: string; x: number; y: number } | null>(null);
  // The tasks with no day: the first few, or all of them once opened
  const [noDayAll, setNoDayAll] = useState(false);
  const [morningOpen, setMorningOpen] = useState(readMorningOpen);
  const toggleMorning = () => setMorningOpen(v => {
    try { localStorage.setItem(MORNING_KEY, v ? '0' : '1'); } catch { /* per browser only */ }
    return !v;
  });
  /* Schedule cards: drag one to another time, or its foot to stretch / shorten it */
  const [drag, setDrag] = useState<{ key: string; start: number; end: number; mode: 'move' | 'end'; dy: number } | null>(null);
  // The schedule's scale and the cards' places as drawn: kept fresh each render and frozen when a
  // drag starts, so a card dropped on another takes that card's time
  // A card's `left` / `right` are fractions of the cards' lane (overlapping cards sit side by side)
  type Scale = { yAt: (mins: number) => number; minutesAt: (y: number) => number; cards: { key: string; top: number; bottom: number; left: number; right: number; start: number }[] };
  const scaleRef = useRef<Scale | null>(null);
  // The cards' lane (the schedule's cards are placed inside it)
  const blocksRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ b: Block; mode: 'move' | 'end'; y0: number; moved: boolean; start: number; end: number; scale: Scale | null } | null>(null);
  const onCardDown = (b: Block, mode: 'move' | 'end', e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    dragRef.current = { b, mode, y0: e.clientY, moved: false, start: b.start, end: b.end, scale: scaleRef.current };
  };
  const onCardMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dy) < 4) return;
    d.moved = true;
    // A task carried over the list of tasks with no day: let go there and it leaves its day
    const off = d.mode === 'move' && d.b.kind === 'task' && overUnscheduleList(e.clientX, e.clientY);
    setOffTo(off ? { title: d.b.title, x: e.clientX, y: e.clientY } : null);
    if (off) return;
    const len = d.b.end - d.b.start;
    // Five minutes at a time, moved or stretched, as in the Planner
    const step = 5;
    // Where the pointer now is on the schedule as drawn (the hours as tall as they show), as a time
    // Moved: the time where the card's top now is on the schedule as drawn; stretched: the time where
    // its end now is
    const me = d.scale?.cards.find(c => c.key === d.b.key);
    const at = (mins: number) => {
      if (!d.scale || !me) return mins + (dy / HOUR_PX) * 60;
      return mins === d.b.start ? d.scale.minutesAt(me.top + dy) : d.scale.minutesAt(d.scale.yAt(d.b.end) + dy);
    };
    const snap = (m: number) => Math.round(m / step) * step;
    if (d.mode === 'move') {
      // Over another card (or anywhere on a stack sharing a time): that card's time, so it joins them
      const onCard = cardTimeAt(d.scale, e.clientX, e.clientY, d.b.key);
      d.start = onCard ?? Math.max(0, Math.min(24 * 60 - len, snap(at(d.b.start))));
      d.end = d.start + len;
    } else {
      d.start = d.b.start;
      d.end = Math.max(d.b.start + step, Math.min(d.b.kind === 'task' ? d.b.start + 12 * 60 : 24 * 60, snap(at(d.b.end))));
    }
    setDrag({ key: d.b.key, start: d.start, end: d.end, mode: d.mode, dy });
  };
  const onCardUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    setOffTo(null);
    if (!d) return;
    if (d.moved && d.mode === 'move' && d.b.kind === 'task' && e.type !== 'pointercancel' && overUnscheduleList(e.clientX, e.clientY)) {
      unscheduleTask(d.b.id);
      return;
    }
    if (!d.moved) { if (d.mode === 'move') openInJournal(d.b.id); return; }
    saveCardTimes(d.b, d.mode, d.start, d.end);
  };
  // Where a moved or stretched card is saved (a drag, or the arrow keys)
  const saveCardTimes = (b: Block, mode: 'move' | 'end', start: number, end: number) => {
    if (start === b.start && end === b.end) return;
    const failed = () => showFlash('Couldn’t save that time, so it’s back where it was. Try again.');
    if (b.kind === 'task') {
      const t = dayTasks.find(x => x.id === b.id);
      if (!t) return;
      const fields = mode === 'move'
        ? startPatch(t.fields, start)
        : lengthPatch(t.fields, (end - start) / 60);
      void saveFields(t.entry, fields).then(ok => { if (!ok) failed(); });
      return;
    }
    const entry = entries.find(x => x.id === b.id);
    if (!entry) return;
    const cf = ((entry.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown>) ?? {};
    void saveFields(entry, { ...cf, startTime: hhmm(start), endTime: hhmm(Math.min(end, 24 * 60 - 1)) }).then(ok => { if (!ok) failed(); });
  };
  // A focused card: ArrowUp / ArrowDown move it 5 minutes earlier / later, as a drag does
  const onCardKey = (b: Block, e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    // One step, one save a press: a held key repeats thirty times a second, each a save of its own
    if (e.repeat) return;
    const len = b.end - b.start;
    const start = Math.max(0, Math.min(24 * 60 - len, b.start + (e.key === 'ArrowUp' ? -5 : 5)));
    saveCardTimes(b, 'move', start, start + len);
  };
  const day = picked ?? today;
  const isToday = day === today;
  // Monday to Sunday, the week holding the chosen day
  const monday = addDays(day, -((dow(day) + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));

  /* The date strip: about four months back and eight ahead of today (wider if the chosen day is
     further out), scrolled sideways; it opens on the chosen day's week */
  // Anchored to today, so picking a day never shifts the days under the scroll; it reaches
  // further only for a day beyond that range
  const earliest = addDays(today, -120);
  const from = day < earliest ? day : earliest;
  const stripStart = addDays(from, -((dow(from) + 6) % 7));
  const latest = addDays(today, 240);
  const stripEnd = day > latest ? day : latest;
  const stripDays = useMemo(() => {
    const end = stripEnd;
    const out: string[] = [];
    for (let d = stripStart; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }, [stripStart, stripEnd]);
  const stripRef = useRef<HTMLDivElement>(null);
  const [firstInView, setFirstInView] = useState(0);
  // A day's step along the strip, measured exactly (cells are fractional widths)
  const cellWidth = () => {
    const kids = stripRef.current?.children;
    if (!kids || kids.length < 2) return 0;
    return (kids[1] as HTMLElement).getBoundingClientRect().left - (kids[0] as HTMLElement).getBoundingClientRect().left;
  };
  const onStripScroll = () => {
    const w = cellWidth();
    if (w) setFirstInView(Math.round((stripRef.current?.scrollLeft ?? 0) / w));
  };
  // ‹ › beside the date: a day back or ahead (a week in Week)
  const stepDay = (n: number) => {
    const next = addDays(day, n * (mode === 'week' ? 7 : 1));
    setPicked(next === today ? null : next);
  };
  // Today (the tab): the date strip scrolls back so the current day is first in view
  const showToday = () => {
    const i = stripDays.indexOf(today);
    const w = cellWidth();
    if (i >= 0 && w) stripRef.current?.scrollTo({ left: i * w, behavior: 'smooth' });
  };
  const stripBy = (n: number) => {
    const w = cellWidth();
    stripRef.current?.scrollBy({ left: n * w, behavior: 'smooth' });
  };
  // Opening (and when the chosen day is set from elsewhere): its week at the left. Picking a day
  // in view doesn't move the strip
  const shownWeek = useRef('');
  // If the strip ever reaches further back (a day before its start), keep the same days in view
  const startRef = useRef(stripStart);
  useLayoutEffect(() => {
    const el = stripRef.current;
    const w = cellWidth();
    if (!el || !w) return;
    const i = stripDays.indexOf(day);
    const visible = i >= firstInView && i < firstInView + 7;
    if (shownWeek.current && visible) return;
    const at = stripDays.indexOf(monday);
    if (at >= 0) { el.scrollLeft = at * w; setFirstInView(at); }
    shownWeek.current = monday;
    startRef.current = stripStart; // placed against the strip as it is now
  }, [day]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = stripRef.current;
    const w = cellWidth();
    if (el && w && startRef.current !== stripStart) {
      const added = Math.round((new Date(`${startRef.current}T12:00:00`).getTime() - new Date(`${stripStart}T12:00:00`).getTime()) / 86_400_000);
      el.scrollLeft += added * w;
    }
    startRef.current = stripStart;
  }, [stripStart]); // eslint-disable-line react-hooks/exhaustive-deps
  const inView = stripDays.slice(firstInView, firstInView + 7);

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
    const names = new Map(allTopics.map(t => [t.id, t.name]));
    for (const e of entries) {
      const meta = e.metadata as Record<string, unknown> | undefined;
      const name = names.get(meta?._taxonomyId as number);
      if (!isEventTopic(name)) continue;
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

  /* The chosen day's timeline: events and meetings at their times, tasks in the free time around them */
  const dayEvents = eventsByDay.get(day) ?? [];
  const timedEvents = dayEvents.filter(ev => ev.start !== undefined);
  const allDay = dayEvents.filter(ev => ev.start === undefined);
  // The day's holidays (when Holidays is on in Settings → Features), first among the all-day items
  const holidaysOn = useEntriesStore(s => s.featureFlags.holidaysEnabled !== false);
  const dayHolidays = useMemo(() => (holidaysOn ? holidaysBetween(day, day).get(day) ?? [] : []), [day, holidaysOn]);
  const dayTasks = byDay.get(day) ?? [];
  const dayStart = morningOpen ? DAY_START : MORNING;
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
  const dayEnd = DAY_END;
  const morningCount = blocks.filter(b => b.start < MORNING).length;
  const shownBlocks = blocks.filter(b => b.start < dayEnd && b.end > dayStart);
  const hours: number[] = [];
  for (let h = dayStart / 60; h <= dayEnd / 60; h++) hours.push(h);
  /* One fixed scale, like the Planner's: an hour is 84px all day, so a card is exactly as tall as
     its time (down to MIN_CARD) and empty time stays empty. What overlaps sits side by side and
     shares the width (overlapColumns, shared with the Planner); a short card counts as long as
     it's drawn, so two short ones a few minutes apart don't sit on top of each other. */
  const CARD_GAP = 24; // 12px above and below each card
  const yAt = (mins: number) => ((Math.max(dayStart, Math.min(dayEnd, mins)) - dayStart) / 60) * HOUR_PX;
  // The other way: the time at a height on the schedule (for a card moved or a task dropped there)
  const minutesAt = (y: number) => Math.max(dayStart, Math.min(dayEnd, dayStart + (y / HOUR_PX) * 60));
  const minMins = ((MIN_CARD + CARD_GAP) / HOUR_PX) * 60;
  const columns = overlapColumns(shownBlocks.map(b => ({ key: b.key, start: b.start, end: b.end })), minMins);
  // Drawn in time order (what overlaps sits side by side, but a dragged card still rides over the rest)
  const layer = new Map([...shownBlocks].sort((a, c) => a.start - c.start || a.title.localeCompare(c.title)).map((b, i) => [b.key, 1 + i * 2]));
  const slot = new Map<string, { top: number; height: number; col: number; cols: number }>();
  for (const b of shownBlocks) {
    const top = yAt(b.start);
    slot.set(b.key, { top, height: Math.max(MIN_CARD + CARD_GAP, yAt(b.end) - top), ...(columns.get(b.key) ?? { col: 0, cols: 1 }) });
  }

  // While nothing is being dragged, the scale as drawn (a drag keeps the one it started with)
  // (the cards' places too: dropped on a card — or anywhere on a stack sharing a time — a card takes
  // that card's time, so any number can share one, e.g. five 1-hour events at 3 PM)
  if (!dragRef.current) {
    scaleRef.current = {
      yAt, minutesAt,
      cards: shownBlocks.map(b => {
        const sl = slot.get(b.key) ?? { top: yAt(b.start), height: yAt(b.end) - yAt(b.start), col: 0, cols: 1 };
        return { key: b.key, top: sl.top, bottom: sl.top + sl.height, left: sl.col / sl.cols, right: (sl.col + 1) / sl.cols, start: b.start };
      }),
    };
  }
  /** The time of the card under the pointer (client `x`, `y`; not `skip`), if it is on one — inside
   *  the card's height and its column, so a card beside the dragged one doesn't catch it */
  const cardTimeAt = (sc: Scale | null, x: number, y: number, skip?: string): number | undefined => {
    const r = blocksRef.current?.getBoundingClientRect();
    if (!sc || !r || !r.width) return undefined;
    const top = y - r.top;
    const across = (x - r.left) / r.width;
    return sc.cards.find(c => c.key !== skip && top >= c.top && top < c.bottom && across >= c.left && across < c.right)?.start;
  };


  /* Doses as icons at their times (one per time), the later ones as a note under the scale */
  const doseGroups = medsOn ? doses.groups.map(g => ({ ...g, mins: minutesOf(g.time) })).filter(g => g.mins !== undefined) : [];
  const shownDoses = doseGroups.filter(g => g.mins! >= dayStart && g.mins! <= dayEnd);
  const earlyDoses = doseGroups.filter(g => g.mins! < dayStart);
  const laterDoses = doseGroups.filter(g => g.mins! > dayEnd);
  const pendingOf = (g: { doses: ScheduledDose[] }) => (dosesForDay ? g.doses.filter(d => !doses.isTaken(d)) : g.doses);
  /* Bills due that day: one icon at the top of the day */
  const dayBills = financeOn ? billOccurrences(bills, day, day).map(o => o.bill) : [];

  const nowMins = now.getHours() * 60 + now.getMinutes();
  /* Today's list: the day's doses, events and tasks in time order (no "Free time" lines) */
  type DayItem = { key: string; at: number; order: number } & (
    | { kind: 'dose'; time: string; label: string; pending: boolean }
    | { kind: 'block'; block: Block });
  const sortedBlocks = [...blocks].sort((a, c) => a.start - c.start || a.title.localeCompare(c.title));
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

  // Unfinished tasks with no day — ideas from the backlog too (a new task starts there), so any
  // task can be dragged onto the schedule from here
  const noDay = planned.filter(t => !t.done && !t.scheduled).length;

  /* The header's pills: meds taken that day, and the exercise schedule's minutes */
  const medTotal = medsOn ? doses.groups.reduce((n, g) => n + g.doses.length, 0) : 0;
  const medTaken = dosesForDay ? doses.taken : 0;
  const nextDue = isToday && dosesForDay ? doseGroups.find(g => pendingOf(g).length > 0 && g.mins! <= nowMins + 60)?.mins : undefined;
  const moveTotal = exerciseOn ? routines.slots.reduce((n, s) => n + (s.routine.minutes || 0), 0) : 0;
  const moveDone = exerciseOn ? routines.slots.filter(routines.isDone).reduce((n, s) => n + (s.routine.minutes || 0), 0) : 0;

  /* Marks under each day in the week strip: one per thing on it, coloured by kind (up to five) */
  const marksOf = (d: string): Kind[] => [
    ...(eventsByDay.get(d) ?? []).map(ev => ev.kind),
    ...(byDay.get(d) ?? []).map(() => 'task' as const),
  ].slice(0, 5);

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
    // Make sure it shows: a time before 7 AM opens the early hours
    const at = minutesOf(time);
    if (at !== undefined && at < MORNING && !morningOpen) toggleMorning();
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
  const hoursRef = useRef<HTMLDivElement>(null);
  const [carry, setCarry] = useState<{ id: number; title: string; x: number; y: number; at: number | null } | null>(null);
  const timeAtPoint = (x: number, y: number): number | null => {
    const r = hoursRef.current?.getBoundingClientRect();
    if (!r || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    // Over a card (or a stack sharing a time): that card's time, so any number can share one
    const onCard = cardTimeAt(scaleRef.current, x, y);
    if (onCard !== undefined) return onCard;
    // A task dropped on the schedule lands to the nearest five minutes, as in the Planner
    return Math.min(23 * 60 + 55, Math.round(minutesAt(y - r.top - 7) / 5) * 5);
  };
  const onCarryDown = (t: { id: number; title: string }, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setCarry({ id: t.id, title: t.title, x: e.clientX, y: e.clientY, at: timeAtPoint(e.clientX, e.clientY) });
  };
  const onCarryMove = (e: React.PointerEvent) => {
    if (!carry) return;
    setCarry({ ...carry, x: e.clientX, y: e.clientY, at: timeAtPoint(e.clientX, e.clientY) });
  };
  const onCarryUp = (e: React.PointerEvent) => {
    const c = carry;
    setCarry(null);
    if (!c) return;
    const at = e.type === 'pointercancel' ? null : timeAtPoint(e.clientX, e.clientY);
    if (at === null) return;
    void planAt(c.id, at);
  };
  // Put a task on this day's schedule at a time (the drop, or the keyboard's next quarter hour)
  const planAt = async (id: number, at: number) => {
    const t = tasks.find(x => x.id === id);
    if (!t) return false;
    // Its length (`scheduledHours`, else its estimate) goes with it
    const fields: Record<string, unknown> = startPatch(dayPatch(t.fields, day), at);
    // An idea from the backlog becomes a planned task once it's on the schedule
    if (t.fields.isBacklog) Object.assign(fields, taskFieldsForStatus('todo'));
    const ok = await saveFields(t.entry, fields);
    if (!ok) showFlash('Couldn’t put that task on the schedule. Try again.');
    return ok;
  };
  // The keyboard's stand-in for a drag: today the next quarter hour, another day 9 AM (as Schedule's + does)
  const keyAt = isToday ? Math.min(23 * 60 + 45, Math.ceil((nowMins + 1) / 15) * 15) : 9 * 60;
  const planFromKeys = async (t: { id: number; title: string }) => {
    if (keyAt < MORNING && !morningOpen) toggleMorning();
    if (await planAt(t.id, keyAt)) showFlash(`Planned “${t.title}” for ${clock(keyAt)} ${dayWord}.`);
  };
  const carryProps = (t: { id: number; title: string }) => ({
    type: 'button' as const,
    'aria-label': `Drag “${t.title}” onto the schedule, or press Enter to plan it for ${clock(keyAt)}`,
    title: 'Drag onto the schedule',
    // A click with no pointer behind it (Enter, Space, a screen reader) plans it at once
    onClick: (e: React.MouseEvent) => { if (e.detail === 0) void planFromKeys(t); },
    onPointerDown: (e: React.PointerEvent) => onCarryDown(t, e),
    onPointerMove: onCarryMove,
    onPointerUp: onCarryUp,
    onPointerCancel: onCarryUp,
  });
  // The tasks with no day yet, listed so they can be dragged on (a few; the Planner has the rest)
  // Ideas last, newest first within each
  const noDayTasks = planned.filter(t => !t.done && !t.scheduled).sort((x, y) => Number(x.backlog) - Number(y.backlog) || y.created - x.created);
  const NO_DAY_SHOWN = 8;
  const tick = (t: typeof tasks[number]) =>
    void saveFields(t.entry, { ...t.fields, isCompleted: !t.fields.isCompleted, isInProgress: false, isInReview: false }).then(ok => {
      if (!ok) showFlash('Couldn’t save that task. Try again.');
    });

  // Off its day: back to the tasks with no day (its time and part of the day go too, or its deadline
  // would put it straight back), as dropping it on the Planner's Unscheduled does
  const unscheduleTask = (id: number) => {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    void saveFields(t.entry, { ...t.fields, scheduledDate: '', scheduledPart: '', scheduledPartEnd: '', scheduledTime: '' }).then(ok => {
      if (!ok) showFlash('Couldn’t take that task off its day. Try again.');
    });
  };

  const dayWord = isToday ? 'today' : `on ${WEEK_NAMES[dow(day)]}`;
  const [, mm, dd] = day.split('-').map(Number);
  // The picked day in full, under the title (the title no longer names it)
  const dateLine = new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const height = yAt(dayEnd);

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

  // Alone (the dashboard's card), or two thirds beside a column
  const Wrap = side ? Split : Alone;
  return (
    <>
    <Wrap>
    <Panel aria-label="Day at a glance">
      {/* Alone (a dashboard card): room at the title row's right for the card's grip in the corner */}
      <Head style={side ? undefined : { paddingRight: 30 }}>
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
                aria-label={medTotal > 0 ? `Medications: ${medTaken} of ${medTotal} taken` : 'Medications as needed'}>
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
            <AddTask type="button" aria-label={`Add a task to ${isToday ? 'today' : `${WEEK_NAMES[dow(day)]} ${mm}/${dd}`}`} aria-expanded={adding}
              onClick={openAdd}>
              <Icon name={adding ? 'x' : 'plus'} size={18} strokeWidth={2} />{adding ? 'Cancel' : 'Add task'}
            </AddTask>
          </DateTools>
        </DateNav>
      </Head>


      <Body>
        {/* The schedule */}
        <section aria-label="Schedule">
          {/* The Day view's row: the bills due that day as one icon, over its hairline */}
          {mode === 'day' && (
            <SubHead style={{ marginBottom: 14 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {dayBills.length > 0 && (
                  <Marker as="button" type="button" $due style={{ position: 'relative', left: 0, transform: 'none' }}
                    aria-label={`${dayBills.length} bill${dayBills.length === 1 ? '' : 's'} due`} title="Bills due"
                    onClick={e => openFrom('bill', e)}>
                    <MaterialIcon $size={16} aria-hidden="true">receipt_long</MaterialIcon>
                  </Marker>
                )}
              </span>
            </SubHead>
          )}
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
            <DayList aria-label={isToday ? 'Today' : 'The day'}>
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
              ) : (
                <li key={it.key} data-dot="" data-card="">
                  <button type="button" className="card" data-done={it.block.done ? '' : undefined} data-blocked={it.block.blocked ? '' : undefined}
                    title={it.block.blocked ? `Blocked by ${it.block.blocked}` : undefined} onClick={() => openInJournal(it.block.id)}>
                    <small>{clock(it.block.start)} – {clock(it.block.end)}{it.block.blocked ? ' · Blocked' : ''}</small>
                    <span>{it.block.title}</span>
                  </button>
                  {it.block.kind === 'task' && (
                    <button type="button" className="tick" role="checkbox" aria-checked={!!it.block.done}
                      aria-label={it.block.done ? `Mark “${it.block.title}” not done` : `Mark “${it.block.title}” done`}
                      onClick={() => { const t = tasks.find(x => x.id === it.block.id); if (t) tick(t); }}>
                      <TickMark checked={!!it.block.done} size={18} />
                    </button>
                  )}
                </li>
              ))}
              {dayHolidays.length + allDay.length + dayBills.length + dayItems.length === 0 && (
                <li><p className="none">Nothing planned {isToday ? 'today' : 'this day'}. Use + to add a task.</p></li>
              )}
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
          ) : mode !== 'day' ? (
            <AgendaBoard mode={mode} day={day} onPickDay={d => { setPicked(d === today ? null : d); setMode('today'); }}
              onStep={dir => setPicked(addDays(day, dir * (mode === 'week' ? 7 : 4)))} />
          ) : (
          <Timeline>
            {allDay.length + dayHolidays.length > 0 && (
              <AllDayRow>
                {dayHolidays.map(h => (
                  <AllDayTile as="div" key={`h${h.name}`} data-holiday="">{h.name} · {h.federal ? 'Federal holiday' : 'Holiday'}</AllDayTile>
                ))}
                {allDay.map(ev => (
                  <AllDayTile key={`a${ev.id}`} type="button" onClick={() => openInJournal(ev.id)}>All day · {ev.title}</AllDayTile>
                ))}
              </AllDayRow>
            )}
            <EveningBtn type="button" aria-expanded={morningOpen} onClick={toggleMorning}
              style={{ margin: '0 0 22px', padding: '0 0 14px', borderTop: 'none', borderBottom: '1px solid var(--border-subtle)' }}>
              {morningOpen ? 'Hide before 7 AM' : `Show before 7 AM${morningCount + earlyDoses.length ? ` · ${morningCount + earlyDoses.length} ${morningCount + earlyDoses.length === 1 ? 'item' : 'items'}` : ''}`}
              <Icon name={morningOpen ? 'chevron-down' : 'chevron-up'} size={16} strokeWidth={1.8} aria-hidden="true" />
            </EveningBtn>
            <Hours ref={hoursRef} style={{ height: height + 14, paddingTop: 7 }}>
              {hours.map(h => {
                const top = yAt(h * 60) + 7;
                return (
                  <div key={h}>
                    <HourName style={{ top }}>{hourName(h)}</HourName>
                    <HourLine style={{ top }} />
                  </div>
                );
              })}
              {shownDoses.map((g, i) => {
                const pending = pendingOf(g).length > 0;
                // One close above it (under 28px apart) pushes this one to the right
                let shift = 0;
                for (let k = i - 1; k >= 0 && yAt(g.mins!) - yAt(shownDoses[k].mins!) < 28; k--) shift++;
                return (
                  <Marker key={g.time} type="button" $due={dosesForDay && pending} $ahead={!dosesForDay}
                    style={{ top: yAt(g.mins!) + 7, left: 'auto', right: 4 + (shift % 2) * 28 }}
                    aria-label={`Medications at ${clock(g.mins!)}${dosesForDay ? (pending ? ', due' : ', taken') : ''}`}
                    onClick={e => openFrom('dose', e, g.time)}>
                    <MaterialIcon $size={22} aria-hidden="true">health_and_safety</MaterialIcon>
                  </Marker>
                );
              })}
              {isToday && nowMins >= dayStart && nowMins <= dayEnd && <NowLine style={{ top: yAt(nowMins) + 6 }} aria-hidden="true" />}
              {carry?.at != null && (
                <DropLine style={{ top: yAt(carry.at) + 7 }} aria-hidden="true"><span>{clock(carry.at)}</span></DropLine>
              )}
              <Blocks ref={blocksRef} style={{ top: 7 }}>
                {shownBlocks.map(b => {
                  // While dragged: where it would go (on its own time); else its slot
                  const moving = drag?.key === b.key;
                  const s0 = moving ? drag!.start : b.start;
                  const e0 = moving ? drag!.end : b.end;
                  // While dragged it keeps its own size and place in a stack (several cards sharing a time
                  // share that stretch) and follows the pointer: moved by how far its start moved on the
                  // schedule as drawn, stretched by how far its end moved — never redrawn across the whole span
                  const own = slot.get(b.key) ?? { top: yAt(b.start), height: yAt(b.end) - yAt(b.start), col: 0, cols: 1 };
                  // Its column among what it overlaps, 4px in from either side of it
                  const across = { left: `calc(${(own.col * 100) / own.cols}% + ${own.col ? 4 : 0}px)`, width: `calc(${100 / own.cols}% - ${own.cols > 1 ? 4 : 0}px)` };
                  // Moved: it rides with the pointer (its words show the time it will land at), so it never
                  // sticks while crossing a stack of cards sharing one time
                  const place = !moving ? own
                    : drag!.mode === 'move' ? { ...own, top: own.top + drag!.dy }
                    : { top: own.top, height: Math.max(MIN_CARD + CARD_GAP, yAt(e0) - own.top) };
                  const cardTop = place.top + CARD_GAP / 2;
                  const task = b.kind === 'task' ? dayTasks.find(x => x.id === b.id) : undefined;
                  return (
                    <Fragment key={b.key}>
                    {task && (
                      // Its tick, to the left of the title: level with the title's first line
                      <CardTick type="button" style={{ top: cardTop + 5, left: `calc(${across.left} + 6px)`, zIndex: (layer.get(b.key) ?? 1) + 1 }} role="checkbox" aria-checked={!!b.done}
                        aria-label={b.done ? `Mark “${b.title}” not done` : `Mark “${b.title}” done`}
                        onClick={() => tick(task)}>
                        <TickMark checked={!!b.done} size={18} />
                      </CardTick>
                    )}
                    <BlockBtn type="button" $kind={b.kind} data-dragging={drag?.key === b.key} data-task={!!task} data-done={!!b.done} data-blocked={b.blocked ? '' : undefined}
                      style={{
                        // A little room above and below each card inside its time
                        top: cardTop, height: Math.max(MIN_CARD, place.height - CARD_GAP),
                        zIndex: moving ? 1000 : layer.get(b.key),
                        ...across,
                      }}
                      onPointerDown={e => onCardDown(b, 'move', e)} onPointerMove={onCardMove} onPointerUp={onCardUp} onPointerCancel={onCardUp}
                      // The keyboard's Enter / Space (no pointer) opens it
                      onClick={e => { if (e.detail === 0) openInJournal(b.id); }}
                      onKeyDown={e => onCardKey(b, e)}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      title={`${b.title} · ${KIND_NAME[b.kind]} — drag to move, drag its foot to stretch`}>
                      {/* The card's words: as many as its time has room for (its title is its tooltip) */}
                      <span className="body">
                        <span className="title">{b.title}</span>{b.blocked && <BlockedTag by={b.blocked} compact={place.height - CARD_GAP < 64} />}{moving ? <small>{`${clock(s0)} – ${clock(e0)}`}</small> : b.note && <small>{b.note}</small>}
                      </span>
                      <StretchGrip aria-hidden="true" onPointerDown={e => onCardDown(b, 'end', e)} />
                    </BlockBtn>
                    </Fragment>
                  );
                })}
              </Blocks>
            </Hours>
            {laterDoses.length > 0 && (
              <LaterNote>Later · {laterDoses.map(g => `dose at ${clock(g.mins!)}`).join(', ')}</LaterNote>
            )}
          </Timeline>
          )}
        </section>

      </Body>

      {offTo && createPortal(
        <Ghost style={{ left: offTo.x + 14, top: offTo.y + 10 }} aria-hidden="true">{offTo.title}</Ghost>,
        document.body,
      )}
      {carry && createPortal(
        <Ghost style={{ left: carry.x + 14, top: carry.y + 10 }} aria-hidden="true">{carry.title}</Ghost>,
        document.body,
      )}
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
    {/* Beside it, out of its card: the dashboard's own cards (Habits, Progress, the tasks with no day…) */}
        {side && <Col>
          {side(
            // Always there: a task dragged here from the schedule (or the 4-day / week board) leaves its day
            <NoDay aria-label="Tasks with no day" data-unschedule-drop="" data-over={offTo ? '' : undefined}>
              <div className="head"><h2>Tasks with no day</h2></div>
              {noDay === 0 && <p className="count">No tasks without a day</p>}
              {noDay > 0 && <ul>
                {(noDayAll ? noDayTasks : noDayTasks.slice(0, NO_DAY_SHOWN)).map(t => (
                  <li key={t.id}>
                    {mode === 'day' && <DragGrip {...carryProps(t)}><Icon name="grip" size={16} strokeWidth={2.6} /></DragGrip>}
                    <button type="button" className="name" onClick={() => openInJournal(t.id)}>{t.title}</button>
                  </li>
                ))}
              </ul>}
              {noDay > NO_DAY_SHOWN && (
                <button type="button" aria-expanded={noDayAll} onClick={() => setNoDayAll(v => !v)}>
                  {noDayAll ? 'Show fewer' : `Show all ${noDay}`}
                </button>
              )}
            </NoDay>
          )}
        </Col>}
    </Wrap>
    {widgets && <Widgets>{widgets}</Widgets>}
    </>
  );
}

/* ── Four days or the week: the Planner's own board ── */

/** Four days from the chosen one, or its week (Sun–Sat), as the Planner shows them: tasks dragged
 *  between days, up and down within one, to a time, or to and from Unscheduled (folded to its
 *  strip until opened, per browser); a lane's name opens that day */
function AgendaBoard({ mode, day, onPickDay, onStep }: {
  mode: 'days' | 'week';
  day: string;
  onPickDay: (day: string) => void;
  onStep: (dir: 1 | -1) => void;
}) {
  const openInJournal = useOpenInJournal();
  const days = useMemo(() => (mode === 'week' ? weekOf(day) : Array.from({ length: 4 }, (_, i) => addDays(day, i))), [mode, day]);
  const { lanes, schedule, toggleDone, resize, addTask } = usePlannerBoard(days);
  return (
    // Room under the Schedule heading before the days begin
    <div style={{ marginTop: 22 }}>
    <PlannerBoard
      lanes={lanes} overdue={NO_CARDS} open={NO_CARDS} hideUnscheduled dropOffTo="[data-unschedule-drop]"
      onOpen={openInJournal} onOpenEvent={openInJournal} onSchedule={schedule} onToggleDone={toggleDone} onResize={resize}
      onAdd={(d, text) => addTask(d, text)}
      onPrev={() => onStep(-1)} onNext={() => onStep(1)}
      onPickDay={onPickDay}
    />
    </div>
  );
}
