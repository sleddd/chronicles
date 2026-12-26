import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => mockNavigate }));

const routine = (id: number, name: string, minutes: number, exerciseType = 'yoga') => ({ id, name, minutes, exerciseType, items: [], days: [], times: [], trainingCategory: '', active: true });
const slot = (r: ReturnType<typeof routine>, time: string) => ({ routine: r, time, key: `${r.id}|d|${time}` });
const state = vi.hoisted(() => ({ done: new Set<string>(), setDone: vi.fn(async () => {}), open: vi.fn(), apply: vi.fn(), entries: [] as unknown[] }));
const yoga = routine(1, 'Yoga', 10);
const workout = routine(2, 'Exercise', 0, 'other');
const walk = routine(3, 'Gentle Walking', 40, 'walking');
const slots = [slot(yoga, '07:00'), slot(workout, '07:00'), slot(walk, '19:00')];

vi.mock('@/hooks/useRoutineChecklist', () => ({
  useRoutineChecklist: () => ({
    routines: [yoga, workout, walk], slots,
    groups: [{ time: '07:00', slots: slots.slice(0, 2) }, { time: '19:00', slots: slots.slice(2) }],
    done: state.done.size, total: slots.length, isDone: (s: { key: string }) => state.done.has(s.key),
    doneItems: () => [], doneAt: () => undefined, setDone: state.setDone, busy: null, error: null,
  }),
}));
vi.mock('@/components/organisms/HealthQuickLog', () => ({ QuickExerciseCard: () => <div>quick log</div> }));
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => state.open }));
vi.mock('@/hooks/useAiReady', () => ({ useAiReady: () => false }));
vi.mock('@/hooks/useTimeTracking', () => ({ useNow: () => new Date() }));
vi.mock('@/stores/timeStore', () => ({ useTimeStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ sessions: [], loaded: true, apply: state.apply }) }));
vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ decryptedEntries: state.entries, allTopics: [{ id: 9, name: 'Exercise' }] }),
}));

import { ExerciseTab } from '@/components/organisms/today/ExerciseTab';
import { toDateStr } from '@/utils/dateUtils';

const view = () => render(<MemoryRouter><ExerciseTab /></MemoryRouter>);
beforeEach(() => { state.done.clear(); state.entries = []; state.setDone.mockClear(); state.apply.mockClear(); mockNavigate.mockClear(); });

describe('the Exercise tab', () => {
  it('lists today’s schedule under its times of day, with what is planned', () => {
    view();
    const card = within(screen.getByRole('region', { name: 'Exercise schedule' }));
    expect(card.getByText('0 of 3 done · 50 min planned')).toBeInTheDocument();
    const morning = within(card.getByRole('group', { name: 'Morning, 7:00 AM' }));
    expect(morning.getByText('7:00 AM · 10 min')).toBeInTheDocument();
    expect(morning.getByText('Yoga', { selector: 'b' })).toBeInTheDocument();
    // No minutes set on a routine: Set time opens it
    fireEvent.click(morning.getByRole('button', { name: 'Set time' }));
    expect(state.open).toHaveBeenCalledWith(2);
    expect(card.getByRole('group', { name: 'Evening, 7:00 PM' })).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: /Edit schedule/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/health/exercise/schedule');
  });

  it('a tick marks the session done, and Start times it', () => {
    view();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Yoga done' }));
    expect(state.setDone).toHaveBeenCalledWith(slots[0], true);
    fireEvent.click(screen.getByRole('button', { name: 'Start a timer on Gentle Walking' }));
    expect(state.apply).toHaveBeenCalledTimes(1);
  });

  it('adds up what was moved today from the Exercise entries', () => {
    const today = toDateStr(new Date());
    state.entries = [
      { id: 50, createdAt: new Date(), metadata: { _taxonomyId: 9, _customFields: { performedDate: today, duration: '30', distance: '2', distanceUnit: 'miles', calories: '120' } } },
      { id: 51, createdAt: new Date(), metadata: { _taxonomyId: 9, _customFields: { performedDate: '2020-01-01', duration: '90' } } },
    ];
    view();
    const side = within(screen.getByRole('region', { name: 'Moved today' }));
    // A session logged by hand counts, whether or not the schedule was ticked
    expect(side.getByText('1 · 0 of 3 scheduled')).toBeInTheDocument();
    expect(side.getByText('30 of 50 min')).toBeInTheDocument();
    expect(side.getByText('2 mi')).toBeInTheDocument();
    expect(side.getByText('120 burned')).toBeInTheDocument();
  });
});
