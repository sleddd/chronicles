import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { PlanningShell, TodayBtn } from '../components/organisms/PlanningShell.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { HabitCard } from '../components/organisms/HabitCard.js';
import { EmptyState } from '../components/atoms/EmptyState.js';
import { MonthPill } from '../components/molecules/FinanceParts.js';
import { Chips, Chip } from '../components/molecules/fields/formKit.js';
import { CsvLink, rangeLabel, saveCsv } from '../components/molecules/HistoryKit.js';
import { FilterPick } from '../components/molecules/FilterPick.js';
import { RowMenu } from '../components/molecules/FinanceParts.js';
import { useHabits } from '../hooks/useHabits.js';
import { useEncryptedSetting } from '../hooks/useEncryptedSetting.js';
import { useOpenInJournal, useNewEntryInJournal } from '../hooks/useOpenInJournal.js';
import { getOrCreateTopic } from '../utils/getOrCreateJournalTopic.js';
import { toDateStr } from '../utils/dateUtils.js';
import { csvCell } from '../utils/csv.js';
import { MED_PERIODS, medPeriodRange, type MedPeriod } from '../utils/medHistory.js';
import { EMPTY_GOAL_CATEGORIES, parseGoalCategories, goalCategoryList, groupByCategory, type GoalCategoryConfig } from '../utils/goalCategories.js';
import { addDays, weekLabel, weekOf } from '../utils/planner.js';
import { usePlanData } from '../hooks/usePlanData.js';
import {
  HABIT_DEFAULTS, HABIT_ICON, HABIT_TOPIC, dayCells, habitCsvRows, habitTotals,
  streakWeeks, type CountOn, type DayCell, type DayRange, type Habit,
} from '../utils/habits.js';

/* Planning → Habits (the user's mockup): "This week" with a Sort by picker, then small cards, three
   across — each its category in small accent capitals and a ⋯ menu, the habit's name, its target and
   the goal it's part of, then a tick for every day of the week (Sunday to Saturday). Under a
   hairline, "Habit history": the period chips and Export CSV, then a card per habit with its days
   as a grid of squares (Activity history). */

const PERIODS = MED_PERIODS.filter(p => p.value !== 'custom');

/* Habits as small cards, three across (never a full-width table) */
const Cards = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
  @media (max-width: 1000px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  @media (max-width: 640px) { grid-template-columns: minmax(0, 1fr); }
`;



/* A section's title row: "This week" / "Habit history" on the left, its control on the right */
const SectionHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  margin: 0 0 22px;
  h2 { margin: 0; font-family: var(--font-display); font-size: 24px; font-weight: 300; color: var(--text-primary); }
`;


/* "Habit history": a hairline above it, well clear of the cards */
const HistorySection = styled.section`
  margin-top: 56px;
  padding-top: 40px;
  border-top: 1px solid var(--border-subtle);
`;

type HabitSort = 'added' | 'category';
const SORT_KEY = 'chronicles.habits-sort';
function savedSort(): HabitSort {
  try { return localStorage.getItem(SORT_KEY) === 'category' ? 'category' : 'added'; } catch { return 'added'; }
}








const Paused = styled.div`
  margin-top: 28px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  button { padding: 0; margin-right: 16px; border: none; background: transparent; font: inherit; color: var(--text-secondary); cursor: pointer; }
  button:hover { color: var(--text-primary); text-decoration: underline; }
`;

/* One history panel per habit */
const Panel = styled.section`
  margin-top: 24px;
  scroll-margin-top: 24px;
  padding: 24px 28px 30px;
  background: var(--bg-panel);
  border-radius: 14px;
  /* Light: the Health widgets' edge, as a ring so nothing moves */
  html[data-theme='light'] & { background: var(--bg-panel); box-shadow: 0 0 0 1px var(--edge-card), var(--shadow-soft); }
  @media (max-width: 560px) { padding: 22px 18px 34px; }
`;

const PanelHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  h3 { margin: 0; font-family: var(--font-display); font-size: 22px; font-weight: 300; color: var(--text-primary); overflow-wrap: anywhere; }
`;

/* "Activity history" over a habit's squares */
const ActivityLabel = styled.p`
  margin: 18px 0 14px;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-secondary);
`;

/* A habit's days as a grid of rounded squares, as many across as fit (each its date as a tooltip
   would need dates; the colour says done / part done / missed / not due) */
const ActivityGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(26px, 1fr));
  gap: 10px;
  i { aspect-ratio: 1; border-radius: 6px; }
  @media (max-width: 560px) { grid-template-columns: repeat(auto-fill, minmax(20px, 1fr)); gap: 7px; }
`;

const CELL_COLOR: Record<DayCell, string> = {
  full: 'var(--color-accent-fill, var(--color-accent))',
  part: 'color-mix(in srgb, var(--color-accent) 45%, transparent)',
  missed: 'var(--border-default)',
  off: 'var(--bg-tile)',
  ahead: 'transparent',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function HabitsView() {
  const { habits, paused, count, setCount, loaded, habitTopicId } = useHabits();
  // The goal a habit is part of, named on its card and its history
  const { goals } = usePlanData();
  const goalTitles = useMemo(() => new Map(goals.map(g => [g.id, g.title])), [goals]);
  const goalOf = (h: Habit) => (h.goalId ? goalTitles.get(h.goalId) : undefined);
  const openInJournal = useOpenInJournal();
  const newEntry = useNewEntryInJournal();
  const today = toDateStr(new Date());

  const [anchor, setAnchor] = useState(today);
  const days = useMemo(() => weekOf(anchor), [anchor]);

  const [savedCategories] = useEncryptedSetting<GoalCategoryConfig>('goalCategories', EMPTY_GOAL_CATEGORIES);
  const categories = useMemo(() => goalCategoryList(parseGoalCategories(savedCategories)), [savedCategories]);
  const groups = useMemo(() => groupByCategory(habits, h => h.category, categories), [habits, categories]);
  const hasCategories = groups.some(g => !!g.category);
  // Sorting is this browser's own choice, remembered between visits
  const [sort, setSortState] = useState<HabitSort>(savedSort);
  const setSort = (v: HabitSort) => {
    setSortState(v);
    try { localStorage.setItem(SORT_KEY, v); } catch { /* not remembered */ }
  };
  const byCategory = sort === 'category' && hasCategories;

  const key = (h: Habit) => String(h.id);
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const chosen = habits.find(h => key(h) === chosenKey);
  // Picking a card takes you to its chart
  const pick = (h: Habit) => {
    setChosenKey(key(h));
    document.getElementById(`habit-history-${key(h)}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [period, setPeriod] = useState<MedPeriod>('3-months');
  const range = useMemo(() => medPeriodRange(period), [period]);

  const addHabit = async () => {
    const id = habitTopicId ?? await getOrCreateTopic(HABIT_TOPIC, HABIT_ICON);
    newEntry(id, { ...HABIT_DEFAULTS, parentGoalId: null });
  };


  const downloadCsv = () => {
    const lines = [['Date', 'Habit', 'Times'], ...habitCsvRows(habits, { from: range.from, to: range.to < today ? range.to : today }, count)]
      .map(r => r.map(csvCell).join(','));
    saveCsv(lines, `habits-${range.from}-to-${range.to}.csv`);
  };

  // A habit's card (organisms/HabitCard.tsx: the same card the dashboard's Habits widget and tab view show)
  const renderCard = (h: Habit) => (
    <HabitCard key={key(h)} habit={h} days={days} today={today} count={count} setCount={setCount} loaded={loaded}
      chosen={!!chosen && key(chosen) === key(h)} streak={streakWeeks(h, today, count)} goal={goalOf(h)}
      onName={() => pick(h)} nameTitle="See its history"
      menu={[
        { label: 'Edit habit', onSelect: () => openInJournal(h.id) },
        { label: 'See its history', onSelect: () => pick(h) },
      ]} />
  );

  // The cards in the chosen order; every habit gets its chart in that order too
  const ordered = byCategory ? groups.flatMap(g => g.items) : habits;

  return (
    <PlanningShell wide actions={<>
      <MonthPill label={weekLabel(days)} onPrev={() => setAnchor(a => addDays(a, -7))} onNext={() => setAnchor(a => addDays(a, 7))} />
      <TodayBtn type="button" onClick={() => setAnchor(today)}>This week</TodayBtn>
      <TopBarAction><PillButton type="button" onClick={() => void addHabit()}>Add habit</PillButton></TopBarAction>
    </>}>
      {habits.length === 0 ? (
        <EmptyState message="No habits yet." submessage="Add one with a target, like 3 times a week, and tick it off here each day." />
      ) : (
        <>
          <SectionHead>
            <h2>{days.includes(today) ? 'This week' : weekLabel(days)}</h2>
            <FilterPick name="Sort by:" value={sort === 'category' ? 'Category' : 'Date added'} set={false}>
              <select aria-label="Sort habits" value={sort} onChange={e => setSort(e.target.value as HabitSort)}>
                <option value="added">Date added</option>
                <option value="category" disabled={!hasCategories}>Category</option>
              </select>
            </FilterPick>
          </SectionHead>
          <Cards>{ordered.map(renderCard)}</Cards>
        </>
      )}

      {paused.length > 0 && (
        <Paused>
          Paused:{' '}
          {paused.map(h => <button key={h.id} type="button" onClick={() => openInJournal(h.id)}>{h.name}</button>)}
        </Paused>
      )}

      {ordered.length > 0 && (
        <HistorySection aria-label="Habit history">
          <SectionHead>
            <h2>Habit history</h2>
            <CsvLink label="Export CSV" onClick={downloadCsv} disabled={habits.length === 0} />
          </SectionHead>
          <Chips role="group" aria-label="Period">
            {PERIODS.map(p => (
              <Chip key={p.value} type="button" $active={period === p.value} aria-pressed={period === p.value}
                onClick={() => setPeriod(p.value)}>{p.label}</Chip>
            ))}
          </Chips>
          {ordered.map(h => (
            <HabitHistory key={key(h)} habit={h} range={range} today={today} count={count}
              onEdit={() => openInJournal(h.id)} />
          ))}
        </HistorySection>
      )}
    </PlanningShell>
  );
}

/* A habit's history over the chosen period: its name and ⋯ menu, then its days as squares */
function HabitHistory({ habit, range, today, count, onEdit }: {
  habit: Habit;
  range: DayRange;
  today: string;
  count: CountOn;
  onEdit: () => void;
}) {
  const totals = useMemo(() => habitTotals(habit, range, today, count), [habit, range, today, count]);
  // Up to today: days still ahead aren't drawn
  const cells = useMemo(() => dayCells(habit, range, today, count).filter(c => c !== 'ahead'), [habit, range, today, count]);
  return (
    <Panel id={`habit-history-${habit.id}`} aria-label={`${habit.name} over time`}>
      <PanelHead>
        <h3>{habit.name}</h3>
        <RowMenu label={`${habit.name} history options`} items={[{ label: 'Edit habit', onSelect: onEdit }]} />
      </PanelHead>
      <ActivityLabel>Activity history</ActivityLabel>
      <ActivityGrid role="img" aria-label={`${habit.name}: ${plural(totals.days, 'day', 'days')} done, ${rangeLabel(range)}`}>
        {cells.map((c, i) => <i key={i} style={{ background: CELL_COLOR[c] }} />)}
      </ActivityGrid>
    </Panel>
  );
}
