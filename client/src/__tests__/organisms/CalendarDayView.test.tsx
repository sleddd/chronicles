import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const save = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/hooks/useSaveFields', () => ({ useSaveFields: () => save }));
vi.mock('@/hooks/useTimeTracking', () => ({ useRunningTimer: () => ({ running: null, elapsedMs: 0, stop: vi.fn() }) }));
vi.mock('@/components/organisms/CalendarHeader', () => ({ CalendarHeader: () => <div>header</div> }));

import { useEntriesStore } from '@/stores/entriesStore';
import { useTimeStore } from '@/stores/timeStore';
import { CalendarDayView } from '@/components/organisms/CalendarDayView';

const entry = (id: number, name: string, topic: number, fields: Record<string, unknown>) => ({
  id, content: `<p>${name}</p>`, createdAt: new Date('2026-11-26T09:00:00'), updatedAt: new Date(), isEncrypted: true,
  metadata: { _taxonomyId: topic, _customFields: fields },
});

describe('the Calendar’s single day', () => {
  it('reads like the agenda: the holiday first, then bills due, then the day’s items by time', () => {
    const onBillClick = vi.fn();
    render(
      <MemoryRouter>
        <CalendarDayView dateStr="2026-11-26" viewMode="day" currentDate={new Date('2026-11-26T00:00:00')} accentColor="#23706e" allTopics={[]}
          eventTopicIds={new Set([1])} taskTopicIds={new Set([2])}
          getTopicForEntry={e => ((e.metadata as { _taxonomyId: number })._taxonomyId === 1 ? { id: 1, name: 'Event' } as never : undefined)}
          entries={[
            entry(10, 'Write report', 2, { scheduledTime: '14:00', scheduledHours: 1.5 }),
            entry(11, 'Dinner with Sam', 1, { startTime: '19:00', endTime: '21:00' }),
            entry(12, 'Family visit', 1, { allDay: true }),
            entry(13, 'Standup', 1, { startTime: '09:30' }),
          ] as never}
          bills={[{ key: 'b1', name: 'Internet', amountCents: 9500 }] as never} onBillClick={onBillClick}
          holidays={[{ name: 'Thanksgiving', federal: true }] as never}
          onPrev={vi.fn()} onNext={vi.fn()} onToday={vi.fn()} onViewMode={vi.fn()} />
      </MemoryRouter>,
    );
    // The holiday is a plain line over the list, not an item on it
    expect(screen.getByText('Thanksgiving · Federal holiday').tagName).toBe('P');
    const items = within(screen.getByRole('list')).getAllByRole('listitem').map(li => li.textContent);
    expect(items).toEqual([
      'All day · EventFamily visit',
      '9:30 AM · EventStandup',
      '2:00 PM – 3:30 PM · TaskWrite report',
      '7:00 PM – 9:00 PM · EventDinner with Sam',
    ]);
    // A bill too: a plain line over the list, which still opens Budget & bills
    fireEvent.click(screen.getByRole('button', { name: 'Internet · $95.00 due' }));
    expect(onBillClick).toHaveBeenCalled();
  });

  it('today, the first timed item still to do is the highlighted card, with Start focus and Mark done', () => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const task = entry(20, 'Late task', 2, { scheduledTime: '23:58', scheduledHours: 0.01 });
    render(
      <MemoryRouter>
        <CalendarDayView dateStr={today} viewMode="day" currentDate={now} accentColor="#23706e" allTopics={[]}
          eventTopicIds={new Set([1])} taskTopicIds={new Set([2])} getTopicForEntry={() => undefined}
          entries={[task] as never} onPrev={vi.fn()} onNext={vi.fn()} onToday={vi.fn()} onViewMode={vi.fn()} />
      </MemoryRouter>,
    );
    const card = within(screen.getByRole('group', { name: 'Up now: Late task' }));
    expect(card.getByRole('button', { name: 'Start focus' })).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: 'Mark done' }));
    expect(save).toHaveBeenCalledWith(task, expect.objectContaining({ isCompleted: true }));
  });
  const showToday = (entries: ReturnType<typeof entry>[]) => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    useEntriesStore.setState({ decryptedEntries: entries as never });
    return render(
      <MemoryRouter>
        <CalendarDayView dateStr={today} viewMode="day" currentDate={now} accentColor="#23706e" allTopics={[]}
          eventTopicIds={new Set([1])} taskTopicIds={new Set([2])} getTopicForEntry={() => undefined}
          entries={entries as never} onPrev={vi.fn()} onNext={vi.fn()} onToday={vi.fn()} onViewMode={vi.fn()} />
      </MemoryRouter>,
    );
  };

  it('a blocked task is tagged and never the highlight', () => {
    showToday([
      entry(30, 'Paint the hall', 2, { scheduledTime: '23:57', scheduledHours: 0.03, blockers: [{ id: 'b', note: 'the paint' }] }),
      entry(31, 'Water plants', 2, { scheduledTime: '23:58', scheduledHours: 0.01 }),
    ]);
    expect(screen.getByRole('group', { name: 'Up now: Water plants' })).toBeInTheDocument();
    expect(screen.getByTitle('Blocked by the paint')).toBeInTheDocument();
  });

  it('Mark done stops a timer still running on that task, and leaves another task’s alone', async () => {
    for (const [timed, stopped] of [[31, true], [99, false]] as const) {
      useTimeStore.setState({ loaded: true, persist: async () => {}, sessions: [{ id: 's', entryId: timed, start: new Date(Date.now() - 60_000).toISOString(), end: null }] });
      const { unmount } = showToday([entry(31, 'Water plants', 2, { scheduledTime: '23:58', scheduledHours: 0.01 })]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark done' })); });
      expect(useTimeStore.getState().sessions[0].end !== null).toBe(stopped);
      unmount();
    }
  });
});
