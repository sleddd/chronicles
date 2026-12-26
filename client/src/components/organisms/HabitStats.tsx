import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import styled from 'styled-components';
import { StatTile } from '../molecules/StatTile.js';
import { StatCards } from './AppleHealthCard.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import { useHabits } from '../../hooks/useHabits.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { dayTarget, habitTotals, isDueOn, streakWeeks, weekProgress } from '../../utils/habits.js';
import { addDays, weekOf } from '../../utils/planner.js';

/*
 * The Health dashboard's Habits panel: figures only (nothing is ticked here — that's the home
 * dashboard's Habits tab and Planning → Habits). Today, this week, targets met, the longest streak
 * and the last 30 days; then a line a habit with its week and its streak.
 */

const Rows = styled.ul`
  margin: 20px 0 0;
  padding: 0;
  list-style: none;
  font-family: var(--font-sans);
  li { display: grid; grid-template-columns: minmax(0, 1fr) 150px 96px; align-items: center; gap: 16px; padding: 12px 0; border-top: 1px solid var(--border-subtle); font-size: 15px; }
  .name { min-width: 0; color: var(--text-secondary); overflow-wrap: anywhere; }
  .week { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-muted); }
  .week[data-met] { color: var(--color-accent-soft, var(--color-accent)); }
  .bar { height: 4px; border-radius: 2px; background: var(--progress-track, var(--bg-row-hover)); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--color-accent-fill, var(--color-accent)); }
  .streak { font-size: 13px; color: var(--text-muted); text-align: right; white-space: nowrap; }
  @media (max-width: 560px) { li { grid-template-columns: minmax(0, 1fr) 110px; } .streak { display: none; } }
`;

const Empty = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

const HeadLink = styled.span`
  a { font-family: var(--font-sans); font-size: 14px; color: var(--text-muted); text-decoration: none; }
  a:hover { color: var(--color-accent-link); }
  a:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

const weeks = (n: number) => `${n} ${n === 1 ? 'week' : 'weeks'}`;

export function HabitStats() {
  const { habits, count } = useHabits();
  const today = toDateStr(new Date());
  const stats = useMemo(() => {
    const week = weekOf(today);
    const due = habits.filter(habit => isDueOn(habit, today));
    const rows = habits.map(habit => ({ habit, week: weekProgress(habit, week, count), streak: streakWeeks(habit, today, count) }));
    const month = { from: addDays(today, -29), to: today };
    return {
      rows,
      dueToday: due.length,
      doneToday: due.filter(habit => count(habit, today) >= dayTarget(habit)).length,
      weekDone: rows.reduce((sum, row) => sum + Math.min(row.week.done, row.week.target), 0),
      weekTarget: rows.reduce((sum, row) => sum + row.week.target, 0),
      met: rows.filter(row => row.week.met).length,
      best: rows.reduce((longest, row) => Math.max(longest, row.streak), 0),
      month: habits.reduce((sum, habit) => sum + habitTotals(habit, month, today, count).times, 0),
    };
  }, [habits, count, today]);

  return (
    <DashPanel aria-label="Habits">
      <DashPanelHead title="Habits" aside={<HeadLink><Link to="/goals/habits">All habits</Link></HeadLink>} />
      {habits.length === 0 ? <Empty>No habits yet. Add one in Planning and its figures show here.</Empty> : (<>
        <StatCards>
          <StatTile name="Today" value={String(stats.doneToday)} unit={`of ${stats.dueToday} done`}
            progress={stats.dueToday ? stats.doneToday / stats.dueToday : 0} />
          <StatTile name="This week" value={String(stats.weekDone)} unit={`of ${stats.weekTarget} check-ins`}
            progress={stats.weekTarget ? stats.weekDone / stats.weekTarget : 0} />
          <StatTile name="Targets met" caption="this week" value={String(stats.met)} unit={`of ${habits.length} habits`}
            progress={stats.met / habits.length} />
          <StatTile name="Longest streak" value={String(stats.best)} unit={stats.best === 1 ? 'week' : 'weeks'} />
          <StatTile name="Last 30 days" value={stats.month.toLocaleString()} unit={stats.month === 1 ? 'check-in' : 'check-ins'} />
        </StatCards>
        <Rows aria-label="Each habit this week">
          {stats.rows.map(({ habit, week, streak }) => (
            <li key={habit.id}>
              <span className="name">{habit.name}</span>
              <span className="week" data-met={week.met ? '' : undefined}>
                {week.met ? 'Target met' : `${week.done} of ${week.target} this week`}
                <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(1, week.target ? week.done / week.target : 0) * 100}%` }} /></span>
              </span>
              <span className="streak">{streak > 0 ? `${weeks(streak)} in a row` : 'No streak yet'}</span>
            </li>
          ))}
        </Rows>
      </>)}
    </DashPanel>
  );
}
