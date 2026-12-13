import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';

const save = vi.fn().mockResolvedValue({ id: 'x' });
let records: unknown[] = [];
vi.mock('@/hooks/useFinance', () => ({ useFinance: () => ({ records, status: 'ready', save, remove: vi.fn() }) }));
vi.mock('@/components/organisms/FinanceShell', () => ({ FinanceShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { FinanceDebtsView } from '@/views/FinanceDebtsView';

describe('Debts', () => {
  beforeEach(() => { save.mockClear(); records = []; });

  it('adds a debt with its principal', () => {
    renderWithTheme(<FinanceDebtsView />);
    fireEvent.change(screen.getByLabelText('Debt name'), { target: { value: 'Card' } });
    fireEvent.change(screen.getByLabelText('Principal'), { target: { value: '$1,200' } });
    fireEvent.click(screen.getByText('Add debt'));
    expect(save).toHaveBeenCalledWith({ kind: 'debt', name: 'Card', startCents: 120000, paymentPeriod: 'month', entries: [] });
  });

  it('keeps the interest rate, payment and how often', () => {
    renderWithTheme(<FinanceDebtsView />);
    fireEvent.change(screen.getByLabelText('Debt name'), { target: { value: 'Car loan' } });
    fireEvent.change(screen.getByLabelText('Principal'), { target: { value: '10000' } });
    fireEvent.change(screen.getByLabelText('Interest rate, % a year'), { target: { value: '6%' } });
    fireEvent.change(screen.getByLabelText('Number of payments'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('How often a payment is due'), { target: { value: 'month' } });
    fireEvent.click(screen.getByText('Add debt'));
    expect(save).toHaveBeenCalledWith({
      kind: 'debt', name: 'Car loan', startCents: 1_000_000, aprPct: 6, paymentPeriod: 'month', paymentCount: 60, entries: [],
    });
  });

  it('says what is missing instead of doing nothing', () => {
    renderWithTheme(<FinanceDebtsView />);
    fireEvent.change(screen.getByLabelText('Debt name'), { target: { value: 'Car loan' } });
    fireEvent.click(screen.getByText('Add debt'));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the principal');
  });

  it('shows a debt’s plan: payment, number of payments and the total paid at the end', () => {
    records = [{ id: 'd1', kind: 'debt', name: 'Car loan', startCents: 1_000_000, aprPct: 6, paymentCount: 60, paymentPeriod: 'month', entries: [] }];
    renderWithTheme(<FinanceDebtsView />);
    const card = screen.getByLabelText('Car loan');
    expect(within(card).getByText('$193.33')).toBeTruthy();
    expect(within(card).getByText('60')).toBeTruthy();
    expect(within(card).getByText('5 years')).toBeTruthy();
    expect(within(card).getByText('Total paid at the end')).toBeTruthy();
  });

  it('warns when the payment never covers the interest', () => {
    records = [{ id: 'd1', kind: 'debt', name: 'Card', startCents: 1_000_000, aprPct: 24, paymentCents: 15_000, paymentPeriod: 'month', entries: [] }];
    renderWithTheme(<FinanceDebtsView />);
    expect(screen.getByRole('status')).toHaveTextContent('never be paid off');
  });
});
