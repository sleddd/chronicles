import { describe, it, expect, vi, beforeEach } from 'vitest';

const create = vi.fn(async () => ({ id: 77, name: 'Wellness', icon: 'heart' }));
vi.mock('@/services/api', () => ({ topics: { create: () => create() } }));

import { ensureWellnessTopic, findCheckIn, isCheckInFor } from '@/services/wellnessCheckIn';
import { useEntriesStore } from '@/stores/entriesStore';

describe('wellness check-in', () => {
  beforeEach(() => {
    create.mockClear();
    useEntriesStore.getState().setTopics([]);
    useEntriesStore.getState().setDecryptedEntries([]);
  });

  it('makes one Wellness topic when two ask at once', async () => {
    const [a, b] = await Promise.all([ensureWellnessTopic(), ensureWellnessTopic()]);
    expect(a).toBe(77);
    expect(b).toBe(77);
    expect(create).toHaveBeenCalledTimes(1);
    // …and finds it afterwards without making another
    expect(await ensureWellnessTopic()).toBe(77);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('finds a day’s check-in by its date, never another day’s', () => {
    const meta = { _widgetType: 'wellness-checkin', _customFields: { date: '2026-12-10' } };
    expect(isCheckInFor(meta, '2026-12-10')).toBe(true);
    expect(isCheckInFor(meta, '2026-12-09')).toBe(false);
    expect(isCheckInFor({ _customFields: { date: '2026-12-10' } }, '2026-12-10')).toBe(false);
    useEntriesStore.getState().setDecryptedEntries([{ id: 5, content: '', metadata: meta, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() }] as never);
    expect(findCheckIn('2026-12-10')?.id).toBe(5);
    expect(findCheckIn('2026-12-11')).toBeNull();
  });
});
