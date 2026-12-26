import styled, { css } from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { toDateStr } from '../../../utils/dateUtils.js';
import { addDays } from '../../../utils/planner.js';

/* ‹ Thu, Dec 10, 2026 ›: step a day at a time, or tap the date for the calendar (its own
   <input type="date"> lies invisibly over it). Never a day ahead of today. */
const Row = styled.div<{ $outlined?: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-family: var(--font-sans);
  & > button { flex: none; display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: none; border-radius: 50%; background: none; color: var(--text-muted); cursor: pointer; }
  & > button:disabled { opacity: 0.4; cursor: default; }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  & > label { position: relative; padding: 0 4px; font-size: 15px; color: var(--text-secondary); white-space: nowrap; cursor: pointer; }
  & > label:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 4px; }
  & > label > input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  & > label > input::-webkit-calendar-picker-indicator { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; cursor: pointer; }
  /* On its own over a tab's content (Habits): an outlined pill */
  ${({ $outlined }) => $outlined && css`
    height: 40px;
    margin-bottom: 16px;
    padding: 0 2px;
    border: 1px solid var(--border-control, var(--border-card));
    border-radius: 999px;
  `}
`;

export function DayStepper({ day, onDay, outlined }: { day: string; onDay: (day: string) => void; outlined?: boolean }) {
  const today = toDateStr(new Date());
  return (
    <Row $outlined={outlined} role="group" aria-label="Day">
      <button type="button" aria-label="Previous day" onClick={() => onDay(addDays(day, -1))}><Icon name="chevron-left" size={18} strokeWidth={2} /></button>
      <label>
        <span aria-hidden="true">{day === today ? 'Today' : new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</span>
        <input type="date" aria-label="Pick a day" value={day} max={today}
          onChange={event => { const next = event.target.value; if (/^\d{4}-\d{2}-\d{2}$/.test(next)) onDay(next > today ? today : next); }} />
      </label>
      <button type="button" aria-label="Next day" disabled={day >= today} onClick={() => onDay(addDays(day, 1))}><Icon name="chevron-right" size={18} strokeWidth={2} /></button>
    </Row>
  );
}
