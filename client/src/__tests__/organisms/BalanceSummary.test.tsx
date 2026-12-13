import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';
import { BalanceSummary } from '@/components/organisms/BalanceSummary';
import { todayStr, addDays, addMonthsClamped } from '@/utils/finance';

describe('BalanceSummary', () => {
  it('shows the balance, this month’s bills paid and left to pay, and what’s left after them', () => {
    const today = todayStr();
    const month = today.slice(0, 7);
    const monthEnd = addDays(addMonthsClamped(`${month}-01`, 1), -1);
    const meta = { createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' };
    const bills = [
      // Paid this month: $50
      { id: 'a', name: 'Phone', kind: 'bill', amountCents: 5_000, frequency: 'monthly', dueDate: `${month}-01`, status: 'active',
        payments: [{ forDue: `${month}-01`, paidOn: `${month}-01`, amountCents: 5_000 }], ...meta },
      // Still due by the month's end: $200
      { id: 'b', name: 'Insurance', kind: 'bill', amountCents: 20_000, frequency: 'monthly', dueDate: monthEnd, status: 'active', payments: [], ...meta },
    ];
    // Set long ago so the payment doesn't come off it
    renderWithTheme(<BalanceSummary snapshot={{ amountCents: 100_000, setAt: '2099-01-01T00:00:00Z' }} bills={bills as never} expenses={[]} onSet={vi.fn()} />);
    const box = screen.getByRole('region', { name: 'Balance and bills' });
    const cell = (label: string) => within(box).getByText(label).parentElement as HTMLElement;
    expect(within(cell('Current balance')).getByText('$1,000.00')).toBeTruthy();
    expect(within(cell('Bills paid')).getByText('$50.00')).toBeTruthy();
    expect(within(cell('Bills left to pay')).getByText('$200.00')).toBeTruthy();
    expect(within(cell('Left after bills')).getByText('$800.00')).toBeTruthy();
  });
});
