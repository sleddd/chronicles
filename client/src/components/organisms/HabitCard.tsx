import styled from 'styled-components';
import { Icon } from '../atoms/core/Icon.jsx';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { RowMenu } from '../molecules/FinanceParts.js';
import { WideButton } from './today/todayParts.js';
import { weekLabel } from '../../utils/planner.js';
import { dayTarget, isDueOn, nextCount, type CountOn, type Habit } from '../../utils/habits.js';

/*
 * A habit's card, the same everywhere habits show as cards — Planning → Habits, the dashboard's
 * Habits widget and its tab view: its icon on a tinted tile, the name (thin Work Sans, wrapping) with an optional ⋯ menu across from
 * it over a hairline; its streak and the goal it's part of, while it has either; the week as a
 * letter over a small square a day (outlined, filled in the accent with a tick once done, a pale
 * fill while part done; a tap adds one check-in until the day is full, then clears it; nothing
 * ahead of today); and, while the week showing holds today, Mark done for today at its foot
 * (Done today. Undo once it is). Every gap inside is 20px; the name takes the spare height, so
 * the line, week and button sit level across a row of cards.
 */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/* A habit: the week's ticks and how it stands; the chosen one gets a light grey outline */
const Card = styled.article<{ $on: boolean }>`
  display: flex;
  flex-direction: column;
  /* One measure throughout: 20px between each part (name, its line, the week, the button) and 22px
     round the card */
  gap: 20px;
  min-width: 0;
  padding: 22px 24px 22px;
  background: var(--today-card, var(--bg-panel));
  border: 1px solid ${({ $on }) => ($on ? 'var(--border-default)' : 'transparent')};
  border-radius: 14px;
  /* Light: the Health widgets' edge (the chosen one keeps its grey outline) */
  html[data-theme='light'] & { background: var(--today-card, var(--bg-panel)); border-color: ${({ $on }) => ($on ? 'var(--border-default)' : 'var(--edge-card)')}; box-shadow: var(--shadow-soft); }
  @media (max-width: 480px) { padding: 18px 16px 20px; }
`;

const CardHead = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 12px;
  /* The ⋯ level with the name's first line */
  & > :last-child:not(:nth-child(2)) { flex: none; margin-top: -2px; }
  /* A hairline under the title. The title takes whatever height the row's tallest card needs, so the
     line, the week and the button sit level from one card to the next (a short name leaves its room
     above the line, never a gap at the card's foot) */
  flex: 1;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border-subtle);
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

const NameBtn = styled.button`
  display: flex;
  flex-direction: column;
  gap: 3px;
  /* Takes the room between the icon and the ⋯, and wraps onto as many lines as the name needs */
  flex: 1;
  min-width: 0;
  /* Flat across the top: the letters of its first line start where the icon's tile does (the line box
     itself has about 5px of room above the letters, taken back here) */
  padding: 0;
  margin-top: -5px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  b { font-family: var(--font-display); font-size: 17px; font-weight: 300; line-height: 1.35; color: var(--text-primary); white-space: normal; overflow-wrap: anywhere; }
  &:hover b { color: var(--color-accent-link); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
`;

/* The week: a letter over a tick for each day */
const Days = styled.div<{ $bare?: boolean }>`
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
  /* A hairline between the streak / goal line and the week's letters */
  padding-top: 20px;
  border-top: 1px solid var(--border-subtle);
  /* With no streak or goal line above it there is nothing to rule off: the title's own hairline is the
     only line, and the week starts under it */
  ${({ $bare }) => ($bare ? 'padding-top: 0; border-top: none;' : '')}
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

/* A day's check: a small square — outlined while open, filled in the accent with its tick once done,
   a pale fill while part done (a habit with more than one check-in a day) */
const Square = styled.span<{ $state: 'open' | 'part' | 'done' }>`
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin: 3px 0;
  border: 1.5px solid ${({ $state }) => ($state === 'open' ? 'var(--control-border, var(--border-strong))' : 'var(--color-accent)')};
  border-radius: 5px;
  background: ${({ $state }) => ($state === 'done' ? 'var(--color-accent)' : $state === 'part' ? 'color-mix(in srgb, var(--color-accent) 30%, transparent)' : 'transparent')};
  color: var(--on-accent, #15181d);
  html[data-theme='dark'] & { color: #10161a; }
`;

const Off = styled.span`
  min-height: 26px;
  line-height: 26px;
  font-weight: 400;
  color: var(--text-faint, var(--text-disabled));
`;

/* The habit's icon, left of its name, on a tile tinted with the accent */
const IconTile = styled.span`
  flex: none;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-soft, var(--color-accent));
`;

export interface HabitCardProps {
  habit: Habit;
  /** The week showing, Sunday to Saturday */
  days: string[];
  today: string;
  count: CountOn;
  setCount: (habit: Habit, day: string, count: number) => void;
  loaded: boolean;
  /** The one picked (Planning → Habits: its history shows): a light grey outline */
  chosen?: boolean;
  /** Weeks in a row its target was met (shown while above 0) */
  streak?: number;
  /** The goal it's part of, by name */
  goal?: string;
  onName: () => void;
  nameTitle?: string;
  menu?: { label: string; onSelect: () => void }[];
}

export function HabitCard({ habit: h, days, today, count, setCount, loaded, chosen = false, streak = 0, goal, onName, nameTitle, menu }: HabitCardProps) {
  const full = dayTarget(h);
  const onToday = count(h, today);
  const hasMeta = streak > 0 || !!goal;
  return (
    <Card $on={chosen} aria-label={h.name}>
      <CardHead>
        <IconTile aria-hidden="true"><Icon name="repeat" size={19} strokeWidth={1.8} /></IconTile>
        <NameBtn type="button" aria-pressed={chosen || undefined} title={nameTitle} onClick={onName}>
          <b>{h.name}</b>
        </NameBtn>
        {menu && <RowMenu label={`${h.name} options`} items={menu} />}
      </CardHead>
      {hasMeta && (
        <Meta>
          {streak > 0 && <span>{plural(streak, 'week', 'weeks')} in a row</span>}
          {goal && <span className="goal"><MaterialIcon $size={13} aria-hidden="true">target</MaterialIcon>{goal}</span>}
        </Meta>
      )}
      <Days $bare={!hasMeta} role="group" aria-label={`${h.name}, ${weekLabel(days)}`}>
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
                  onClick={() => setCount(h, day, nextCount(h, n))}>
                  <Square $state={n >= full ? 'done' : n > 0 ? 'part' : 'open'} aria-hidden="true">
                    {n >= full && (
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.4} strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                    )}
                  </Square>
                  {(full > 1 || n > full) && <span>{n}/{full}</span>}
                </TickBtn>
              )}
            </Day>
          );
        })}
      </Days>
      {/* Today's check-in in one tap, at the card's foot (the week showing must hold today) */}
      {days.includes(today) && (onToday >= full
        ? <WideButton type="button" $quiet disabled={!loaded} onClick={() => setCount(h, today, 0)}>Done today. Undo</WideButton>
        : <WideButton type="button" disabled={!loaded} onClick={() => setCount(h, today, full > 1 ? onToday + 1 : full)}>
          {full > 1 ? `Mark one done (${onToday} of ${full})` : 'Mark done for today'}
        </WideButton>)}
    </Card>
  );
}
