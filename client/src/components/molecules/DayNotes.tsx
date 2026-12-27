import styled from 'styled-components';
import { formatCents } from '../../utils/finance.js';
import type { Holiday } from '../../utils/holidays.js';

/*
 * What a day is or has due, over its list of items: its holidays, then its bills, a plain italic line
 * each. Shared by Today's Plan and the Calendar's day.
 */

const Line = styled.p`
  margin: 16px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  font-style: italic;
  color: var(--text-muted);
  & + & { margin-top: 6px; }
  button { padding: 0; border: none; background: none; font: inherit; color: inherit; cursor: pointer; text-align: left; }
  button:hover { color: var(--color-accent-link); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

interface DueBill { name: string; amountCents: number }

export function DayNotes<Bill extends DueBill>({ holidays, bills, billKey, onBillClick }: {
  holidays: Holiday[];
  bills: Bill[];
  billKey: (bill: Bill) => string;
  onBillClick?: (bill: Bill) => void;
}) {
  return (
    <>
      {holidays.map(h => <Line key={h.name}>{h.name} · {h.federal ? 'Federal holiday' : 'Holiday'}</Line>)}
      {bills.map(b => (
        <Line key={billKey(b)}>
          <button type="button" onClick={() => onBillClick?.(b)}>{b.name} · {formatCents(b.amountCents)} due</button>
        </Line>
      ))}
    </>
  );
}
