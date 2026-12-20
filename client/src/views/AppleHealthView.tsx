import { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { EmptyState } from '../components/atoms/EmptyState.js';
import { HealthTabBar } from '../components/molecules/HealthTabBar.js';
import { DashPanel, DashPanelHead } from '../components/molecules/DashPanel.js';
import { StatTile } from '../components/molecules/StatTile.js';
import { CountBars } from '../components/molecules/charts/CountBars.js';
import { Page, Inner, Head, Title } from '../components/molecules/HistoryKit.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useInitializeData } from '../hooks/useInitializeData.js';
import { useAppleHealthConnection } from '../hooks/useAppleHealthConnection.js';
import { toDateStr } from '../utils/dateUtils.js';
import { workoutLabel } from '../components/organisms/AppleHealthCard.js';
import { DayNavigator } from '../components/organisms/FoodLog.js';
import { appleHealthDays, wholeNumber, type AppleHealthDay } from '../utils/appleHealthDays.js';
import {
  appleHealthTiles, dayOn, dayWord, lastSevenDays, latestDay, otherFigures, recentWorkouts, syncedText, usesPounds, workoutFigures,
} from '../utils/appleHealthPage.js';

/* Health → Apple Health: the figures Smith (the iPhone and iPad app) brings in from Apple Health,
   one entry a day in the Apple Health topic (utils/appleHealthDays.ts). Inside Smith it's also
   where Apple Health is connected and synced (the same path as Settings' Apple Health row); in a
   browser or on a Mac it shows what the iPhone or iPad synced. Read only: nothing here changes a
   figure. The figures are worked out in utils/appleHealthPage.ts. */

/* "Apple Health" with Sync now across from it */
const SectionHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  margin: 36px 0 12px;
`;

const SectionTitle = styled.h2`
  margin: 0;
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 300;
  line-height: 1.1;
  color: var(--text-secondary);
  @media (max-width: 480px) { font-size: 22px; }
  html[data-wallpaper][data-theme='light'] & { color: var(--text-primary); font-weight: 400; }
`;

/* A plain line under the heading: the sync's status, where the figures come from */
const Line = styled.p<{ $problem?: boolean }>`
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: ${({ $problem }) => ($problem ? 'var(--color-warning)' : 'var(--text-muted)')};
`;

/* The status dot: the accent when all is well, the warning colour with a problem */
const Dot = styled.span<{ $problem: boolean }>`
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: ${({ $problem }) => ($problem ? 'var(--color-warning)' : 'var(--color-accent)')};
`;

const Stack = styled.div`
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin-top: 24px;
  @media (max-width: 768px) { gap: 16px; }
`;

/* The connect card's words: a heading, what's read, the rules */
const ConnectTitle = styled.h3`
  margin: 0 0 12px;
  font-family: var(--font-sans);
  font-size: 18px;
  font-weight: 500;
  color: var(--text-primary);
`;

const ConnectText = styled.p`
  margin: 0 0 12px;
  max-width: 760px;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.55;
  color: var(--text-secondary);
`;

const Rules = styled.ul`
  margin: 0 0 20px;
  padding-left: 20px;
  max-width: 760px;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.55;
  color: var(--text-secondary);
  li + li { margin-top: 4px; }
`;

/* The day shown, over the tiles, with ‹ Today › across from it to step through the days */
const DayHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  font-family: var(--font-sans);
  h3 { margin: 0; font-size: 16px; font-weight: 400; color: var(--text-primary); }
`;

/* Under the day: "The latest day synced" / "Nothing came in from Apple Health this day." */
const DayNote = styled.p`
  margin: 8px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* The eight tiles: four across on a wide screen, two on a phone */
const Tiles = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 20px;
  margin-top: 14px;
  @media (max-width: 900px) { gap: 12px; }
  @media (max-width: 680px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
`;

/* Steps beside sleep; one column on phones */
const Charts = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
  & > * { min-width: 0; }
  @media (max-width: 760px) { grid-template-columns: minmax(0, 1fr); gap: 16px; }
`;

/* Label-left rows split by hairlines: workouts, other figures */
const Rows = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 0;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-primary);
  }
  li + li { border-top: 1px solid var(--border-subtle); }
  li:first-child { padding-top: 0; }
  li:last-child { padding-bottom: 0; }
  li > span:last-child { flex: none; max-width: 60%; text-align: right; font-size: 14px; color: var(--text-muted); }
`;

const Quiet = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/** The minute the page last looked at the clock, so "Synced 5 minutes ago" keeps up */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The connect card: what Chronicles reads from Apple Health, the rules, and Connect */
function ConnectCard({ busy, onConnect }: { busy: boolean; onConnect: () => void }) {
  return (
    <DashPanel aria-label="Connect Apple Health">
      <ConnectTitle>Bring Apple Health into Chronicles</ConnectTitle>
      <ConnectText>
        Smith reads your steps, sleep, water, active energy, workouts, medication doses and the other figures you share in
        Apple Health, and adds them to Chronicles, so they count in your health dashboard and reports on every device.
      </ConnectText>
      <Rules>
        <li>Read only: nothing is ever written to Apple Health.</li>
        <li>Each day’s figures are kept as one entry in the Apple Health topic.</li>
        <li>Your own values come first: your wellness check-ins and exercise entries are never changed, and Apple’s figures fill in only where a day is empty.</li>
        <li>To change what’s shared later, open the Health app, then Sharing, Apps, Smith.</li>
      </Rules>
      <PillButton type="button" onClick={onConnect} disabled={busy}>
        {busy ? <Spinner size={14} /> : 'Connect Apple Health'}
      </PillButton>
    </DashPanel>
  );
}

/** "Wednesday, December 17" */
function longDate(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** The span a chart or list covers: "Last 7 days", or "7 days to yesterday" / "7 days to Dec 16" for an earlier day */
function spanText(days: number, shown: string, today: string): string {
  if (shown === today) return `Last ${days} days`;
  const word = dayWord(shown, today);
  return `${days} days to ${word === 'Yesterday' ? 'yesterday' : word}`;
}

/** One day's tiles (the latest synced day to start; ‹ › step through the others), the 7 days up to it,
    the workouts in the 14 days up to it and its other figures */
function Figures({ days, today }: { days: AppleHealthDay[]; today: string }) {
  const inPounds = useMemo(() => usesPounds(typeof navigator === 'undefined' ? undefined : navigator.language), []);
  const latest = latestDay(days, today);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = picked ?? latest?.date ?? today;
  const day = useMemo(() => dayOn(days, shown), [days, shown]);
  const tiles = useMemo(() => appleHealthTiles(days, today, inPounds, shown), [days, today, inPounds, shown]);
  const week = useMemo(() => lastSevenDays(days, shown), [days, shown]);
  const workouts = useMemo(() => recentWorkouts(days, shown), [days, shown]);
  const others = otherFigures(day);
  const weekHasSteps = week.steps.some(value => value > 0);
  const weekHasSleep = week.sleepHours.some(value => value > 0);
  const weekSpan = spanText(7, shown, today);
  const workoutSpan = spanText(14, shown, today);
  const lowerSpan = weekSpan.charAt(0).toLowerCase() + weekSpan.slice(1);

  return (
    <Stack>
      <section aria-label="Day">
        <DayHead>
          <h3>{longDate(shown)}</h3>
          <DayNavigator day={shown} onChange={setPicked} max={today} />
        </DayHead>
        {!day && <DayNote>Nothing came in from Apple Health this day.</DayNote>}
        {day && !picked && shown !== today && <DayNote>The latest day synced</DayNote>}
        <Tiles>
          {tiles.map(tile => (
            <StatTile key={tile.name} name={tile.name} value={tile.value} unit={tile.unit} caption={tile.caption} rows={tile.rows} />
          ))}
        </Tiles>
      </section>

      <Charts>
        <DashPanel aria-label={`Steps, ${lowerSpan}`}>
          <DashPanelHead title="Steps" aside={weekSpan} />
          {weekHasSteps
            ? <CountBars labels={week.labels} values={week.steps} ariaLabel={`Steps, ${lowerSpan}`} unitLabel={value => `${wholeNumber(value)} steps`} />
            : <Quiet>No steps synced in these 7 days.</Quiet>}
        </DashPanel>
        <DashPanel aria-label={`Sleep, ${lowerSpan}`}>
          <DashPanelHead title="Sleep" aside={`Hours, ${lowerSpan}`} />
          {weekHasSleep
            ? <CountBars labels={week.labels} values={week.sleepHours} color="var(--chart-violet)" ariaLabel={`Hours asleep, ${lowerSpan}`} unitLabel={value => `${value} h`} />
            : <Quiet>No sleep synced in these 7 days.</Quiet>}
        </DashPanel>
      </Charts>

      <DashPanel aria-label="Recent workouts">
        <DashPanelHead title="Workouts" aside={workoutSpan} />
        {workouts.length > 0 ? (
          <Rows>
            {workouts.map((workout, index) => (
              <li key={`${workout.date}-${index}`}>
                <span>{workoutLabel(workout)}</span>
                <span>{workoutFigures(workout)} · {dayWord(workout.date, today)}</span>
              </li>
            ))}
          </Rows>
        ) : <Quiet>No workouts synced in these 14 days.</Quiet>}
      </DashPanel>

      {others.length > 0 && (
        <DashPanel aria-label="Other figures">
          <DashPanelHead title="Other figures" aside={dayWord(shown, today)} />
          <Rows>
            {others.map(([label, value]) => <li key={label}><span>{label}</span><span>{value}</span></li>)}
          </Rows>
        </DashPanel>
      )}
    </Stack>
  );
}

export function AppleHealthView() {
  const { isReady, isLoading } = useInitializeData();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const connection = useAppleHealthConnection();
  const now = useMinuteClock();
  const today = toDateStr(new Date(now));
  const days = useMemo(() => [...appleHealthDays(entries).values()], [entries]);

  if (isLoading || !isReady) return (
    <ContentTemplate>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
        <Spinner size={40} />
      </div>
    </ContentTemplate>
  );

  const { canConnect, status, busy, lastSyncedAt, problem, connect, syncNow } = connection;
  // Inside Smith where Apple Health can be read: connect it, or sync it
  const readsHere = canConnect && status?.available === true;
  const connected = readsHere && status?.authorized === true;
  const hasDays = days.length > 0;

  return (
    <ContentTemplate>
      <Page>
        <Inner>
          <Head>
            <Title>Health</Title>
          </Head>
          <HealthTabBar />

          <SectionHead>
            <SectionTitle>Apple Health</SectionTitle>
            {connected && (
              <PillButton type="button" onClick={() => void syncNow()} disabled={busy}>
                {busy ? <Spinner size={14} /> : 'Sync now'}
              </PillButton>
            )}
          </SectionHead>

          {canConnect && !status && <Line>Checking Apple Health…</Line>}
          {connected && (
            <Line><Dot $problem={!!problem} aria-hidden="true" />{syncedText(lastSyncedAt, now)}</Line>
          )}
          {problem && <Line $problem role="status">{problem}</Line>}
          {/* A browser, a Mac, or a device without Apple Health: the figures the iPhone or iPad brought in */}
          {!readsHere && (!canConnect || status) && hasDays && (
            <Line>These are the figures synced from Apple Health on your iPhone or iPad.</Line>
          )}

          {readsHere && !connected && (
            <Stack><ConnectCard busy={busy} onConnect={() => void connect()} /></Stack>
          )}

          {hasDays && <Figures days={days} today={today} />}
          {!hasDays && !readsHere && (!canConnect || status) && (
            <EmptyState
              message="Nothing has come in from Apple Health yet."
              submessage="Apple Health syncs from the Smith app on iPhone or iPad. Connect it there, in Health, Apple Health."
            />
          )}
          {!hasDays && connected && !busy && <Stack><Quiet>Nothing has come in from Apple Health yet. Sync now to try again.</Quiet></Stack>}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
