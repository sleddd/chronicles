import { describe, it, expect, vi } from 'vitest';
import {
  daysToRead, runAppleHealthSync, syncAppleHealth, MIN_SYNC_GAP_MS,
  type HealthBridge, type HealthEntryApi, type MemoryStore, type StoredEntry, type SyncMemory,
} from '@/services/appleHealthSync';
import type { BridgeHealthDay } from '@/services/appleHealthRecord';

const TODAY = '2026-12-19';
const NOW = new Date(`${TODAY}T15:00:00`).getTime();

/** Smith, faked: a status and the days it holds */
function fakeBridge(days: BridgeHealthDay[], status = { available: true, authorized: true }, has = true) {
  const calls: { method: string; params?: Record<string, unknown> }[] = [];
  const bridge: HealthBridge = {
    has: () => has,
    call: async <R,>(method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === 'health.status') return status as R;
      if (method === 'health.readDays') {
        const { from, to } = params as { from: string; to: string };
        return days.filter(d => d.date >= from && d.date <= to) as R;
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { bridge, calls };
}

/** The journal, faked: entries held, with a pause on create so two runs can race */
function fakeEntries(initial: StoredEntry[] = [], { slowCreate = false } = {}) {
  const held: StoredEntry[] = [...initial];
  let nextId = 1000;
  const log: string[] = [];
  const api: HealthEntryApi = {
    entries: () => held,
    topicId: vi.fn(async () => 7),
    create: vi.fn(async (content, metadata, day, topicId) => {
      if (slowCreate) await new Promise(r => setTimeout(r, 5));
      const id = nextId++;
      held.push({ id, content, metadata: { ...metadata, _taxonomyId: topicId, _createdAt: `${day}T12:00` } });
      log.push(`create ${day}`);
      return id;
    }),
    update: vi.fn(async (id, content, metadata) => {
      const at = held.findIndex(e => e.id === id);
      held[at] = { id, content, metadata };
      log.push(`update ${id}`);
    }),
    remove: vi.fn(async id => {
      held.splice(held.findIndex(e => e.id === id), 1);
      log.push(`remove ${id}`);
    }),
  };
  return { api, held, log };
}

function fakeMemory(start: SyncMemory = {}): MemoryStore & { value: SyncMemory } {
  const m = { value: start, read: () => m.value, write: (v: SyncMemory) => { m.value = v; } };
  return m;
}

const dayRecord = (id: number, fields: Record<string, unknown>, content = ''): StoredEntry =>
  ({ id, content, metadata: { _widgetType: 'apple-health-day', _taxonomyId: 7, _customFields: fields } });

const run = (deps: Parameters<typeof syncAppleHealth>[0], force = false) => syncAppleHealth(deps, { now: NOW, today: TODAY, force });

describe('which days are read', () => {
  it('the last 30 the first time, then from the day before the last synced, at most 90 back', () => {
    expect(daysToRead({}, TODAY)).toEqual({ from: '2026-11-20', to: TODAY });
    expect(daysToRead({ lastDay: '2026-12-18' }, TODAY)).toEqual({ from: '2026-12-17', to: TODAY });
    expect(daysToRead({ lastDay: '2026-01-01' }, TODAY)).toEqual({ from: '2026-09-21', to: TODAY });
  });
});

describe('the Apple Health sync', () => {
  it('does nothing outside Smith, or before Apple Health is connected', async () => {
    const entries = fakeEntries();
    expect(await run({ bridge: fakeBridge([], undefined, false).bridge, entries: entries.api, memory: fakeMemory() })).toEqual({ status: 'unavailable' });
    expect(await run({ bridge: fakeBridge([], { available: false, authorized: false }).bridge, entries: entries.api, memory: fakeMemory() })).toEqual({ status: 'unavailable' });
    const notYet = fakeBridge([{ date: TODAY, steps: 5 }], { available: true, authorized: false });
    expect(await run({ bridge: notYet.bridge, entries: entries.api, memory: fakeMemory() })).toEqual({ status: 'not-authorized' });
    expect(notYet.calls.map(c => c.method)).toEqual(['health.status']);
    expect(entries.log).toEqual([]);
  });

  it('makes one record a day in the Apple Health topic, dated that day, and remembers the days', async () => {
    const { bridge, calls } = fakeBridge([{ date: '2026-12-18', steps: 8000, sleepMinutes: 420 }, { date: TODAY, steps: 1200 }, { date: '2026-12-17' }]);
    const entries = fakeEntries();
    const memory = fakeMemory();
    const outcome = await run({ bridge, entries: entries.api, memory });
    expect(outcome).toEqual({ status: 'done', created: 2, updated: 0, removed: 0, days: 3 });
    expect(calls.find(c => c.method === 'health.readDays')?.params).toEqual({ from: '2026-11-20', to: TODAY });
    expect(entries.log).toEqual(['create 2026-12-18', `create ${TODAY}`]);
    const made = entries.held[0];
    expect(made.metadata).toMatchObject({
      _widgetType: 'apple-health-day', _taxonomyId: 7,
      _customFields: { date: '2026-12-18', steps: 8000, sleepMinutes: 420, sleepHours: 7 },
    });
    expect(made.content).toBe('<p>Apple Health, Fri, Dec 18, 2026</p><p>Steps 8,000</p><p>Sleep 7 h</p>');
    expect(entries.api.topicId).toHaveBeenCalledTimes(1);
    expect(memory.value).toEqual({ lastDay: TODAY, lastRunAt: NOW, written: { '2026-12-18': 1000, [TODAY]: 1001 } });
  });

  it('updates a record in place only when its figures changed, keeping words the person added', async () => {
    const unchanged = dayRecord(1, { date: '2026-12-18', steps: 8000 });
    const changed = dayRecord(2, { date: TODAY, steps: 100 }, '<p>Walked to work</p>');
    const entries = fakeEntries([unchanged, changed]);
    const { bridge } = fakeBridge([{ date: '2026-12-18', steps: 8000 }, { date: TODAY, steps: 4200 }]);
    const outcome = await run({ bridge, entries: entries.api, memory: fakeMemory({ lastDay: '2026-12-18' }) });
    expect(outcome).toMatchObject({ created: 0, updated: 1 });
    expect(entries.log).toEqual(['update 2']);
    expect(entries.held[1]).toEqual(dayRecord(2, { date: TODAY, steps: 4200 }, '<p>Walked to work</p>'));
    expect(entries.api.topicId).not.toHaveBeenCalled();
  });

  it('rewrites the text Smith wrote before, keeping fields only the old sync had', async () => {
    const old = dayRecord(1, { date: TODAY, sleepHours: 7, steps: 100, appleHealthMedications: ['Vitamin D'] }, '<p>Apple Health, 2026-12-19</p><p>Sleep 7 h</p>');
    const entries = fakeEntries([old]);
    await run({ bridge: fakeBridge([{ date: TODAY, steps: 300, sleepMinutes: 420 }]).bridge, entries: entries.api, memory: fakeMemory() });
    const fields = (entries.held[0].metadata as Record<string, Record<string, unknown>>)._customFields;
    expect(fields).toEqual({ date: TODAY, steps: 300, sleepMinutes: 420, sleepHours: 7, appleHealthMedications: ['Vitamin D'] });
    expect(entries.held[0].content).toBe('<p>Apple Health, Sat, Dec 19, 2026</p><p>Steps 300</p><p>Sleep 7 h</p>');
  });

  it('never touches a wellness card or any other entry', async () => {
    const card = { id: 1, content: '', metadata: { _widgetType: 'wellness-checkin', _customFields: { date: TODAY, sleepHours: 0, waterGlasses: 0 } } };
    const journal = { id: 2, content: '<p>Today</p>', metadata: { _taxonomyId: 3 } };
    const entries = fakeEntries([card, journal]);
    await run({ bridge: fakeBridge([{ date: TODAY, sleepMinutes: 480, waterMl: 2000 }]).bridge, entries: entries.api, memory: fakeMemory() });
    expect(entries.held[0]).toBe(card);
    expect(entries.held[1]).toBe(journal);
    expect(entries.log).toEqual([`create ${TODAY}`]);
  });

  it('does not make again a record the person deleted', async () => {
    const entries = fakeEntries();
    const memory = fakeMemory({ lastDay: '2026-12-18', written: { [TODAY]: 55 } });
    const outcome = await run({ bridge: fakeBridge([{ date: TODAY, steps: 10 }]).bridge, entries: entries.api, memory });
    expect(outcome).toMatchObject({ created: 0 });
    expect(memory.value.written).toEqual({ [TODAY]: 55 });
  });

  it('makes a day with two records one again (two devices at once): the oldest stays', async () => {
    const entries = fakeEntries([dayRecord(9, { date: TODAY, steps: 10 }), dayRecord(4, { date: TODAY, steps: 10 })]);
    const outcome = await run({ bridge: fakeBridge([{ date: TODAY, steps: 10 }]).bridge, entries: entries.api, memory: fakeMemory() });
    expect(outcome).toMatchObject({ created: 0, updated: 0, removed: 1 });
    expect(entries.held.map(e => e.id)).toEqual([4]);
  });

  it('keeps 15 minutes between runs unless asked', async () => {
    const entries = fakeEntries();
    const { bridge, calls } = fakeBridge([{ date: TODAY, steps: 10 }]);
    const memory = fakeMemory({ lastDay: TODAY, lastRunAt: NOW - MIN_SYNC_GAP_MS + 1000 });
    expect(await run({ bridge, entries: entries.api, memory })).toEqual({ status: 'skipped' });
    expect(calls).toEqual([]);
    expect(await run({ bridge, entries: entries.api, memory }, true)).toMatchObject({ status: 'done', created: 1 });
  });

  it('two runs at once make no duplicates', async () => {
    const entries = fakeEntries([], { slowCreate: true });
    const { bridge } = fakeBridge([{ date: '2026-12-18', steps: 10 }, { date: TODAY, steps: 20 }]);
    const deps = { bridge, entries: entries.api, memory: fakeMemory() };
    const at = { now: NOW, today: TODAY };
    const [first, second] = await Promise.all([runAppleHealthSync(deps, at), runAppleHealthSync(deps, at)]);
    expect(first).toBe(second);
    // A forced run waits for the one going, then finds the records already there
    const third = await Promise.all([runAppleHealthSync(deps, at), runAppleHealthSync(deps, { ...at, force: true })]);
    expect(third[0]).toEqual({ status: 'skipped' });
    expect(third[1]).toMatchObject({ status: 'done', created: 0, updated: 0 });
    expect(entries.held.filter(e => (e.metadata as Record<string, unknown>)._widgetType === 'apple-health-day')).toHaveLength(2);
  });
});
