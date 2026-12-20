import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { installFakeSmith, type FakeSmith } from '../../test/fakeSmith.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useNativeReminderSync, REMINDER_SYNC_DEBOUNCE_MS } from '../../hooks/useNativeReminderSync.js';

vi.mock('../../hooks/useTodayDoses.js', () => ({
  useTodayDoses: () => ({ loaded: true, isTaken: () => false }),
}));
vi.mock('../../hooks/useFinance.js', () => ({
  useFinance: () => ({ records: [] }),
}));

let smith: FakeSmith | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date(2026, 11, 19, 10, 30));
  useEntriesStore.setState({
    allTopics: [{ id: 1, name: 'Medication', icon: null, color: null }],
    decryptedEntries: [{
      id: 40, content: '<p>Vitamin D</p>', isEncrypted: true, createdAt: new Date(), updatedAt: new Date(),
      metadata: { _taxonomyId: 1, _customFields: { medicationName: 'Vitamin D', dosage: '1,000 IU', scheduleTimes: ['20:00'] } },
    }],
    featureFlags: {},
  } as never);
});
afterEach(() => {
  smith?.remove();
  smith = null;
  vi.useRealTimers();
});

const settle = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('useNativeReminderSync', () => {
  it('sends the schedule once the data is still, and again when Smith comes to the front', async () => {
    smith = installFakeSmith({ handlers: { 'reminders.replaceAll': () => ({ scheduled: 1, permission: 'granted' }) } });
    renderHook(() => useNativeReminderSync());
    await settle(REMINDER_SYNC_DEBOUNCE_MS - 100);
    expect(smith.calls('reminders.replaceAll')).toHaveLength(0);
    await settle(200);
    const sent = smith.calls('reminders.replaceAll');
    expect(sent).toHaveLength(1);
    const items = sent[0].params.items as { id: string; title: string }[];
    expect(items[0]).toMatchObject({ id: 'med-40-2026-12-19-20:00', title: 'Vitamin D' });
    act(() => smith!.emit('app.foreground'));
    await settle(REMINDER_SYNC_DEBOUNCE_MS + 10);
    expect(smith.calls('reminders.replaceAll')).toHaveLength(2);
  });

  it('sends nothing in a browser', async () => {
    const postMessage = vi.fn();
    (window as unknown as { webkit?: unknown }).webkit = { messageHandlers: { smith: { postMessage } } };
    try {
      renderHook(() => useNativeReminderSync());
      await settle(REMINDER_SYNC_DEBOUNCE_MS * 2);
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { webkit?: unknown }).webkit;
    }
  });
});
