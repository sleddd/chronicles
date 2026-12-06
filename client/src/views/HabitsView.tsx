import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { PlanningShell, TodayBtn } from '../components/organisms/PlanningShell.js';
import { HealthTabBar } from '../components/molecules/HealthTabBar.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { EmptyState } from '../components/atoms/EmptyState.js';
import { TickMark } from '../components/atoms/TickMark.js';
import { MonthPill } from '../components/molecules/FinanceParts.js';
import { Chips, Chip } from '../components/molecules/fields/formKit.js';
import { CsvLink, rangeLabel, saveCsv } from '../components/molecules/HistoryKit.js';
import { FilterPick } from '../components/molecules/FilterPick.js';
import { RowMenu } from '../components/molecules/FinanceParts.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { useHabits } from '../hooks/useHabits.js';
import { useEncryptedSetting } from '../hooks/useEncryptedSetting.js';
import { useOpenInJournal, useNewEntryInJournal } from '../hooks/useOpenInJournal.js';
import { getOrCreateTopic } from '../utils/getOrCreateJournalTopic.js';
import { toDateStr } from '../utils/dateUtils.js';
import { csvCell } from '../utils/csv.js';
import { describeDays } from '../utils/routines.js';
import { MED_PERIODS, medPeriodRange, type MedPeriod } from '../utils/medHistory.js';
import { EMPTY_GOAL_CATEGORIES, parseGoalCategories, goalCategoryList, groupByCategory, type GoalCategoryConfig } from '../utils/goalCategories.js';
import { addDays, weekLabel, weekOf } from '../utils/planner.js';
import { usePlanData } from '../hooks/usePlanData.js';
import {
  HABIT_DEFAULTS, HABIT_ICON, HABIT_TOPIC, dayCells, dayTarget, habitCsvRows, habitTotals,
  isDueOn, nextCount, streakWeeks, type CountOn, type DayCell, type DayRange, type Habit,
} from '../utils/habits.js';

/* Health → Habits (the user's mockup): "This week" with a Sort by picker, then small cards, three
   across — each its category in small accent capitals and a ⋯ menu, the habit's name, its target and
   the goal it's part of, then a tick for every day of the week (Sunday to Saturday). Under a
   hairline, "Habit history": the period chips and Export CSV, then a card per habit with its days
   as a grid of squares (Activity history). */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PERIODS = MED_PERIODS.filter(p => p.value !== 'custom');

/* Habits as small cards, three across (never a full-width table) */
const Cards = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
  @media (max-width: 1000px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  @media (max-width: 640px) { grid-template-columns: minmax(0, 1fr); }
`;

/* A habit: the week's ticks and how it stands; the chosen one gets a light grey outline */
const Card = styled.article<{ $on: boolean }>`
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
  padding: 22px 24px 24px;
  background: var(--bg-panel);
  border: 1px solid ${({ $on }) => ($on ? 'var(--border-default)' : 'transparent')};
  border-radius: 14px;
  /* Light: the Health widgets' edge (the chosen one keeps its grey outline) */
  html[data-theme='light'] & { background: var(--bg-panel); border-color: ${({ $on }) => ($on ? 'var(--border-default)' : 'var(--edge-card)')}; box-shadow: var(--shadow-soft); }
  @media (max-width: 480px) { padding: 18px 16px 20px; }
`;

const CardHead = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  /* The ⋯ level with the name's first line */
  & > :last-child { flex: none; margin-top: -2px; }
  /* A hairline under the title */
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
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

/* Under the name: how often ("Daily · 6 days a week"), then the goal after its target icon */
const Meta = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
  /* The goal after its target icon, no bigger than the text */
  .goal { display: inline-flex; align-items: center; gap: 6px; }
`;

/** How often, as a card says it: "Daily · 6 days a week", "Twice daily", "3 times a week · on Mon, Wed" */
function cardTarget(h: Habit): string {
  const n = h.target;
  const often = h.period === 'day'
    ? (n === 1 ? 'Daily' : n === 2 ? 'Twice daily' : `${n} times a day`)
    : (n === 1 ? 'Once a week' : n === 2 ? 'Twice a week' : `${n} times a week`);
  const some = h.days.length > 0 && h.days.length < 7;
  if (!some) return often;
  return h.period === 'day' ? `${often} · ${h.days.length} days a week` : `${often} · on ${describeDays(h.days)}`;
}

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

const NameBtn = styled.button`
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  b { font-family: var(--font-display); font-size: 20px; font-weight: 300; line-height: 1.45; color: var(--text-primary); overflow-wrap: anywhere; }
  &:hover b { color: var(--color-accent-link); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
`;

/* The week: a letter over a tick for each day */
const Days = styled.div`
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
  /* A hairline between the habit's name and the week's letters */
  margin-top: 4px;
  padding-top: 26px;
  border-top: 1px solid var(--border-subtle);
`;

const Day = styled.div<{ $today: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-family: var(--font-sans);
  font-size: 12px;
  color: ${({ $today }) => ($today ? 'var(--color-accent-soft)' : 'var(--text-muted)')};
  font-weight: ${({ $today }) => ($today ? 600 : 400)};
`;

const TickBtn = styled.button`
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-height: 26px;
  padding: 2px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  cursor: pointer;
  &:disabled { cursor: default; opacity: 0.35; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

const Off = styled.span`
  min-height: 26px;
  line-height: 26px;
  font-weight: 400;
  color: var(--text-faint, var(--text-disabled));
`;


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

  // A tap on a day: one more until the day is full, then back to none
  const tap = (h: Habit, dayIndex: number) => {
    const day = days[dayIndex];
    setCount(h, day, nextCount(h, count(h, day)));
  };

  const downloadCsv = () => {
    const lines = [['Date', 'Habit', 'Times'], ...habitCsvRows(habits, { from: range.from, to: range.to < today ? range.to : today }, count)]
      .map(r => r.map(csvCell).join(','));
    saveCsv(lines, `habits-${range.from}-to-${range.to}.csv`);
  };

  const renderCard = (h: Habit) => {
    const streak = streakWeeks(h, today, count);
    const full = dayTarget(h);
    const on = !!chosen && key(chosen) === key(h);
    return (
      <Card key={key(h)} $on={on} aria-label={h.name}>
        {/* The name with the ⋯ across from it, then how often and the goal it's part of */}
        <CardHead>
          <NameBtn type="button" aria-pressed={on} title="See its history" onClick={() => pick(h)}>
            <b>{h.name}</b>
          </NameBtn>
          <RowMenu label={`${h.name} options`} items={[
            { label: 'Edit habit', onSelect: () => openInJournal(h.id) },
            { label: 'See its history', onSelect: () => pick(h) },
          ]} />
        </CardHead>
        <Meta>
          <span>{cardTarget(h)}{streak > 0 ? ` · ${plural(streak, 'week', 'weeks')} in a row` : ''}</span>
          {goalOf(h) && <span className="goal"><MaterialIcon $size={13} aria-hidden="true">target</MaterialIcon>{goalOf(h)}</span>}
        </Meta>
        <Days role="group" aria-label={`${h.name}, ${weekLabel(days)}`}>
          {days.map((day, i) => {
            const n = count(h, day);
            // Nothing can be ticked ahead of time
            const canTick = day <= today;
            return (
              <Day key={day} $today={day === today}>
                <span aria-hidden="true">{WEEKDAYS[i][0]}</span>
                {!isDueOn(h, day) && n === 0 && !canTick ? <Off aria-label={`${WEEKDAYS[i]}: not due`}>·</Off> : (
                  <TickBtn type="button" disabled={!canTick || !loaded}
                    aria-label={`${h.name}, ${WEEKDAYS[i]}: ${n} of ${full} done`} aria-pressed={n >= full}
                    onClick={() => tap(h, i)}>
                    <TickMark checked={n >= full} size={22} />
                    {(full > 1 || n > full) && <span>{n}/{full}</span>}
                  </TickBtn>
                )}
              </Day>
            );
          })}
        </Days>
      </Card>
    );
  };

  // The cards in the chosen order; every habit gets its chart in that order too
  const ordered = byCategory ? groups.flatMap(g => g.items) : habits;

  return (
    <PlanningShell title="Health" tabs={<HealthTabBar />} actions={<>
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
