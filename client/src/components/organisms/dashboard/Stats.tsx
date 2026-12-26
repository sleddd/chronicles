import { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { DOSES_CHANGED } from '../../../hooks/useTodayDoses.js';
import { doses as dosesApi } from '../../../services/api.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { WidgetHead } from '../../../styles/widgetHead.js';
import { dashboardStats, type StatsDose, type StatsPeriod } from '../../../utils/dashboardStats.js';
import { PeriodPick } from './cardParts.js';

/* Stats: what was logged over a period, a big thin figure each, the period picked beside the title */

const StatGrid = styled.div`
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: 16px;
  min-width: 0;
  @media (max-width: 768px) { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  @media (max-width: 480px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
`;

const StatFig = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  /* A box a figure, like the world clocks' cards */
  padding: 18px 20px;
  border-radius: 10px;
  background: var(--bg-tile);
  @media (max-width: 768px) { padding: 14px 14px; }
  /* Regular weight: figures need a little more weight than the thin titles */
  b { font-family: var(--font-display); font-size: 38px; font-weight: 400; line-height: 1.05; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  span { font-family: var(--font-sans); font-size: 15px; color: var(--text-muted); }
  @media (max-width: 480px) { b { font-size: 32px; } span { font-size: 14px; } }
  /* Light: grey, so the figures sit quietly (not near-black), the labels a step lighter */
  html[data-theme='light'] & b { color: var(--text-hint); }
  html[data-theme='light'] & span { color: var(--text-faint); }
  /* Dark: grey too, so the figures sit quietly */
  html[data-theme='dark'] & b { color: var(--text-soft); }
  html[data-theme='dark'] & span { color: var(--text-hint); }
`;

const STAT_PERIODS: { value: StatsPeriod; label: string }[] = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
];

export function Stats({ meals, meds, exercise }: { meals: boolean; meds: boolean; exercise: boolean }) {
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [doseRecords, setDoseRecords] = useState<StatsDose[]>([]);

  // Every dose record (the in-memory copy Med history uses); again whenever a dose is ticked
  useEffect(() => {
    if (!meds) return;
    let live = true;
    const load = () => { dosesApi.getAll().then(r => { if (live) setDoseRecords(r.logs); }).catch(() => { /* leave the last count */ }); };
    load();
    window.addEventListener(DOSES_CHANGED, load);
    return () => { live = false; window.removeEventListener(DOSES_CHANGED, load); };
  }, [meds]);

  const stats = useMemo(() => dashboardStats(entries, allTopics, doseRecords, period, new Date()), [entries, allTopics, doseRecords, period]);
  const figures: { label: string; value: number; on: boolean }[] = [
    { label: 'Entries', value: stats.entries, on: true },
    { label: 'Journal', value: stats.journal, on: true },
    { label: 'Meals', value: stats.meals, on: meals },
    { label: 'Doses', value: stats.doses, on: meds },
    { label: 'Exercise', value: stats.exercise, on: exercise },
    { label: 'Symptoms', value: stats.symptoms, on: true },
    { label: 'Check-ins', value: stats.checkIns, on: true },
  ];

  return (
    <section aria-label="Stats">
      {/* Like the other cards: an icon and the name, the period as a pill across from them */}
      <WidgetHead>
        <div className="title">
          <MaterialIcon $size={24} aria-hidden="true">leaderboard</MaterialIcon>
          <h2>Stats</h2>
        </div>
        <PeriodPick>
          {STAT_PERIODS.find(p => p.value === period)?.label}<i aria-hidden="true" />
          <select aria-label="Stats for" value={period} onChange={e => setPeriod(e.target.value as StatsPeriod)}>
            {STAT_PERIODS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </PeriodPick>
      </WidgetHead>
      <StatGrid>
        {figures.filter(f => f.on).map(f => (
          <StatFig key={f.label}><b>{f.value.toLocaleString()}</b><span>{f.label}</span></StatFig>
        ))}
      </StatGrid>
    </section>
  );
}
