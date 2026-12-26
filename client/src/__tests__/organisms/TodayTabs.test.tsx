import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => mockNavigate }));

const state = vi.hoisted(() => ({
  priorities: [] as { id: string; text: string; done: boolean }[],
  wins: [] as { id: string; text: string }[],
  write: vi.fn(async (): Promise<boolean> => true), add: vi.fn(async (): Promise<boolean> => true), create: vi.fn(async (): Promise<boolean> => true),
  winWrite: vi.fn(async (): Promise<boolean> => true), winAdd: vi.fn(async (): Promise<boolean> => true),
  startFor: vi.fn(async () => {}),
  entries: [] as unknown[],
  save: vi.fn(async () => true),
  setCount: vi.fn(),
  counts: {} as Record<string, number>,
  open: vi.fn(), newEntry: vi.fn(),
  tasks: [] as unknown[],
  timeApply: vi.fn(),
  createEntry: vi.fn(async () => 99 as number | null),
  asNeeded: [] as { id: number; name: string; dosage: string }[], take: vi.fn(async () => {}),
}));
vi.mock('@/hooks/usePriorityList', () => ({ usePriorityList: () => ({ items: state.priorities, write: state.write, add: state.add }) }));
vi.mock('@/hooks/useWinsList', () => ({ useWinsList: () => ({ items: state.wins, topicId: 5, write: state.winWrite, add: state.winAdd, startNew: state.create }) }));
vi.mock('@/hooks/useStartTimerFor', () => ({ useStartTimerFor: () => state.startFor }));
vi.mock('@/hooks/useAsNeededDoses', () => ({
  useAsNeededDoses: () => ({ meds: state.asNeeded, isToday: true, takenOf: () => [], take: state.take, remove: vi.fn(), busy: null, error: '' }),
}));
vi.mock('@/hooks/useCreateEntry', () => ({ useCreateEntry: () => state.createEntry }));
vi.mock('@/stores/entriesStore', () => {
  const store = () => ({ decryptedEntries: state.entries, allTopics: [{ id: 6, name: 'Shopping List' }, { id: 7, name: 'Medication' }] });
  return { useEntriesStore: Object.assign((sel: (s: Record<string, unknown>) => unknown) => sel(store()), { getState: store }) };
});
vi.mock('@/stores/timeStore', () => ({ useTimeStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ sessions: [], loaded: true, apply: state.timeApply }) }));
vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => ({ encryptNewPost: vi.fn() }) }));
vi.mock('@/hooks/useHabits', () => ({
  useHabits: () => ({
    habits: [{ id: 11, name: 'One exercise a day', target: 1, period: 'day', days: [], active: true, category: '', goalId: null }],
    count: (habit: { id: number }, day: string) => state.counts[`${habit.id}:${day}`] ?? 0,
    setCount: state.setCount, loaded: true, habitTopicId: 4,
  }),
}));
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => state.open, useNewEntryInJournal: () => state.newEntry }));
vi.mock('@/hooks/usePlanData', () => ({ usePlanData: () => ({ tasks: state.tasks, goals: [], milestones: [] }) }));
vi.mock('@/hooks/useSaveFields', () => ({ useSaveFields: () => state.save }));
vi.mock('@/hooks/useTimeTracking', () => ({ useNow: () => new Date(), useRunningTimer: () => ({ running: null, elapsedMs: 0, stop: vi.fn() }) }));
vi.mock('@/services/flashNotice', () => ({ showFlash: vi.fn() }));

import { FocusTab } from '@/components/organisms/today/FocusTab';
import { HabitsTab } from '@/components/organisms/today/HabitsTab';
import { ListsTab } from '@/components/organisms/today/ListsTab';
import { MedsTab } from '@/components/organisms/today/MedsTab';
import { WinsTab } from '@/components/organisms/today/WinsTab';
import { showFlash } from '@/services/flashNotice';
import { TodayStatusSlot } from '@/components/organisms/today/todayParts';
import { toDateStr } from '@/utils/dateUtils';

// Where a tab says where it stands: a place of its own here, as the tab view's head or a widget's title row gives it
const slot = document.body.appendChild(document.createElement('div'));
const view = (node: React.ReactNode) => render(<MemoryRouter><TodayStatusSlot.Provider value={slot}>{node}</TodayStatusSlot.Provider></MemoryRouter>);
const today = toDateStr(new Date());

beforeEach(() => {
  vi.clearAllMocks();
  state.priorities = [{ id: 'a', text: 'Check the bills', done: false }, { id: 'b', text: 'Laundry', done: true }];
  state.wins = [{ id: 'w', text: 'Finished the training' }];
  state.counts = {};
  state.tasks = [];
  state.asNeeded = [];
  state.entries = [{
    id: 13, content: '<p>Clothes</p>', createdAt: new Date(), updatedAt: new Date(),
    metadata: { _taxonomyId: 6, _customFields: { items: [{ id: 'i1', name: 'Puffer jacket', category: 'other', checked: false }, { id: 'i2', name: 'Long boots', category: 'other', checked: true }] } },
  }];
});

describe('Focus', () => {
  it('lists the priorities, numbered', () => {
    view(<FocusTab />);
    expect(screen.getByRole('textbox', { name: 'Priority 1' })).toHaveValue('Check the bills');
  });

  it('a tick writes the list back with that one done', async () => {
    view(<FocusTab />);
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Mark “Check the bills” done' })); });
    expect(state.write).toHaveBeenCalledWith([{ id: 'a', text: 'Check the bills', done: true }, { id: 'b', text: 'Laundry', done: true }]);
  });

  it('a priority is edited in place, and emptied it is removed', async () => {
    view(<FocusTab />);
    const box = screen.getByRole('textbox', { name: 'Priority 1' });
    fireEvent.change(box, { target: { value: 'Check the bills today' } });
    await act(async () => { fireEvent.blur(box); });
    expect(state.write).toHaveBeenLastCalledWith([{ id: 'a', text: 'Check the bills today', done: false }, state.priorities[1]]);
    fireEvent.change(box, { target: { value: '' } });
    await act(async () => { fireEvent.blur(box); });
    expect(state.write).toHaveBeenLastCalledWith([state.priorities[1]]);
  });

  it('Escape puts the saved text back and saves nothing', async () => {
    view(<FocusTab />);
    const box = screen.getByRole('textbox', { name: 'Priority 1' });
    await act(async () => { box.focus(); });
    fireEvent.change(box, { target: { value: 'Something else' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Escape' }); });
    expect(box).toHaveValue('Check the bills');
    expect(state.write).not.toHaveBeenCalled();
  });

  it('a priority that didn’t save says so, and the typed text comes back', async () => {
    state.add.mockResolvedValueOnce(false);
    view(<FocusTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Add priority' }));
    const field = screen.getByRole('textbox', { name: 'Add priority' });
    fireEvent.change(field, { target: { value: 'Call the bank' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(showFlash).toHaveBeenCalled();
    expect(field).toHaveValue('Call the bank');
  });

  it('pressed twice, Start a focus session starts one', async () => {
    let done!: () => void;
    state.startFor.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve; }));
    view(<FocusTab />);
    const button = screen.getByRole('button', { name: 'Start a focus session' });
    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => { done(); });
    expect(state.startFor).toHaveBeenCalledTimes(1);
  });

  it('each priority has an × that removes it, and the card itself is what is dragged (no handle, no edit mode)', async () => {
    view(<FocusTab />);
    expect(screen.queryByRole('button', { name: 'Edit list' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Priority 1: Check the bills. Drag to reorder')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove “Check the bills”' })); });
    expect(state.write).toHaveBeenLastCalledWith([state.priorities[1]]);
    // The ticks are there all along
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('Add priority opens a field, and Enter adds it', async () => {
    view(<FocusTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Add priority' }));
    const field = screen.getByRole('textbox', { name: 'Add priority' });
    fireEvent.change(field, { target: { value: 'Call the bank' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(state.add).toHaveBeenCalledWith('Call the bank');
  });

  it('a focus session times the block planned for now, else a session of its own', () => {
    const { unmount } = view(<FocusTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start a focus session' }));
    expect(state.startFor).toHaveBeenCalledWith('Focus session');
    unmount();
    state.tasks = [{ id: 3, title: 'Binary trees', completed: false, fields: { scheduledDate: today, scheduledTime: '00:00' } }];
    view(<FocusTab />);
    expect(screen.getByRole('button', { name: 'Binary trees' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a focus session' }));
    expect(state.timeApply).toHaveBeenCalledTimes(1);
  });
});

describe('Habits', () => {
  it('Mark done for today checks the habit in for today; done, it offers Undo', () => {
    const { unmount } = view(<HabitsTab />);
    // No count over the cards
    expect(screen.queryByText(/of 1 today/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark done for today' }));
    expect(state.setCount).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), today, 1);
    unmount();
    state.counts = { [`11:${today}`]: 1 };
    view(<HabitsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Done today. Undo' }));
    expect(state.setCount).toHaveBeenLastCalledWith(expect.objectContaining({ id: 11 }), today, 0);
  });

  it('the day is picked with ‹ › or the date itself (a date picker), never past today', () => {
    const onDay = vi.fn();
    view(<HabitsTab day={today} onDay={onDay} />);
    const pick = screen.getByRole('group', { name: 'Day' });
    expect(pick).toHaveTextContent('Today');
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay.mock.calls[0][0] < today).toBe(true);
    fireEvent.change(screen.getByLabelText('Pick a day'), { target: { value: '2026-01-05' } });
    expect(onDay).toHaveBeenLastCalledWith('2026-01-05');
    expect(screen.getByLabelText('Pick a day')).toHaveAttribute('max', today);
  });

  it('New habit opens a new Habit entry', () => {
    view(<HabitsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'New habit' }));
    expect(state.newEntry).toHaveBeenCalledWith(4);
  });
});

describe('Meds', () => {
  const dose = { medicationPostId: 15, medicationName: 'Montelukast', dosage: '10 mg', time: '20:00' };
  const doses = (taken: boolean) => ({
    groups: [{ time: '20:00', doses: [dose], pending: taken ? [] : [dose] }], loaded: true, error: '',
    isTaken: () => taken, logOf: () => undefined, setTaken: vi.fn(async () => {}),
  }) as never;

  it('a dose not logged yet has Log dose, which marks it taken', () => {
    const list = doses(false);
    view(<MedsTab doses={list} />);
    expect(screen.getByText('Evening · not logged yet')).toBeInTheDocument();
    // No Refills section without a prescription waiting
    expect(screen.queryByText('Refills')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Log Montelukast as taken' }));
    expect((list as { setTaken: ReturnType<typeof vi.fn> }).setTaken).toHaveBeenCalledWith(dose, true);
  });

  it('a dose taken can be undone, and Add medication opens a new Medication entry', () => {
    const list = doses(true);
    view(<MedsTab doses={list} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark Montelukast not taken' }));
    expect((list as { setTaken: ReturnType<typeof vi.fn> }).setTaken).toHaveBeenCalledWith(dose, false);
    fireEvent.click(screen.getByRole('button', { name: 'Add medication' }));
    expect(state.newEntry).toHaveBeenCalledWith(7);
  });
});

describe('Meds: as needed', () => {
  it('lists the as-needed medications, and Take one logs a dose', async () => {
    state.asNeeded = [{ id: 21, name: 'Ibuprofen', dosage: '200 mg' }];
    view(<MedsTab symptom={false} doses={{ groups: [], loaded: true, error: '', isTaken: () => false, logOf: () => undefined, setTaken: vi.fn() } as never} />);
    expect(screen.getByText('As needed')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take one Ibuprofen' })); });
    expect(state.take).toHaveBeenCalledWith(21);
  });
});

describe('Meds: the day picker by the doses', () => {
  const list = { groups: [], loaded: true, error: '', isToday: true, isTaken: () => false, logOf: () => undefined, setTaken: vi.fn() } as never;
  it('‹ steps back a day, never ahead of today, and the widget view has none', () => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const onDay = vi.fn();
    const { unmount } = view(<MedsTab doses={list} day={today} onDay={onDay} />);
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay.mock.calls[0][0] < today).toBe(true);
    unmount();
    view(<MedsTab doses={list} />);
    expect(screen.queryByRole('group', { name: 'Day' })).toBeNull();
  });
});

describe('Meds: refills and how you are feeling', () => {
  const dose = { medicationPostId: 15, medicationName: 'Montelukast', dosage: '10 mg', time: '20:00' };
  const doses = { groups: [{ time: '20:00', doses: [dose], pending: [dose] }], loaded: true, error: '', isTaken: () => false, logOf: () => undefined, setTaken: vi.fn(async () => {}) } as never;
  const med = { id: 15, content: '<p>Montelukast</p>', createdAt: '2026-12-01', metadata: { _taxonomyId: 7, _customFields: { medicationName: 'Montelukast', isActive: true, refillReady: true } } };

  it('a prescription ready for pickup shows under Refills, names its priority, and Mark picked up clears it', async () => {
    state.entries = [med];
    state.priorities = [{ id: 'a', text: 'Call the bank', done: false }, { id: 'b', text: 'Pick up montelukast', done: false }];
    view(<MedsTab doses={doses} />);
    const card = within(screen.getByLabelText('Montelukast: prescription ready for pickup'));
    expect(card.getByText('Prescription ready for pickup')).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Priority 2 in Focus' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(card.getByRole('button', { name: 'Mark picked up' })); });
    expect(state.save).toHaveBeenCalledWith(med, expect.objectContaining({ refillReady: false, medicationName: 'Montelukast' }));
    // The errand in Focus is ticked done with it
    expect(state.write).toHaveBeenCalledWith([{ id: 'a', text: 'Call the bank', done: false }, { id: 'b', text: 'Pick up montelukast', done: true }]);
    // While a pickup waits it is the highlight: the dose is an ordinary card
    expect(screen.queryByLabelText('Montelukast: the next dose')).toBeNull();
  });

  it('a refill with no priority yet offers Add to Focus', async () => {
    state.entries = [med];
    state.priorities = [];
    view(<MedsTab doses={doses} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add to Focus' })); });
    expect(state.add).toHaveBeenCalledWith('Pick up Montelukast');
  });

  it('with nothing to pick up, the next dose to take is the highlighted card', () => {
    state.entries = [];
    const first = { ...dose, time: '08:00' };
    const taken = new Set([first]);
    const list = { groups: [{ time: '08:00', doses: [first] }, { time: '20:00', doses: [dose] }], loaded: true, error: '', isTaken: (d: unknown) => taken.has(d as typeof dose), logOf: () => undefined, setTaken: vi.fn(async () => {}) };
    view(<MedsTab doses={list as never} />);
    const card = within(screen.getByLabelText('Montelukast: the next dose'));
    expect(card.getByText('Evening · not logged yet')).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: 'Log Montelukast as taken' }));
    expect(list.setTaken).toHaveBeenCalledWith(dose, true);
    // The one already taken is an ordinary card with Undo
    expect(screen.getByRole('button', { name: 'Mark Montelukast not taken' })).toBeInTheDocument();
  });

  it('“Feeling good” is kept as a note, never a symptom', async () => {
    state.entries = [];
    view(<MedsTab doses={doses} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Feeling good' })); });
    expect(state.createEntry).toHaveBeenLastCalledWith({ name: 'Journal', icon: 'book' }, 'Feeling good', {});
  });

  it('How are you feeling?: a quick answer or what is typed is logged as a symptom, now', async () => {
    state.entries = [];
    view(<MedsTab doses={doses} />);
    const card = within(screen.getByRole('region', { name: 'How are you feeling?' }));
    expect(within(card.getByRole('group', { name: 'Quick answers' })).getAllByRole('button').map(b => b.textContent)).toEqual(['Feeling good', 'Tired', 'Headache', 'Allergies']);
    await act(async () => { fireEvent.click(card.getByRole('button', { name: 'Tired' })); });
    expect(state.createEntry).toHaveBeenCalledWith({ name: 'Symptom', icon: 'flask' }, 'Tired', expect.objectContaining({ symptomName: 'Tired' }));
    // Nobody was asked how bad it was, so no severity is made up
    expect((state.createEntry.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>])[2]).not.toHaveProperty('severity');
    const box = card.getByRole('textbox', { name: 'Log a symptom or note' });
    fireEvent.change(box, { target: { value: 'Sore throat' } });
    await act(async () => { fireEvent.submit(box.closest('form')!); });
    expect(state.createEntry).toHaveBeenLastCalledWith({ name: 'Symptom', icon: 'flask' }, 'Sore throat', expect.objectContaining({ symptomName: 'Sore throat' }));
    // Log a change sits under it: the Health dashboard's own form
    expect(within(screen.getByRole('region', { name: 'Log a change' })).getByRole('textbox', { name: 'What changed?' })).toBeInTheDocument();
  });
});

describe('Lists', () => {
  it('shows the open list with what is checked, and a tick saves the item', async () => {
    view(<ListsTab show="latest" onShow={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Puffer jacket got' })); });
    expect(state.save).toHaveBeenCalledWith(state.entries[0], expect.objectContaining({ items: [expect.objectContaining({ id: 'i1', checked: true }), expect.objectContaining({ id: 'i2', checked: true })] }));
  });

  it('the lists are a drop-down: choosing one shows it, and its last choice names a new list', () => {
    const onShow = vi.fn();
    view(<ListsTab show="latest" onShow={onShow} />);
    const pick = screen.getByRole('combobox', { name: 'Shopping list' });
    expect(within(pick).getAllByRole('option').at(-1)).toHaveTextContent('+ New list…');
    fireEvent.change(pick, { target: { value: 'new' } });
    expect(screen.getByRole('textbox', { name: 'New list’s name' })).toBeInTheDocument();
    expect(onShow).not.toHaveBeenCalled();
  });

  it('Add an item appends to the list showing', async () => {
    view(<ListsTab show="latest" onShow={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: 'Add an item' });
    fireEvent.change(field, { target: { value: 'Scarf' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    const saved = (state.save.mock.calls[0] as unknown as [unknown, { items: { name: string }[] }])[1];
    expect(saved.items.map(item => item.name)).toEqual(['Puffer jacket', 'Long boots', 'Scarf']);
  });

  it('a save that fails says so, and the item’s name comes back', async () => {
    state.save.mockResolvedValueOnce(false);
    view(<ListsTab show="latest" onShow={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: 'Add an item' });
    fireEvent.change(field, { target: { value: 'Scarf' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(showFlash).toHaveBeenCalled();
    expect(field).toHaveValue('Scarf');
  });

  it('two items typed quickly with no list yet make one list holding both', async () => {
    state.entries = [];
    state.createEntry.mockImplementationOnce(async (...args: unknown[]) => {
      await Promise.resolve();
      state.entries = [{ id: 99, content: '<p>New</p>', createdAt: new Date(), metadata: { _taxonomyId: 6, _customFields: args[2] } }];
      return 99;
    });
    view(<ListsTab show="latest" onShow={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: 'Add an item' });
    await act(async () => {
      for (const name of ['Milk', 'Eggs']) {
        fireEvent.change(field, { target: { value: name } });
        fireEvent.submit(field.closest('form')!);
      }
    });
    expect(state.createEntry).toHaveBeenCalledTimes(1);
    const saved = (state.save.mock.calls[0] as unknown as [unknown, { items: { name: string }[] }])[1];
    expect(saved.items.map(item => item.name)).toEqual(['Milk', 'Eggs']);
  });

  it('picking a list tells the dashboard’s card, so both show the same one', () => {
    const onShow = vi.fn();
    view(<ListsTab show="latest" onShow={onShow} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Shopping list' }), { target: { value: '13' } });
    expect(onShow).toHaveBeenCalledWith('13');
  });
});

describe('Wins', () => {
  it('Save win adds it to the list, and a win can be removed', async () => {
    view(<WinsTab />);
    expect(screen.getByRole('button', { name: 'Save win' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What went well today?'), { target: { value: 'Went for a walk' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save win' })); });
    expect(state.winAdd).toHaveBeenCalledWith('Went for a walk');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove “Finished the training”' })); });
    expect(state.winWrite).toHaveBeenCalledWith([]);
  });

  it('a win that didn’t save stays in the box', async () => {
    state.winAdd.mockResolvedValueOnce(false);
    view(<WinsTab />);
    const box = screen.getByLabelText('What went well today?');
    fireEvent.change(box, { target: { value: 'Went for a walk' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save win' })); });
    expect(box).toHaveValue('Went for a walk');
    expect(showFlash).toHaveBeenCalled();
  });
});
