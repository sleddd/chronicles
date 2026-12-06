import styled from 'styled-components';
import { useNavigate } from 'react-router-dom';
import { cardLabel } from '../../styles/cardLabel.js';
import { WidgetHead } from '../../styles/widgetHead.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { DashPanel } from './FoldingDashPanel.js';
import { useHabits } from '../../hooks/useHabits.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { weekOf } from '../../utils/planner.js';
import { dayTarget, isDueOn, nextCount, weekProgress } from '../../utils/habits.js';

/* A day's habits as a flat list in the dashboards' look (TodayLists): the
   standard checkmark, the name, and how the week stands on the right
   ("2 of 3 this week", "Target met"): the habits due that day (exercise
   routines are not habits; they have their own Exercise schedule list). On the home
   dashboard it is a card of its own (`panel` gives it one on the Health dashboard); in the planner's day (`plain`) it sits
   under the day's tasks with a small heading. */

const SectionHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
  padding-bottom: 12px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-subtle);
  h2 { margin: 0; line-height: 30px; ${cardLabel} }
  button { padding: 0; border: none; background: none; font-family: var(--font-sans); font-size: 14px; font-weight: 500; color: var(--color-accent-link); cursor: pointer; }
  button:hover { text-decoration: underline; }
`;

const PlainHead = styled.h4`
  margin: 12px 4px 2px;
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-muted);
`;

const Row = styled.div<{ $plain?: boolean }>`
  display: flex;
  align-items: center;
  gap: ${({ $plain }) => ($plain ? '10px' : '14px')};
  min-height: ${({ $plain }) => ($plain ? '44px' : '52px')};
  ${({ $plain }) => ($plain ? 'padding: 0 4px;' : '')}
  & + & { border-top: 1px solid var(--border-faint); }
  font-family: var(--font-sans);
  font-size: ${({ $plain }) => ($plain ? '15px' : '16px')};
  color: var(--text-secondary);
  /* The home card: the tick and the name on the first line (the name wraps onto more lines as it
     needs), and the week's squares on a line of their own under the name, lined up with its text —
     so a narrow card never squeezes the name to a letter a line */
  &[data-home] {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas: 'tick name' 'week week';
    align-items: start;
    column-gap: 14px;
    padding-bottom: 14px;
  }
  &[data-home] > .ch-check, &[data-home] > label:first-child { grid-area: tick; margin-top: 14px; }
  &[data-home] > button { grid-area: name; }
  &[data-home] > [role='group'] { grid-area: week; }
  /* The habit circles a touch smaller than the standard 18px checkbox */
  .ch-check__box, .ch-check__box svg { width: 14px; height: 14px; }
`;

const Name = styled.button<{ $done: boolean }>`
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  font: inherit;
  color: ${({ $done }) => ($done ? 'var(--text-muted)' : 'var(--text-secondary)')};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const When = styled.span<{ $met: boolean }>`
  flex: none;
  font-size: 14px;
  color: ${({ $met }) => ($met ? 'var(--color-accent-soft)' : 'var(--text-muted)')};
`;

/* The home card: the week as seven squares to tick, Sunday to Saturday — a clear outline when
   empty, an accent square with its tick breaking out of the corner once done (no fill), today's
   outlined in the accent; days ahead can't be ticked */
const Squares = styled.span`
  /* The seven squares across the row: the first lined up with the tick's left edge, the last with
     the card's right edge, evenly spaced between */
  display: flex;
  justify-content: space-between;
  button {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 1.5px solid var(--control-border);
    border-radius: 4px;
    background: transparent;
    position: relative;
    color: var(--color-accent);
    cursor: pointer;
  }
  /* Easier to tap: the square looks the same, but answers a touch 24 × 32px around it (the
     squares are 25px apart, so neighbours never overlap) */
  button::before { content: ''; position: absolute; inset: -9.5px -5.5px; }
  button[data-today] { border-color: var(--color-accent-line); }
  /* Done: the drawn square (with its tick running out past the corner) stands in for the outline —
     drawn at 21.33px, so its square is the same 16px as the others */
  button[aria-pressed='true'] { position: relative; border-color: transparent; overflow: visible; }
  button[aria-pressed='true'] > svg { position: absolute; top: -2.67px; left: -2.67px; width: 21.33px; height: 21.33px; pointer-events: none; }
  button[aria-pressed='true']:hover:not(:disabled) { border-color: transparent; }
  button[data-part] { background: color-mix(in srgb, var(--color-accent-fill, var(--color-accent)) 40%, transparent); }
  button:hover:not(:disabled) { border-color: var(--color-accent); }
  button:disabled { opacity: 0.4; cursor: default; }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The days' initials (S M T W T F S) over the first habit's squares, each centred on its square;
   today's in the accent */
const DayLetters = styled.div`
  /* Spaced the same as the squares (each letter as wide as a square), so each sits over its own */
  display: flex;
  justify-content: space-between;
  margin-bottom: 6px;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  span { width: 16px; text-align: center; }
  span[data-today] { color: var(--color-accent-soft); }
`;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* "View all habits →" at the card's foot, ruled off from the rows */
const Foot = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  /* Room between the last habit's week and the line over the link */
  margin-top: 18px;
  padding: 16px 0 0;
  width: 100%;
  border: none;
  border-top: 1px solid var(--border-faint);
  background: none;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-secondary);
  cursor: pointer;
  &:hover { color: var(--color-accent-link); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Muted = styled.p`
  margin: 14px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

interface HabitsTodayProps {
  /** YYYY-MM-DD; today when left out */
  day?: string;
  /** `home` (the default): the home dashboard's card — every active habit, each with its week to tick.
   *  `panel`: a --bg-panel card of its own (the Health dashboard) with the habits due that day.
   *  `plain` (the Planner's day): no card title — a small heading, and nothing when no habit is due */
  variant?: 'home' | 'panel' | 'plain';
}

export function HabitsToday({ day, variant = 'home' }: HabitsTodayProps) {
  const home = variant === 'home';
  const plain = variant === 'plain';
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const { habits, count, setCount, loaded } = useHabits();
  const today = toDateStr(new Date());
  const on = day ?? today;
  const week = weekOf(on);
  // The home card lists every active habit, due today or not (one set for other weekdays used to be
  // missing from it); the planner's day and the Health dashboard keep to the ones due that day
  const due = home ? habits : habits.filter(h => isDueOn(h, on));
  // "Today · 1 of 3" counts only the habits due today, whatever the card lists
  const dueToday = due.filter(h => isDueOn(h, on));
  let doneToday = 0;

  const rows = due.map(h => {
    const n = count(h, on);
    const full = dayTarget(h);
    const wp = weekProgress(h, week, count);
    const done = n >= full;
    if (done && isDueOn(h, on)) doneToday++;
    return (
      <Row key={h.id} $plain={plain} data-home={home ? '' : undefined}>
        <Checkbox checked={done} disabled={!loaded || on > today}
          aria-label={done ? `Mark "${h.name}" not done` : `Mark "${h.name}" done`}
          onChange={() => setCount(h, on, nextCount(h, n))} />
        {/* The home card shows the whole name, on as many lines as it needs (never cut off with "…") */}
        <Name type="button" $done={done} onClick={() => openInJournal(h.id)}
          style={home ? { whiteSpace: 'normal', overflow: 'visible', overflowWrap: 'anywhere', lineHeight: 1.35, padding: '10px 0' } : undefined}>
          {h.name}{full > 1 ? ` · ${n} of ${full}` : ''}
        </Name>
        {home ? (
          // The week, a square a day: tap one to tick that day (again to add one more, then to clear it)
          <div role="group" aria-label={`${h.name}: ${wp.done} of ${wp.target} this week`}>
          {/* The days' initials over the first habit's squares only */}
          {h.id === due[0].id && (
            <DayLetters aria-hidden="true">
              {week.map((d, i) => <span key={d} data-today={d === today ? '' : undefined}>{DAY_NAMES[i][0]}</span>)}
            </DayLetters>
          )}
          <Squares>
            {week.map((d, i) => {
              const dn = count(h, d);
              return (
                <button key={d} type="button" aria-pressed={dn >= full} data-part={dn > 0 && dn < full ? '' : undefined}
                  data-today={d === today ? '' : undefined} disabled={!loaded || d > today}
                  aria-label={`${DAY_NAMES[i]}${d === today ? ' (today)' : ''}: ${dn >= full ? 'done' : dn > 0 ? `${dn} of ${full}` : 'not done'}`}
                  title={`${DAY_NAMES[i]}${d === today ? ' (today)' : ''}`}
                  onClick={() => setCount(h, d, nextCount(h, dn))}>
                  {/* Done: the square with its tick breaking out of the top-right corner, like the app's check-circle */}
                  {dn >= full && (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                      <path d="M9 11l3 3L22 4" />
                    </svg>
                  )}
                </button>
              );
            })}
          </Squares>
          </div>
        ) : <When $met={wp.met}>{wp.met ? 'Target met' : `${wp.done} of ${wp.target} this week`}</When>}
      </Row>
    );
  });

  if (plain) return due.length === 0 ? null : <div aria-label="Habits"><PlainHead>Habits</PlainHead>{rows}</div>;
  // The home dashboard's card: the mockup's head (icon, name, "Today · 1 of 3"), rows with the week's
  // squares, and a link to the Habits page at its foot
  if (home) return (
    <section aria-label="Habits">
      <WidgetHead>
        <div className="title">
          {/* The same icon as the Habits shortcut (VIEW_ICONS in utils/shortcuts.ts) */}
          <MaterialIcon $size={24} aria-hidden="true">repeat</MaterialIcon>
          <h2>Habits</h2>
        </div>
        {dueToday.length > 0 && <span className="aside">Today · {doneToday} of {dueToday.length}</span>}
      </WidgetHead>
      {due.length === 0 ? <Muted>No habits yet. Add one in Health.</Muted> : rows}
      <Foot type="button" onClick={() => navigate('/health/habits')}>View all habits <Icon name="arrow-right" size={16} strokeWidth={1.8} /></Foot>
    </section>
  );
  return (
    <DashPanel aria-label="Habits">
      <SectionHead>
        <h2>Habits</h2>
        <button type="button" onClick={() => navigate('/health/habits')}>Habits</button>
      </SectionHead>
      {due.length === 0 ? <Muted>{habits.length > 0 ? 'No habits due today.' : 'No habits yet. Add one in Health.'}</Muted> : rows}
    </DashPanel>
  );
}
