import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import styled from 'styled-components';
import { StatTile } from '../molecules/StatTile.js';
import { StatCards } from './AppleHealthCard.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { fieldsOf } from '../../utils/entryFields.js';
import { exerciseTypeLabel } from '../../utils/exerciseSummary.js';
import { addDays, weekOf } from '../../utils/planner.js';
import { topicEntries } from '../../utils/topicIndex.js';

/*
 * The Health dashboard's Exercise panel: figures only, from the Exercise entries (ticked from the
 * schedule or logged by hand) — today, this week (Sunday to Saturday) and the last 30 days, then
 * this week by activity. The schedule itself is on the home dashboard's Exercise tab and under
 * Health → Exercise.
 */

const Rows = styled.ul`
  margin: 20px 0 0;
  padding: 0;
  list-style: none;
  font-family: var(--font-sans);
  li { display: flex; justify-content: space-between; gap: 16px; padding: 12px 0; border-top: 1px solid var(--border-subtle); font-size: 15px; }
  li span:first-child { min-width: 0; color: var(--text-secondary); overflow-wrap: anywhere; }
  li span:last-child { flex: none; font-size: 14px; color: var(--text-muted); white-space: nowrap; }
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

/** "45 min", "2 h 05" */
const timeText = (minutes: number) => (minutes < 60 ? `${minutes}` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`);
const timeUnit = (minutes: number) => (minutes < 60 ? 'min' : undefined);

export function ExerciseStats() {
  const topic = useEntriesStore(s => s.allTopics.find(each => each.name.toLowerCase() === 'exercise')?.id);
  const entries = useEntriesStore(s => topicEntries(s.decryptedEntries, topic));
  const today = toDateStr(new Date());

  const stats = useMemo(() => {
    const week = weekOf(today);
    const monthFrom = addDays(today, -29);
    const sum = { today: 0, week: 0, weekSessions: 0, miles: 0, calories: 0, monthSessions: 0 };
    const activeDays = new Set<string>();
    const byActivity = new Map<string, { sessions: number; minutes: number }>();
    for (const entry of entries) {
      const cf = fieldsOf(entry);
      const day = typeof cf.performedDate === 'string' && cf.performedDate ? cf.performedDate : toDateStr(new Date(entry.createdAt));
      if (day > today) continue;
      const minutes = Number(cf.duration) || 0;
      if (day === today) sum.today += minutes;
      if (day >= monthFrom) { sum.monthSessions += 1; activeDays.add(day); }
      if (day < week[0] || day > week[6]) continue;
      sum.week += minutes;
      sum.weekSessions += 1;
      const distance = Number(cf.distance) || 0;
      sum.miles += cf.distanceUnit === 'km' ? distance * 0.621371 : distance;
      sum.calories += Number(cf.calories) || 0;
      const name = exerciseTypeLabel(cf.exerciseType) || 'Exercise';
      const row = byActivity.get(name) ?? { sessions: 0, minutes: 0 };
      row.sessions += 1; row.minutes += minutes;
      byActivity.set(name, row);
    }
    return {
      ...sum, today: Math.round(sum.today), week: Math.round(sum.week), calories: Math.round(sum.calories), activeDays: activeDays.size,
      byActivity: [...byActivity.entries()].sort((a, b) => b[1].minutes - a[1].minutes || a[0].localeCompare(b[0])),
    };
  }, [entries, today]);

  return (
    <DashPanel aria-label="Exercise">
      <DashPanelHead title="Exercise" aside={<HeadLink><Link to="/health/exercise/history">History</Link></HeadLink>} />
      {stats.monthSessions === 0 ? <Empty>No exercise logged in the last 30 days. Sessions you tick or log show here.</Empty> : (<>
        <StatCards>
          <StatTile name="Today" value={timeText(stats.today)} unit={timeUnit(stats.today)} />
          <StatTile name="This week" value={timeText(stats.week)} unit={timeUnit(stats.week)}
            caption={`${stats.weekSessions} ${stats.weekSessions === 1 ? 'session' : 'sessions'}`} />
          <StatTile name="Distance" caption="this week" value={stats.miles > 0 ? String(Math.round(stats.miles * 10) / 10) : '0'} unit="mi" />
          <StatTile name="Calories burned" caption="this week" value={stats.calories.toLocaleString()} unit="kcal" />
          <StatTile name="Last 30 days" value={String(stats.monthSessions)} unit={stats.monthSessions === 1 ? 'session' : 'sessions'}
            caption={`on ${stats.activeDays} ${stats.activeDays === 1 ? 'day' : 'days'}`} />
        </StatCards>
        {stats.byActivity.length > 0 && (
          <Rows aria-label="This week by activity">
            {stats.byActivity.map(([name, row]) => (
              <li key={name}><span>{name}</span><span>{row.sessions} {row.sessions === 1 ? 'session' : 'sessions'} · {timeText(row.minutes)}{row.minutes < 60 ? ' min' : ''}</span></li>
            ))}
          </Rows>
        )}
      </>)}
    </DashPanel>
  );
}
