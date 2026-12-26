import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ entries: [] as unknown[], habits: [] as unknown[], counts: {} as Record<string, number> }));
vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ decryptedEntries: state.entries, allTopics: [{ id: 9, name: 'Exercise' }] }),
}));
vi.mock('@/hooks/useHabits', () => ({
  useHabits: () => ({ habits: state.habits, count: (habit: { id: number }, day: string) => state.counts[`${habit.id}:${day}`] ?? 0, loaded: true }),
}));
// The panels fold: here, just their content
vi.mock('@/components/organisms/FoldingDashPanel', () => ({
  DashPanel: ({ children, ...rest }: { children: React.ReactNode }) => <section {...rest}>{children}</section>,
  DashPanelHead: ({ title }: { title: React.ReactNode }) => <h2>{title}</h2>,
}));

import { ExerciseStats } from '@/components/organisms/ExerciseStats';
import { HabitStats } from '@/components/organisms/HabitStats';
import { toDateStr } from '@/utils/dateUtils';

const today = toDateStr(new Date());
const session = (id: number, fields: Record<string, unknown>) => ({ id, createdAt: new Date(), metadata: { _taxonomyId: 9, _customFields: { performedDate: today, ...fields } } });

describe('the Health dashboard’s Exercise stats', () => {
  it('says so when nothing was logged in the last 30 days', () => {
    state.entries = [];
    render(<MemoryRouter><ExerciseStats /></MemoryRouter>);
    expect(screen.getByText(/No exercise logged in the last 30 days/)).toBeInTheDocument();
  });

  it('adds up today, the week and the month, and lists the week by activity', () => {
    state.entries = [
      session(1, { exerciseType: 'walking', duration: '30', distance: '2', distanceUnit: 'miles', calories: '120' }),
      session(2, { exerciseType: 'yoga', duration: '45' }),
      session(3, { exerciseType: 'walking', duration: '90', performedDate: '2020-01-01' }),
    ];
    render(<MemoryRouter><ExerciseStats /></MemoryRouter>);
    const panel = within(screen.getByRole('region', { name: 'Exercise' }));
    // 75 minutes today and this week
    expect(panel.getAllByText('1 h 15')).toHaveLength(2);
    expect(panel.getByText('2 sessions')).toBeInTheDocument();
    expect(panel.getByText('120')).toBeInTheDocument();
    const list = within(panel.getByRole('list', { name: 'This week by activity' }));
    expect(list.getByText('Yoga')).toBeInTheDocument();
    expect(list.getByText('1 session · 30 min')).toBeInTheDocument();
  });
});

describe('the Health dashboard’s Habits stats', () => {
  const habit = (id: number, name: string) => ({ id, name, target: 1, period: 'day', days: [], active: true, category: '', goalId: null });

  it('says so with no habits', () => {
    state.habits = [];
    render(<MemoryRouter><HabitStats /></MemoryRouter>);
    expect(screen.getByText(/No habits yet/)).toBeInTheDocument();
  });

  it('counts what is done today and shows each habit’s week', () => {
    state.habits = [habit(1, 'Stretch'), habit(2, 'Read')];
    state.counts = { [`1:${today}`]: 1 };
    render(<MemoryRouter><HabitStats /></MemoryRouter>);
    const panel = within(screen.getByRole('region', { name: 'Habits' }));
    expect(panel.getByText('of 2 done')).toBeInTheDocument();
    const list = within(panel.getByRole('list', { name: 'Each habit this week' }));
    expect(list.getByText('1 of 7 this week')).toBeInTheDocument();
    expect(list.getByText('0 of 7 this week')).toBeInTheDocument();
  });
});
