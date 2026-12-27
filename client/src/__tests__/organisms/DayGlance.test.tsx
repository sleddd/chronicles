import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';

const createEntry = vi.fn(async () => 99);
const saveFields = vi.fn(async () => true);

vi.mock('@/hooks/useCreateEntry', () => ({ useCreateEntry: () => createEntry }));
vi.mock('@/hooks/useSaveFields', () => ({ useSaveFields: () => saveFields }));
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => vi.fn() }));
const finance = vi.hoisted(() => ({ records: [] as unknown[] }));
vi.mock('@/hooks/useFinance', () => ({ useFinance: () => finance }));
vi.mock('@/hooks/useEncryptedSetting', () => ({ useEncryptedSetting: (_k: string, d: unknown) => [d, vi.fn(), true] }));
let doseGroups: { time: string; doses: Record<string, unknown>[] }[] = [];
vi.mock('@/hooks/useTodayDoses', () => ({
  useTodayDoses: () => ({ day: new Date().toISOString().slice(0, 10), groups: doseGroups, taken: 0, isTaken: () => false, shiftDay: vi.fn(), setTaken: vi.fn() }),
}));
vi.mock('@/hooks/useRoutineChecklist', () => ({ useRoutineChecklist: () => ({ slots: [], isDone: () => false }) }));

import { DayGlance } from '@/components/organisms/DayGlance';
import { useEntriesStore } from '@/stores/entriesStore';
import { toDateStr } from '@/utils/dateUtils';

const today = toDateStr(new Date());

// jsdom's pointer events carry no coordinates: give them a MouseEvent's
if (!('PointerEvent' in window) || !new (window.PointerEvent as typeof MouseEvent)('pointermove', { clientX: 1 }).clientX) {
  (window as unknown as { PointerEvent: unknown }).PointerEvent = class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  };
}
const task = (id: number, title: string, fields: Record<string, unknown>) => ({
  id, content: `<p>${title}</p>`, isEncrypted: true, createdAt: new Date(), updatedAt: new Date(),
  metadata: { _taxonomyId: 5, _customFields: { taskDescription: title, isCompleted: false, ...fields } },
});

const renderGlance = (medsOn = false, financeOn = false) => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter>
    <DayGlance financeOn={financeOn} medsOn={medsOn} exerciseOn={false} />
  </MemoryRouter></ThemeProvider>,
);

describe('Your Agenda', () => {
  beforeEach(() => {
    localStorage.removeItem('glance-schedule-mode-v2');
    createEntry.mockClear();
    doseGroups = [];
    saveFields.mockClear();
    useEntriesStore.setState({ allTopics: [{ id: 5, name: 'Task' }] as never, decryptedEntries: [] as never });
  });

  it('the + across from Schedule adds a task planned for the day, at the chosen time', async () => {
    renderGlance();
    fireEvent.click(screen.getByRole('button', { name: /add a task to today/i }));
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Call the bank' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '10:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(createEntry).toHaveBeenCalled());
    expect(createEntry).toHaveBeenCalledWith(expect.objectContaining({ name: 'Task' }), 'Call the bank',
      expect.objectContaining({ scheduledDate: today, scheduledTime: '10:30', isBacklog: false, isCompleted: false }));
  });

  it('holidays and bills due are plain lines over the list, not items on it', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 25, 9) });
    finance.records = [{ id: 'b1', name: 'Internet', kind: 'bill', amountCents: 9500, frequency: 'monthly', dueDate: '2026-12-25', status: 'active' }];
    try {
      renderGlance(false, true);
      const list = screen.getByRole('list', { name: 'Today' });
      const holiday = screen.getByText(/Christmas Day · Federal holiday/);
      const bill = screen.getByRole('button', { name: 'Internet · $95.00 due' });
      for (const line of [holiday, bill]) {
        expect(list).not.toContainElement(line);
        expect(line.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    } finally { finance.records = []; vi.useRealTimers(); }
  });

  it('a task on the schedule has a tick to the left of its title that completes it', () => {
    useEntriesStore.setState({ decryptedEntries: [task(1, 'Write report', { scheduledDate: today, scheduledTime: '09:00' })] as never });
    renderGlance();
    const tick = screen.getByRole('checkbox', { name: 'Mark “Write report” done' });
    fireEvent.click(tick);
    expect(saveFields).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), expect.objectContaining({ isCompleted: true }));
  });

  it('a task waiting on another is struck through, with a Blocked tag and what it waits on', () => {
    useEntriesStore.setState({ decryptedEntries: [
      task(1, 'Paint the hall', { scheduledDate: today, scheduledTime: '09:00', scheduledHours: 2, blockers: [{ id: 'b1', taskId: 3 }] }),
      task(3, 'Buy paint', {}),
    ] as never });
    renderGlance();
    const card = screen.getByTitle('Blocked by Buy paint');
    expect(card).toHaveAttribute('data-blocked');
    expect(card).toHaveTextContent('Blocked');
    expect(card).toHaveTextContent('Paint the hall');
  });

  it('a done task stays on the schedule, ticked, so it can be undone', () => {
    useEntriesStore.setState({ decryptedEntries: [task(1, 'Write report', { scheduledDate: today, scheduledTime: '09:00', isCompleted: true })] as never });
    renderGlance();
    expect(screen.getByRole('checkbox', { name: 'Mark “Write report” not done' })).toHaveAttribute('aria-checked', 'true');
  });

  it('opens on Today: the day as a list, a task as a card with its times', () => {
    localStorage.removeItem('glance-schedule-mode-v2');
    useEntriesStore.setState({ decryptedEntries: [task(1, 'Write report', { scheduledDate: today, scheduledTime: '23:00', scheduledHours: 0.5 })] as never });
    renderGlance();
    expect(screen.getByRole('combobox', { name: 'Show' })).toHaveValue('today');
    const list = screen.getByRole('list', { name: 'Today' });
    expect(list).toHaveTextContent('11:00 PM – 11:30 PM');
    expect(list).toHaveTextContent('Write report');
    expect(screen.getByRole('button', { name: 'View full calendar' })).toBeInTheDocument();
    // The first thing still to do is the highlighted card, with Start focus and Mark done
    const next = screen.getByRole('group', { name: 'Up now: Write report' });
    expect(next.querySelector('button[data-main]')).toHaveTextContent('Start focus');
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(saveFields).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), expect.objectContaining({ isCompleted: true }));
  });

  it('Today shows only the chosen day: nothing from the days after it', () => {
    localStorage.removeItem('glance-schedule-mode-v2');
    const d = new Date(); d.setDate(d.getDate() + 1);
    useEntriesStore.setState({ decryptedEntries: [task(1, 'Call the plumber', { scheduledDate: toDateStr(d), scheduledTime: '09:00' })] as never });
    renderGlance();
    const list = screen.getByRole('list', { name: 'Today' });
    expect(list).not.toHaveTextContent('Call the plumber');
    expect(list).not.toHaveTextContent('Coming up');
  });

  it('the Coming up tab lists the next two weeks, each day named once', () => {
    localStorage.removeItem('glance-schedule-mode-v2');
    const d = new Date(); d.setDate(d.getDate() + 1);
    useEntriesStore.setState({ decryptedEntries: [task(1, 'Call the plumber', { scheduledDate: toDateStr(d), scheduledTime: '09:00' })] as never });
    renderGlance();
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'up' } });
    const list = screen.getByRole('list', { name: 'Coming up' });
    expect(list).toHaveTextContent('Tomorrow');
    expect(screen.getByRole('button', { name: /Call the plumber/ })).toHaveTextContent('9:00 AM');
  });

  it('the date steps a day at a time with ‹ ›, and Today goes back to the current day', () => {
    renderGlance();
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const now = new Date();
    expect(screen.getByText(fmt(now))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    const next = new Date(now); next.setDate(now.getDate() + 1);
    expect(screen.getByText(fmt(next))).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'today' } });
    expect(screen.getByText(fmt(now))).toBeInTheDocument();
  });

  it('Today never lists free time between items', () => {
    useEntriesStore.setState({ decryptedEntries: [
      task(1, 'First', { scheduledDate: today, scheduledTime: '22:00', scheduledHours: 0.5 }),
      task(2, 'Second', { scheduledDate: today, scheduledTime: '23:55', scheduledHours: 0.05 }),
    ] as never });
    renderGlance();
    expect(screen.getByRole('list', { name: 'Today' })).not.toHaveTextContent('Free time');
  });

  it('a long medications list stays within the screen and scrolls, so the last dose can be ticked', () => {
    doseGroups = Array.from({ length: 30 }, (_, i) => ({
      time: `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
      doses: [{ medicationPostId: i + 1, medicationName: `Med ${i + 1}`, dosage: '1 tab', time: `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}` }],
    }));
    renderGlance(true);
    fireEvent.click(screen.getByRole('button', { name: /^Medications: 0 of 30 taken/ }));
    const dialog = screen.getByRole('dialog', { name: /Medications today/ });
    // Capped to the room on screen, the rows in a scrolling body
    expect(parseFloat(dialog.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight);
    const body = dialog.querySelector('h4 ~ div:last-child') as HTMLElement;
    expect(getComputedStyle(body).overflowY).toBe('auto');
    expect(body).toContainElement(screen.getByRole('checkbox', { name: 'Mark Med 30 taken' }));
  });
});
