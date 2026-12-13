import { describe, it, expect } from 'vitest';
import { dueNote, goalProgress, milestoneProgress, countsTowardProgress, plannedText, shortDay } from './planTable.js';

const TODAY = '2026-11-21';

describe('planTable', () => {
  it('reads a deadline against today', () => {
    expect(dueNote('2026-11-09', TODAY, false)).toEqual({ text: '12 days late', tone: 'late' });
    expect(dueNote('2026-11-20', TODAY, false)).toEqual({ text: '1 day late', tone: 'late' });
    expect(dueNote(TODAY, TODAY, false)).toEqual({ text: 'today', tone: 'soon' });
    expect(dueNote('2026-11-27', TODAY, false)).toEqual({ text: 'in 6 days', tone: 'soon' });
    expect(dueNote('2026-12-01', TODAY, false)).toEqual({ text: 'in 10 days', tone: 'later' });
    expect(dueNote('2026-12-15', TODAY, false)).toEqual({ text: 'in 3 wk', tone: 'later' });
    expect(dueNote('2027-02-28', TODAY, false)).toEqual({ text: 'in 3 mo', tone: 'later' });
    expect(dueNote('2026-11-09', TODAY, true)).toEqual({ text: 'done', tone: 'done' });
  });

  it('names a planned day', () => {
    expect(plannedText(TODAY, TODAY, false)).toEqual({ text: 'Today', today: true });
    expect(plannedText('2026-11-23', TODAY, false).text).toBe('Mon, Nov 23');
    expect(plannedText('2026-11-19', TODAY, true).text).toBe('Nov 19');
    expect(shortDay('2027-01-15', TODAY)).toBe('Jan 15, 2027');
  });

  // A task: done or not, and whether it counts (an idea doesn't), under a milestone or not
  const task = (done: boolean, milestoneId: number | null = null, counts = true) => ({ done, counts, milestoneId });
  const ms = (id: number, done = false, paused = false) => ({ id, done, paused });

  it('counts a goal by its tasks, and 100 once achieved', () => {
    expect(goalProgress(false, [], [task(true), task(false), task(false), task(false)]).percent).toBe(25);
    expect(goalProgress(false, [], []).percent).toBe(0);
    expect(goalProgress(false, [], []).counted).toBe(false);
    expect(goalProgress(true, [], [task(false)]).percent).toBe(100);
  });

  it('leaves ideas out of a goal’s progress — they neither add to the total nor hold it down', () => {
    const p = goalProgress(false, [], [task(true), task(false), task(false, null, false), task(false, null, false)]);
    expect(p.percent).toBe(50);
    expect(p.tasks).toEqual({ done: 1, total: 2 });
  });

  it('counts a closed milestone as done in full, whatever its tasks say', () => {
    // Milestone 1 closed with one of its two tasks open; one open task directly under the goal
    const p = goalProgress(false, [ms(1, true)], [task(true, 1), task(false, 1), task(false)]);
    expect(p.tasks).toEqual({ done: 2, total: 3 });
    expect(p.percent).toBe(67);
  });

  it('counts a milestone with no tasks as one piece of work, done once closed', () => {
    expect(goalProgress(false, [ms(1, true), ms(2)], []).percent).toBe(50);
    expect(goalProgress(false, [ms(1, true), ms(2)], []).tasks).toEqual({ done: 0, total: 0 });
  });

  it('leaves a paused milestone out until it moves again', () => {
    expect(goalProgress(false, [ms(1), ms(2, false, true)], [task(true, 1), task(false, 2)]).percent).toBe(100);
  });

  it('works out a milestone on its own the same way', () => {
    expect(milestoneProgress(false, [task(true), task(false), task(false, null, false)])).toEqual({ done: 1, total: 2, percent: 50 });
    expect(milestoneProgress(true, [task(false), task(false)])).toEqual({ done: 2, total: 2, percent: 100 });
    expect(milestoneProgress(false, [task(false, null, false)])).toBeNull();
    expect(milestoneProgress(true, [])).toEqual({ done: 1, total: 1, percent: 100 });
  });

  it('knows an idea by its status, and a done idea still counts', () => {
    expect(countsTowardProgress({ isBacklog: true })).toBe(false);
    expect(countsTowardProgress({ isBacklog: true, isCompleted: true })).toBe(true);
    expect(countsTowardProgress({})).toBe(true);
  });
});
