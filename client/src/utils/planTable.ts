/* The Planning list tables (Goals, Milestones, Tasks): how a date, a
   deadline and a goal's progress read in their columns. Pure. */

import { dayNumber } from './planTimeline.js';
import { taskStatusOf } from '../types/goals.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real YYYY-MM-DD, else '' */
export const dayOrNone = (v: unknown): string => (typeof v === 'string' && DAY.test(v) ? v : '');

/** "Nov 9", with the year only when it isn't this one ("Jan 15, 2028") */
export function shortDay(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}${String(y) === today.slice(0, 4) ? '' : `, ${y}`}`;
}

/** "Mon, Nov 23" */
function weekdayDay(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${shortDay(day, today)}`;
}

/** How a deadline stands: late, soon (within a week), later, or met */
export type DueTone = 'late' | 'soon' | 'later' | 'done';

/**
 * A deadline's note beside its date: "12 days late", "today", "in 6 days",
 * "in 3 wk", "in 2 mo", or "done" once the thing is finished.
 */
export function dueNote(deadline: string, today: string, done: boolean): { text: string; tone: DueTone } {
  if (done) return { text: 'done', tone: 'done' };
  const days = dayNumber(deadline) - dayNumber(today);
  if (days < 0) return { text: `${-days} ${days === -1 ? 'day' : 'days'} late`, tone: 'late' };
  if (days === 0) return { text: 'today', tone: 'soon' };
  if (days === 1) return { text: 'tomorrow', tone: 'soon' };
  const tone: DueTone = days <= 7 ? 'soon' : 'later';
  if (days < 14) return { text: `in ${days} days`, tone };
  if (days < 56) return { text: `in ${Math.round(days / 7)} wk`, tone };
  return { text: `in ${Math.round(days / 30)} mo`, tone };
}

/** The day a task is planned for, as its column reads it: "Today", "Mon, Nov 23", or "Nov 19" once done or past */
export function plannedText(day: string, today: string, done: boolean): { text: string; today: boolean } {
  if (day === today && !done) return { text: 'Today', today: true };
  return { text: done || day < today ? shortDay(day, today) : weekdayDay(day, today), today: false };
}

/** Whether a day falls in the same month as today */
export const sameMonth = (day: string, today: string): boolean => day.slice(0, 7) === today.slice(0, 7);

/** Done of total, and the percentage that goes with it */
export interface Progress { done: number; total: number; percent: number }

const percentOf = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0);

/** A task as progress reads it: done, and whether it counts at all */
export interface ProgressTask { done: boolean; counts: boolean }

/**
 * Whether a task counts toward its milestone's and goal's progress. An idea kept
 * for later (Idea / Backlog) isn't work the goal is waiting on, so it neither
 * adds to the total nor holds the percentage down — unless it was done anyway.
 */
export const countsTowardProgress = (fields: Record<string, unknown>): boolean =>
  taskStatusOf(fields) !== 'backlog';

/** A milestone as progress reads it */
export interface ProgressMilestone { id: number; done: boolean; paused: boolean }

/** Whether a milestone's stored status is Paused (left out of its goal's progress until it moves again) */
export const isPausedMilestone = (fields: Record<string, unknown>): boolean => fields.milestoneStatus === 'paused';

/**
 * A milestone's progress: the tasks under it that count, done of total. A
 * closed (done) milestone is done in full, whatever its tasks say. Null when
 * no task under it counts.
 */
export function milestoneProgress(done: boolean, tasks: ProgressTask[]): Progress | null {
  const counted = tasks.filter(t => t.counts);
  if (!counted.length) return done ? { done: 1, total: 1, percent: 100 } : null;
  const finished = done ? counted.length : counted.filter(t => t.done).length;
  return { done: finished, total: counted.length, percent: percentOf(finished, counted.length) };
}

/**
 * How far a goal has got, 0–100, and its tasks done of total (the "8 / 13"
 * beside it). The work is the goal's tasks that count — directly under it and
 * under its milestones — with every task under a closed milestone counted done,
 * and a milestone with no counting tasks one piece of work of its own (done once
 * closed). Ideas and paused milestones are left out; 100 once the goal is achieved.
 */
export function goalProgress(
  achieved: boolean,
  milestones: ProgressMilestone[],
  tasks: (ProgressTask & { milestoneId: number | null })[],
): { percent: number; counted: boolean; tasks: { done: number; total: number } } {
  const ours = new Map(milestones.map(m => [m.id, m]));
  const direct = tasks.filter(t => t.counts && (t.milestoneId === null || !ours.has(t.milestoneId)));
  let done = direct.filter(t => t.done).length;
  let total = direct.length;
  let taskDone = done;
  let taskTotal = total;
  for (const m of milestones) {
    if (m.paused && !m.done) continue;
    const under = tasks.filter(t => t.milestoneId === m.id);
    const p = milestoneProgress(m.done, under);
    if (!p) { total += 1; continue; }
    done += p.done;
    total += p.total;
    const counted = under.filter(t => t.counts).length;
    if (counted) { taskDone += p.done; taskTotal += p.total; }
  }
  return { percent: achieved ? 100 : percentOf(done, total), counted: total > 0 || achieved, tasks: { done: taskDone, total: taskTotal } };
}
