import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { WidgetHead } from '../../../styles/widgetHead.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { toDateStr } from '../../../utils/dateUtils.js';
import { MEAL_TYPE_OPTIONS, foodRowsFrom, summarizeDay } from '../../../utils/foodLog.js';
import { topicEntries } from '../../../utils/topicIndex.js';

/*
 * Today's meals at a glance (the dashboard's tab view → Meals): how many calories so far, how they
 * split between protein, carbs and fat, and what has been logged. Reads the Meals log's own rows
 * (utils/foodLog), so it always agrees with Health → Meals.
 */

const Box = styled.section`
  font-family: var(--font-sans);
  color: var(--text-primary);
  .total { display: flex; align-items: baseline; gap: 8px; margin: 4px 0 2px; }
  .total b { font-family: var(--font-display); font-size: 44px; font-weight: 300; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .total span { font-size: 15px; color: var(--text-muted); }
  .sub { margin: 0 0 18px; font-size: 14px; color: var(--text-muted); }
  .bar { display: flex; height: 8px; margin-bottom: 14px; border-radius: 4px; overflow: hidden; background: var(--progress-track, var(--border-strong)); }
  .bar i { display: block; height: 100%; }
  .macro { display: flex; align-items: center; gap: 10px; padding: 7px 0; font-size: 15px; }
  .macro i { flex: none; width: 8px; height: 8px; border-radius: 50%; }
  .macro span:nth-of-type(1) { flex: 1; min-width: 0; }
  .macro span:nth-of-type(2) { color: var(--text-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
  h3 { margin: 20px 0 4px; padding-top: 16px; border-top: 1px solid var(--border-subtle); font-size: 15px; font-weight: 500; }
  .row { display: flex; align-items: baseline; gap: 12px; width: 100%; padding: 10px 0; border: none; border-top: 1px solid var(--border-subtle); background: none; text-align: left; font: inherit; color: inherit; cursor: pointer; }
  h3 + .row { border-top: none; }
  .row .what { flex: 1; min-width: 0; }
  .row .what b { display: block; font-size: 15px; font-weight: 500; overflow-wrap: anywhere; }
  .row .what small { font-size: 13px; color: var(--text-muted); }
  .row .kcal { flex: none; font-size: 14px; color: var(--text-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .row:hover .what b { color: var(--color-accent-link); }
  .row:focus-visible, .link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
  .none { margin: 6px 0 0; font-size: 14px; color: var(--text-muted); }
  .link { margin-top: 12px; padding: 0; border: none; background: none; font: 500 14px var(--font-sans); color: var(--color-accent-soft, var(--color-accent)); cursor: pointer; }
`;

const MACROS = [
  { key: 'protein', label: 'Protein', color: 'var(--chart-green)', perGram: 4 },
  { key: 'carbs', label: 'Carbs', color: 'var(--chart-blue)', perGram: 4 },
  { key: 'fat', label: 'Fat', color: 'var(--chart-amber)', perGram: 9 },
] as const;

const typeLabel = (value: string) => MEAL_TYPE_OPTIONS.find(option => option.value === value)?.label ?? '';

/** `day`: the day showing (today without one) */
export function MealsToday({ day }: { day?: string } = {}) {
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const mealsTopic = useEntriesStore(s => s.allTopics.find(topic => topic.name.toLowerCase() === 'meals')?.id);
  const meals = useEntriesStore(s => topicEntries(s.decryptedEntries, mealsTopic));
  const isToday = !day || day === toDateStr(new Date());
  const today = day ?? toDateStr(new Date());
  // Food and drink eaten today, in the order logged (medications and supplements are on the Meds tab)
  const rows = useMemo(() => foodRowsFrom(meals as never, mealsTopic)
    .filter(row => row.day === today && row.mealType !== 'medication' && row.mealType !== 'supplement')
    .sort((a, b) => a.createdAt - b.createdAt), [meals, mealsTopic, today]);
  const summary = useMemo(() => summarizeDay(rows), [rows]);
  const kcal = Math.round(summary.totals.calories);
  const macros = MACROS.map(macro => ({ ...macro, grams: summary.totals[macro.key], kcal: summary.totals[macro.key] * macro.perGram }));
  const macroKcal = macros.reduce((sum, macro) => sum + macro.kcal, 0);

  return (
    <Box aria-label={isToday ? 'Today’s meals' : 'That day’s meals'}>
      <WidgetHead style={{ marginBottom: 14 }}>
        <div className="title">
          <MaterialIcon $size={24} aria-hidden="true">monitoring</MaterialIcon>
          <h2>{isToday ? 'Today’s meals' : 'That day’s meals'}</h2>
        </div>
      </WidgetHead>
      <div className="total"><b>{kcal.toLocaleString()}</b><span>{isToday ? 'calories so far' : 'calories'}</span></div>
      <p className="sub">{rows.length === 0 ? (isToday ? 'Nothing logged yet today.' : 'Nothing logged that day.') : `${rows.length} ${rows.length === 1 ? 'item' : 'items'} logged`}</p>

      {/* The breakdown: protein, carbs and fat by the calories each gives (4, 4 and 9 a gram) */}
      <div className="bar" role="img" aria-label={macroKcal > 0 ? macros.map(macro => `${macro.label} ${Math.round((macro.kcal / macroKcal) * 100)}%`).join(', ') : 'No protein, carbs or fat logged yet'}>
        {macroKcal > 0 && macros.map(macro => <i key={macro.key} style={{ width: `${(macro.kcal / macroKcal) * 100}%`, background: macro.color }} />)}
      </div>
      {macros.map(macro => (
        <div key={macro.key} className="macro">
          <i style={{ background: macro.color }} />
          <span>{macro.label}</span>
          <span>{Math.round(macro.grams)} g{macroKcal > 0 ? ` · ${Math.round((macro.kcal / macroKcal) * 100)}%` : ''}</span>
        </div>
      ))}

      <h3>{isToday ? 'Logged today' : 'Logged that day'}</h3>
      {rows.length === 0 && <p className="none">Log a meal and it shows here with its calories.</p>}
      {rows.map(row => (
        <button key={row.id} type="button" className="row" onClick={() => openInJournal(row.id)}>
          <span className="what"><b>{row.item || 'Meal'}</b>{typeLabel(row.mealType) && <small>{typeLabel(row.mealType)}</small>}</span>
          <span className="kcal">{row.values.calories === null ? 'No calories yet' : `${Math.round(row.values.calories).toLocaleString()} kcal`}</span>
        </button>
      ))}
      <button type="button" className="link" onClick={() => navigate('/health/food')}>Open Meals</button>
    </Box>
  );
}
