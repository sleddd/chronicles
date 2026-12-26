import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const doses = vi.hoisted(() => ({ day: '', shiftDay: vi.fn() }));
vi.mock('@/hooks/useOpenInJournal', () => ({ useNewEntryInJournal: () => vi.fn(), useOpenInJournal: () => vi.fn() }));
vi.mock('@/hooks/useTodayDoses', () => ({ useTodayDoses: () => doses }));
vi.mock('@/stores/entriesStore', () => ({ useEntriesStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ featureFlags: {} }) }));
// Each tab has its own tests (TodayTabs.test.tsx; the Agenda is Today's Plan): here, which one shows
vi.mock('@/components/organisms/DayGlance', () => ({ DayGlance: ({ page }: { page?: boolean }) => <div>agenda {page ? 'on the page' : 'as a card'}</div> }));
vi.mock('@/components/organisms/today/MealsToday', () => ({ MealsToday: () => <div>today’s meals</div> }));
vi.mock('@/components/organisms/today/ExerciseTab', () => ({ ExerciseTab: () => <div>exercise schedule and quick log</div> }));
vi.mock('@/components/organisms/HealthQuickLog', () => ({ QuickLog: ({ meal, exercise, symptom, day }: { meal?: boolean; exercise?: boolean; symptom?: boolean; day?: string }) => <div data-testid="quick-log" data-day={day}>quick log:{meal ? ' meal' : ''}{exercise ? ' exercise' : ''}{symptom === false ? '' : ' symptom'}</div> }));
vi.mock('@/components/organisms/today/TodayMenu', () => ({ TodayMenu: () => <div>on the menu</div> }));
vi.mock('@/components/organisms/WellnessCheckIn', () => ({ WellnessCheckIn: ({ variant, expanded }: { variant: string; expanded?: boolean }) => <div>wellness check-in ({variant}{expanded ? ', expanded' : ''})</div> }));
vi.mock('@/components/organisms/today/FocusTab', async () => {
  const { TodayStatus } = await import('@/components/organisms/today/todayParts');
  return { FocusTab: () => <div>focus<TodayStatus>1/4 priorities</TodayStatus></div> };
});
vi.mock('@/components/organisms/today/HabitsTab', () => ({ HabitsTab: ({ day }: { day: string }) => <div>habits {day}</div> }));
vi.mock('@/components/organisms/today/MedsTab', () => ({ MedsTab: ({ symptom, day }: { symptom?: boolean; day?: string }) => <div>meds {symptom === false ? 'without symptoms' : 'with symptoms'}{day ? ` ${day}` : ''}</div> }));
vi.mock('@/components/organisms/today/WinsTab', () => ({ WinsTab: () => <div>wins</div> }));
vi.mock('@/components/organisms/today/ListsTab', () => ({ ListsTab: ({ show }: { show: string }) => <div>lists ({show})</div> }));

import { MedsWidget, TodayPanel, TodayWidget } from '@/components/organisms/today/TodayPanel';
import { toDateStr } from '@/utils/dateUtils';
import { addDays } from '@/utils/planner';

const today = toDateStr(new Date());
const panel = (medsOn = true, route = '/dashboard') => render(
  <MemoryRouter initialEntries={[route]}>
    <TodayPanel financeOn={false} medsOn={medsOn} exerciseOn shoppingShow="latest" onShoppingShow={vi.fn()} />
  </MemoryRouter>,
);

beforeEach(() => { doses.day = today; doses.shiftDay.mockReset(); });

describe('the dashboard’s tab view', () => {
  it('opens on the Agenda, as its own card (its head holds the date changer), with a tab for each of the day’s widgets', () => {
    panel();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Agenda', 'Priorities', 'Habits', 'Check-in', 'Meds', 'Exercise', 'Eat', 'Shop', 'Wins']);
    // The tabs lead: no date row over them
    expect(screen.queryByRole('button', { name: 'Previous day' })).toBeNull();
    expect(screen.getByText('agenda as a card')).toBeInTheDocument();
  });

  it('a tab shows its widget, one at a time, and where it stands at the end of the tabs’ row', () => {
    panel();
    fireEvent.click(screen.getByRole('tab', { name: 'Priorities' }));
    expect(screen.queryByText('agenda as a card')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1/4 priorities');
    fireEvent.click(screen.getByRole('tab', { name: 'Shop' }));
    expect(screen.getByText('lists (latest)')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('Wellness is the check-in as a page of its own', () => {
    panel(true, '/dashboard?tab=wellness');
    expect(screen.getByText('wellness check-in (page)')).toBeInTheDocument();
  });

  it('Meds gets the day and how to change it: its picker sits by the doses, not over the tabs', () => {
    panel(true, '/dashboard?tab=meds');
    expect(screen.getByText(`meds with symptoms ${today}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous day' })).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('Exercise has today’s schedule and the exercise log; Meals the meal log and today’s menu', () => {
    panel(true, '/dashboard?tab=exercise');
    expect(screen.getByText('exercise schedule and quick log')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Eat' }));
    expect(screen.getByText('quick log: meal')).toBeInTheDocument();
    expect(screen.getByText('today’s meals')).toBeInTheDocument();
    expect(screen.getByText('on the menu')).toBeInTheDocument();
  });

  it('no Meds tab while medications are switched off', () => {
    panel(false, '/dashboard?tab=meds');
    expect(screen.queryByRole('tab', { name: 'Meds' })).not.toBeInTheDocument();
    expect(screen.getByText('agenda as a card')).toBeInTheDocument();
  });

  it('the day is the address’s (?day=), today without one, and the doses follow it back', () => {
    const { unmount } = panel(true, '/dashboard?tab=habits');
    expect(screen.getByText(`habits ${today}`)).toBeInTheDocument();
    unmount();
    panel(true, `/dashboard?tab=habits&day=${addDays(today, -1)}`);
    expect(screen.getByText(`habits ${addDays(today, -1)}`)).toBeInTheDocument();
    expect(doses.shiftDay).toHaveBeenCalledWith(-1);
  });
});

describe('Eat: the day the quick meal log saves to', () => {
  it('names no day while today shows, so a page left open past midnight logs to the new day; a past day is named', () => {
    const { unmount } = panel(true, '/dashboard?tab=meals');
    expect(screen.getByTestId('quick-log')).not.toHaveAttribute('data-day');
    unmount();
    panel(true, `/dashboard?tab=meals&day=${addDays(today, -1)}`);
    expect(screen.getByTestId('quick-log')).toHaveAttribute('data-day', addDays(today, -1));
  });
});

describe('the same widgets in the laid-out dashboard', () => {
  it('a widget has its title row, with where it stands at its right', async () => {
    const { FocusTab } = await import('@/components/organisms/today/FocusTab');
    render(<TodayWidget icon="target" title="Today’s Focus"><FocusTab /></TodayWidget>);
    const card = screen.getByRole('region', { name: 'Today’s Focus' });
    expect(card).toHaveTextContent('focus');
    expect(card.querySelector('.aside')).toHaveTextContent('1/4 priorities');
  });

  it('the Meds widget shows the doses without the symptom logger (the Quick log card has it)', () => {
    render(<MedsWidget />);
    expect(screen.getByText('meds without symptoms')).toBeInTheDocument();
  });
});
