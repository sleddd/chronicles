import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { WidgetHead } from '../../../styles/widgetHead.js';
import { DayGlance } from '../DayGlance.js';
import { WellnessCheckIn } from '../WellnessCheckIn.js';
import { ExerciseTab } from './ExerciseTab.js';
import { QuickLog } from '../HealthQuickLog.js';
import { MealsToday } from './MealsToday.js';
import { DayStepper } from './DayStepper.js';
import { FocusTab } from './FocusTab.js';
import { HabitsTab } from './HabitsTab.js';
import { ListsTab } from './ListsTab.js';
import { MedsTab } from './MedsTab.js';
import { TodayMenu } from './TodayMenu.js';
import { WinsTab } from './WinsTab.js';
import { TodayStatusSlot } from './todayParts.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { useTodayDoses } from '../../../hooks/useTodayDoses.js';
import { useNewEntryInJournal } from '../../../hooks/useOpenInJournal.js';
import { toDateStr } from '../../../utils/dateUtils.js';

/*
 * The dashboard's two ways of showing the day's widgets (views/DashboardView.tsx):
 *  - TodayPanel, its tab view: the tabs first (where the one showing stands at the row's end), then
 *    Agenda (Today's Plan as the laid-out view has it: its own card and head, the date changer in
 *    it), Focus, Habits, Wellness (the dashboard's own check-in card), Meds (while medications
 *    are on), Lists and Wins, one at a time (`?tab=`).
 *  - TodayWidget, in the laid-out view: the same Focus, Habits, Meds, Lists and Wins inside a
 *    dashboard card, under the card's own title row, where it stands at that row's right.
 * Both draw the same components (FocusTab, HabitsTab, MedsTab, ListsTab, WinsTab, each in its own file), which read and write the same records, so the
 * two views never disagree.
 */

/* The tab view runs the dashboard's full width, like the laid-out cards */
const Column = styled.div`
  width: 100%;
`;

/* The tabs: plain words on one hairline, the chosen one brighter over an accent underline */
const Tabs = styled.div`
  display: flex;
  gap: 22px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--border-subtle);
  overflow-x: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  @media (max-width: 420px) { gap: 15px; }
  button {
    flex: none;
    padding: 10px 0 11px;
    margin-bottom: -1px;
    border: none;
    border-bottom: 2px solid transparent;
    background: none;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-muted);
    cursor: pointer;
  }
  button[aria-selected='true'] { color: var(--text-primary); font-weight: 600; border-bottom-color: var(--color-accent); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .status { flex: none; margin-left: auto; align-self: center; padding-left: 12px; font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); white-space: nowrap; }
`;

/* Exercise and Meals: the dashboard's own cards for them, side by side (one a row on a narrow screen) */
const Pair = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  gap: 18px;
  align-items: start;
  & > div { min-width: 0; padding: 22px 20px 20px; border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-panel); }
  /* Meals: in thirds — the stats one column wide, the log and menu two — and one column on a phone */
  &[data-two] { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); }
  @media (max-width: 760px) { &[data-two] { grid-template-columns: minmax(0, 1fr); } }
  .under { margin-top: 26px; padding-top: 22px; border-top: 1px solid var(--border-subtle); }
`;

type TabKey = 'agenda' | 'focus' | 'habits' | 'wellness' | 'meds' | 'exercise' | 'meals' | 'lists' | 'wins';
const isDay = (value: string | null): value is string => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

export function TodayPanel({ financeOn, medsOn, exerciseOn, shoppingShow, onShoppingShow }: {
  financeOn: boolean;
  medsOn: boolean;
  exerciseOn: boolean;
  /** The Shopping list widget's own choice ('latest' or a list's id), and saving another */
  shoppingShow: string;
  onShoppingShow: (next: string) => void;
}) {
  const doses = useTodayDoses(medsOn);
  const [params, setParams] = useSearchParams();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const flags = useEntriesStore(s => s.featureFlags) as Record<string, boolean | undefined>;
  const mealsOn = flags.foodEnabled !== false;
  const navigate = useNavigate();
  const newEntry = useNewEntryInJournal();
  const symptomTopic = useEntriesStore(s => (s.allTopics as { id: number; name: string }[] | undefined)?.find(topic => ['symptom', 'symptoms'].includes(topic.name.toLowerCase()))?.id);

  const tabs = useMemo<{ key: TabKey; label: string }[]>(() => [
    { key: 'agenda', label: 'Agenda' },
    { key: 'focus', label: 'Priorities' },
    { key: 'habits', label: 'Habits' },
    { key: 'wellness', label: 'Check-in' },
    ...(medsOn ? [{ key: 'meds' as const, label: 'Meds' }] : []),
    ...(exerciseOn ? [{ key: 'exercise' as const, label: 'Exercise' }] : []),
    ...(mealsOn ? [{ key: 'meals' as const, label: 'Eat' }] : []),
    { key: 'lists', label: 'Shop' },
    { key: 'wins', label: 'Wins' },
  ], [medsOn, exerciseOn, mealsOn]);
  const asked = params.get('tab');
  const tab: TabKey = tabs.find(each => each.key === asked)?.key ?? 'agenda';
  const set = (name: string, value: string | null) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (value) next.set(name, value); else next.delete(name);
    return next;
  }, { replace: true });

  // The day showing (the address's ?day=, today without one)
  const today = toDateStr(new Date());
  const askedDay = params.get('day');
  const day = isDay(askedDay) ? askedDay : today;
  const setDay = (next: string) => set('day', next === today ? null : next);

  const medsDay = day > today ? today : day;

  // The doses follow the day back (never ahead of today: a dose can't be logged before its day)
  useEffect(() => {
    const target = day > today ? today : day;
    if (doses.day === target) return;
    const diff = Math.round((new Date(`${target}T12:00:00`).getTime() - new Date(`${doses.day}T12:00:00`).getTime()) / 86_400_000);
    if (diff) doses.shiftDay(diff);
  }, [day, today, doses.day]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Column aria-label="The day, a tab at a time">
      <Tabs role="tablist" aria-label="Today">
        {tabs.map(each => (
          <button key={each.key} type="button" role="tab" aria-selected={tab === each.key} onClick={() => set('tab', each.key)}>{each.label}</button>
        ))}
        {/* Where the tab stands ("0/4 priorities"), at the row's end: each tab writes it here (TodayStatus) */}
        <span className="status" ref={setSlot} role="status" />
      </Tabs>
      <TodayStatusSlot.Provider value={slot}>
        <div role="tabpanel" aria-label={tabs.find(each => each.key === tab)?.label}>
          {/* Today's Plan as the laid-out view has it: its own card and head, with the date changer in it */}
          {tab === 'agenda' && <DayGlance financeOn={financeOn} medsOn={medsOn} exerciseOn={exerciseOn} />}
          {tab === 'focus' && <FocusTab />}
          {tab === 'habits' && <HabitsTab day={day} onDay={setDay} />}
          {/* Today's check-in as a page: the four to tap, a card a daily question, what's done and the trends */}
          {tab === 'wellness' && (
            <WellnessCheckIn variant="page"
              onLogSymptoms={() => (symptomTopic !== undefined ? newEntry(symptomTopic) : navigate('/health/symptoms'))}
              onOpenHealth={() => navigate('/health')} />
          )}
          {tab === 'meds' && <MedsTab doses={doses} day={medsDay} onDay={setDay} />}
          {/* Exercise: today's schedule under its times of day, the quick log and what's been moved */}
          {tab === 'exercise' && <ExerciseTab />}
          {/* Meals: today's calories, their breakdown and what's logged; the quick meal log; today's menu */}
          {tab === 'meals' && (<>
            {/* The day: flip back to see, or fill in, a day that wasn't logged (never ahead of today) */}
            <div style={{ margin: '-6px 0 12px -8px' }}><DayStepper day={medsDay} onDay={setDay} /></div>
            <Pair data-two="">
              <div><MealsToday day={medsDay} /></div>
              {/* The second column: the meal log, with today's menu at its foot */}
              <div>
                <QuickLog variant="home" meal exercise={false} symptom={false} medication={false}
                  // A day already past only: for today the form reads the clock as it saves, so a page left open past midnight still logs to the right day
                  day={medsDay < today ? medsDay : undefined} />
                <div className="under"><TodayMenu day={medsDay} /></div>
              </div>
            </Pair>
          </>)}
          {tab === 'lists' && <ListsTab show={shoppingShow} onShow={onShoppingShow} />}
          {tab === 'wins' && <WinsTab />}
        </div>
      </TodayStatusSlot.Provider>
    </Column>
  );
}

/* Inside a dashboard card the widget's own cards are tiles, a step up from the card */
const WidgetBody = styled.div`
  --today-card: var(--bg-tile);
  padding-top: 4px;
  /* The card's title row names it: the tab view's own heading isn't repeated */
  [data-tab-head] { display: none !important; }
`;

/** One of the day's widgets in the laid-out dashboard: the card's title row (its icon and name, where
 *  it stands at the right), then the same component the tab view shows */
export function TodayWidget({ icon, title, status = true, children }: {
  icon: string; title: string;
  /** False: nothing at the title row's right (the Habits card: no "0 of 5 today") */
  status?: boolean;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <section aria-label={title}>
      <WidgetHead>
        {/* The name is never cut short: in a narrow card where it stands drops under it */}
        <div className="title" style={{ flex: '0 0 auto' }}>
          <MaterialIcon $size={24} aria-hidden="true">{icon}</MaterialIcon>
          <h2>{title}</h2>
        </div>
        {status && <span className="aside" ref={setSlot} />}
      </WidgetHead>
      <TodayStatusSlot.Provider value={status ? slot : null}>
        <WidgetBody>{children}</WidgetBody>
      </TodayStatusSlot.Provider>
    </section>
  );
}

/** The Meds widget: the day's doses (its own read of them, today's) */
export function MedsWidget() {
  const medsOn = useEntriesStore(s => s.featureFlags.medicationEnabled !== false);
  const doses = useTodayDoses(medsOn);
  return <MedsTab doses={doses} symptom={false} />;
}
