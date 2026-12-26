import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import styled from 'styled-components';
import { StatTile, StatTileRow } from '../molecules/StatTile.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { exerciseTypeLabel } from '../../utils/exerciseSummary.js';
import {
  FROM_APPLE_HEALTH, appleHealthDays, clockText, minutesText, readAppleHealthDay, summaryHasFigures, waterText, wholeNumber,
  workoutMinutesOf, type AppleHealthDay, type AppleHealthSummary, type AppleWorkout,
} from '../../utils/appleHealthDays.js';
import { dayWord } from '../../utils/appleHealthPage.js';

/* Apple Health's figures as stat cards (the format: utils/appleHealthDays.ts). Read only:
   Apple Health is the source, so nothing here edits a figure; a day's record can be deleted
   like any entry.
   - AppleHealthDayCard: one day's figures (the entry's own card in the editor, the dashboard)
   - AppleHealthToday: the Health dashboard's panel, the latest day synced (none: nothing shows)
   - AppleHealthReportPanel: steps, active energy and workouts for a report's range */

/* The figures across the panel's whole width, each wide enough for its figure on one line. A tile is a
   step up from the panel it sits in (the tile colour: the panel's own would leave it with no box), and
   a long caption ("11:51 PM to 7:26 AM") drops under the name on one line, never wrapping word by word */
export const StatCards = styled(StatTileRow)`
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 14px;
  && > *, html[data-theme] && > * { background: var(--bg-tile); border-color: transparent; box-shadow: none; }
  & > * > span:first-child { flex-wrap: wrap; gap: 2px 12px; }
  & > * > span:first-child > span:last-child { white-space: nowrap; text-align: left; }
  & > * > span:nth-of-type(2) { white-space: nowrap; overflow-wrap: normal; margin-bottom: 4px; }
  @media (max-width: 680px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    & > * > span:nth-of-type(2) { white-space: normal; font-size: 28px; }
  }
`;

const Lines = styled.ul`
  margin: 20px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
  span { color: var(--text-muted); }
`;

const Source = styled.p`
  margin: 14px 0 0;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

/** A workout's name: Chronicles' name for its type, else Apple's own ("Pilates") */
export const workoutLabel = (w: AppleWorkout) => (w.kind !== 'other' && exerciseTypeLabel(w.kind)) || w.name || 'Workout';

/** One day's figures, each a stat card; then workouts, doses and Apple's other figures as lines */
export function AppleHealthDayCard({ day, note = true }: { day: AppleHealthDay; note?: boolean }) {
  const tiles: { name: string; value: string; unit?: string; caption?: string }[] = [];
  if (day.steps) tiles.push({ name: 'Steps', value: wholeNumber(day.steps) });
  if (day.sleepMinutes) {
    tiles.push({
      name: 'Sleep', value: minutesText(day.sleepMinutes),
      caption: day.bedTime && day.wakeTime ? `${clockText(day.bedTime)} to ${clockText(day.wakeTime)}` : undefined,
    });
  }
  if (day.waterMl) tiles.push({ name: 'Water', value: waterText(day.waterMl) });
  if (day.activeEnergyKcal) tiles.push({ name: 'Active energy', value: wholeNumber(day.activeEnergyKcal), unit: 'kcal' });
  const workoutMinutes = workoutMinutesOf(day);
  if (workoutMinutes) tiles.push({ name: 'Workouts', value: minutesText(workoutMinutes), caption: `${day.workouts.length} ${day.workouts.length === 1 ? 'workout' : 'workouts'}` });
  const metricLabels = Object.keys(day.metrics).sort();

  return (
    <div>
      {tiles.length > 0 && (
        <StatCards>
          {tiles.map(t => <StatTile key={t.name} name={t.name} value={t.value} unit={t.unit} caption={t.caption} />)}
        </StatCards>
      )}
      {(day.workouts.length > 0 || day.doses.length > 0 || metricLabels.length > 0) && (
        <Lines>
          {day.workouts.map((w, i) => (
            <li key={`w${i}`}>
              {workoutLabel(w)} <span>· {minutesText(w.minutes)}{w.kcal ? ` · ${wholeNumber(w.kcal)} kcal` : ''}{w.start ? ` · ${clockText(w.start)}` : ''}</span>
            </li>
          ))}
          {day.doses.map((d, i) => (
            <li key={`d${i}`}>
              {d.name}{d.dose ? ` ${d.dose}` : ''} <span>· {d.status}{d.time ? ` ${clockText(d.time)}` : ''}</span>
            </li>
          ))}
          {metricLabels.map(label => <li key={label}>{label} <span>· {day.metrics[label]}</span></li>)}
        </Lines>
      )}
      {note && <Source>From Apple Health. Figures can’t be changed here; delete the entry to remove the day.</Source>}
    </div>
  );
}

/** The editor's view of a day record, from its fields */
export function AppleHealthEntryCard({ fields, entryId }: { fields: Record<string, unknown>; entryId?: number | null }) {
  const day = useMemo(
    () => readAppleHealthDay({ id: entryId ?? 0, metadata: { _widgetType: 'apple-health-day', _customFields: fields } }),
    [fields, entryId],
  );
  if (!day) return null;
  return <AppleHealthDayCard day={day} />;
}

/** How far back the dashboard looks for the latest day synced */
const RECENT_DAYS = 3;

/** The latest Apple Health day within the last few days, or null */
export function useLatestAppleHealthDay(): AppleHealthDay | null {
  const entries = useEntriesStore(s => s.decryptedEntries);
  return useMemo(() => {
    const today = toDateStr(new Date());
    const from = new Date(`${today}T12:00:00`);
    from.setDate(from.getDate() - (RECENT_DAYS - 1));
    const earliest = toDateStr(from);
    const days = [...appleHealthDays(entries).values()].filter(d => d.date >= earliest && d.date <= today);
    return days.sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
  }, [entries]);
}

/* The panel's title as the link to Health → Apple Health: the title's own look, the accent on hover
   (styled through a wrapper, so Link is used only when the panel renders: some tests stand in
   a partial react-router-dom) */
const TitleLink = styled.span`
  a {
    color: inherit;
    text-decoration: none;
    transition: color 120ms;
  }
  a:hover { color: var(--color-accent-link); }
  a:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

/** The Health dashboard's Apple Health panel: the latest day synced; its title opens the Apple Health page */
export function AppleHealthToday({ day }: { day: AppleHealthDay }) {
  const today = toDateStr(new Date());
  return (
    <DashPanel aria-label="Apple Health">
      <DashPanelHead title={<TitleLink><Link to="/health/apple">Apple Health</Link></TitleLink>} aside={dayWord(day.date, today)} />
      <AppleHealthDayCard day={day} note={false} />
    </DashPanel>
  );
}

const ReportSection = styled.section`
  min-width: 0;
`;

const ReportHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 20px;
  margin-bottom: 14px;
  h3 { margin: 0; font-family: var(--font-sans); font-size: 16px; font-weight: 400; color: var(--text-primary); }
  span { font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); }
`;

/** A report's Apple Health figures for its range; nothing when there are none */
export function AppleHealthReportPanel({ summary }: { summary: AppleHealthSummary }) {
  if (!summaryHasFigures(summary)) return null;
  const { steps, activeEnergyKcal, workouts } = summary;
  const dash = (n: number | null, unit = '') => (n === null ? '—' : `${wholeNumber(n)}${unit}`);
  return (
    <ReportSection aria-label="Apple Health">
      <ReportHead><h3>Steps and activity</h3><span>{FROM_APPLE_HEALTH}</span></ReportHead>
      <StatTileRow $cols={3}>
        {steps && (
          <StatTile name="Steps" caption="avg a day" value={wholeNumber(steps.average)}
            rows={[['Today', dash(steps.today)], ['7 days', dash(steps.week, '/day')]]} />
        )}
        {activeEnergyKcal && (
          <StatTile name="Active energy" caption="avg a day" value={wholeNumber(activeEnergyKcal.average)} unit="kcal"
            rows={[['Today', dash(activeEnergyKcal.today, ' kcal')], ['7 days', dash(activeEnergyKcal.week, ' kcal/day')]]} />
        )}
        {workouts && (
          <StatTile name="Workouts" caption={`on ${workouts.days} ${workouts.days === 1 ? 'day' : 'days'}`} value={String(workouts.count)}
            rows={[['Time', minutesText(workouts.minutes)]]} />
        )}
      </StatTileRow>
    </ReportSection>
  );
}
