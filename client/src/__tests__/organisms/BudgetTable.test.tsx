import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';
import { BudgetTable } from '@/components/organisms/BudgetTable';

const MONTH = '2026-12';
const meta = { createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
const categories = [
  { id: 'home', name: 'Housing', monthlyPlannedCents: 150_000, order: 0, ...meta },
  { id: 'food', name: 'Groceries', monthlyPlannedCents: 40_000, order: 1, ...meta },
];
// Rent is a bill in Housing; $120 of groceries is spending
const bills = [{ id: 'rent', name: 'Rent', amountCents: 140_000, frequency: 'monthly', dueDate: '2026-12-01', categoryId: 'home', kind: 'bill', status: 'active', payments: [], ...meta }];
const expenses = [{ id: 'e1', date: '2026-12-03', description: 'Market', amountCents: 12_000, categoryId: 'food', ...meta }];

function show(incomeCents: number | null, onSetIncome = vi.fn()) {
  renderWithTheme(<BudgetTable categories={categories as never} bills={bills as never} expenses={expenses as never}
    month={MONTH} incomeCents={incomeCents} onSetIncome={onSetIncome} onSave={vi.fn()} onDelete={vi.fn()} />);
  return onSetIncome;
}

describe('BudgetTable', () => {
  beforeEach(() => { try { localStorage.setItem('finance-by-category-open-v1', '1'); } catch { /* none */ } });

  it('weighs the month’s income against what’s budgeted', () => {
    show(200_000);
    const budget = screen.getByRole('region', { name: 'Budget' });
    expect(within(budget).getByText('Income')).toBeTruthy();
    expect(within(budget).getByText('$2,000.00')).toBeTruthy();
    expect(within(budget).getByText('Budgeted')).toBeTruthy();
    expect(within(budget).getByText('$1,900.00')).toBeTruthy();
    expect(within(budget).getByText('Surplus')).toBeTruthy();
    expect(within(budget).getByText('$100.00')).toBeTruthy();
    expect(within(budget).getByText('Bills this month')).toBeTruthy();
    expect(within(budget).getByText('$1,400.00')).toBeTruthy();
  });

  it('calls it a shortfall when more is budgeted than comes in', () => {
    show(150_000);
    const budget = screen.getByRole('region', { name: 'Budget' });
    expect(within(budget).getByText('Shortfall')).toBeTruthy();
    expect(within(budget).getByText('$400.00')).toBeTruthy();
  });

  it('asks for the income before it is set, and saves what is typed', () => {
    const onSetIncome = show(null);
    fireEvent.click(screen.getByText('Set income'));
    fireEvent.change(screen.getByLabelText('Income a month'), { target: { value: '$3,250.50' } });
    fireEvent.click(screen.getByText('Save income'));
    expect(onSetIncome).toHaveBeenCalledWith(325_050);
  });

  it('shows each category’s bills and spending as one Spent figure against what’s budgeted', () => {
    show(200_000);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Category', 'Budgeted', 'Spent', 'Left']);
    const housing = within(table).getByText('Housing').closest('[role="row"]') as HTMLElement;
    expect(within(housing).getByText('$1,400.00')).toBeTruthy();
    expect(within(housing).getByText('$100.00')).toBeTruthy();
    const food = within(table).getByText('Groceries').closest('[role="row"]') as HTMLElement;
    expect(within(food).getByText('$120.00')).toBeTruthy();
    expect(within(food).getByText('$280.00')).toBeTruthy();
  });
});
