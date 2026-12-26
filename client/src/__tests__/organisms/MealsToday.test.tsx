import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ entries: [] as unknown[], open: vi.fn() }));
vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ decryptedEntries: state.entries, allTopics: [{ id: 3, name: 'Meals' }] }),
}));
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => state.open }));

import { MealsToday } from '@/components/organisms/today/MealsToday';
import { toDateStr } from '@/utils/dateUtils';

const today = toDateStr(new Date());
const meal = (id: number, name: string, fields: Record<string, unknown>) => ({
  id, content: `<p>${name}</p>`, createdAt: new Date(), updatedAt: new Date(),
  metadata: { _taxonomyId: 3, _customFields: { mealDescription: name, consumedDate: today, ...fields } },
});

describe('today’s meals on the Meals tab', () => {
  it('nothing logged: zero calories and a line saying so', () => {
    state.entries = [];
    render(<MemoryRouter><MealsToday /></MemoryRouter>);
    expect(screen.getByText('Nothing logged yet today.')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('adds up the day’s calories, splits them by protein, carbs and fat, and lists what was logged', () => {
    state.entries = [
      meal(1, 'Oatmeal', { mealType: 'breakfast', calories: '300', protein: '10', carbs: '50', fat: '5' }),
      meal(2, 'Chicken salad', { mealType: 'lunch', calories: '450', protein: '40', carbs: '10', fat: '25' }),
      meal(3, 'Vitamin D', { mealType: 'supplement' }),
    ];
    render(<MemoryRouter><MealsToday /></MemoryRouter>);
    expect(screen.getByText('750')).toBeInTheDocument();
    expect(screen.getByText('2 items logged')).toBeInTheDocument();
    // 50 g protein = 200 kcal, 60 g carbs = 240, 30 g fat = 270: of 710
    expect(screen.getByText('50 g · 28%')).toBeInTheDocument();
    expect(screen.getByText('30 g · 38%')).toBeInTheDocument();
    expect(screen.queryByText('Vitamin D')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Chicken salad/ }));
    expect(state.open).toHaveBeenCalledWith(2);
  });
});
