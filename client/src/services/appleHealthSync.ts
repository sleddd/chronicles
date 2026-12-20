/*
 * Apple Health into Chronicles, inside Smith (iPhone and iPad). Smith reads HealthKit, read only,
 * and hands each day's figures over the bridge (`health.readDays`); this writes them as one
 * entry a day in the "Apple Health" topic (utils/appleHealthDays.ts has the format). The sync
 * only updates the database: every reader, on any device, reads those entries.
 *
 *  - The days read: the last 30 on the first sync, then from the day before the last one
 *    synced to today (at most 90 days back).
 *  - A day's record is found by its date. Missing: made (sealed like every entry, dated that
 *    day). There: updated in place, only when its figures changed. A record the person
 *    deleted is not made again. Two records for a day (two devices at once) are made one again:
 *    the oldest kept.
 *  - Nothing else is touched: no other topic, never a wellness card. Apple Health itself is
 *    never written.
 *  - Runs on unlock and when Smith says the app came forward or Apple Health changed, at most
 *    every 15 minutes unless asked (Settings → Sync now). One run at a time.
 *
 * Without Smith, or in a Smith with no Apple Health, nothing here does anything.
 */

import { isAppleHealthDay } from '../utils/appleHealthDays.js';
import {
  dayRecordFields, dayRecordHtml, figuresChanged, isGeneratedText, newRecordMetadata, parseReadDays, updatedFields,
} from './appleHealthRecord.js';

export const MIN_SYNC_GAP_MS = 15 * 60 * 1000;
export const FIRST_SYNC_DAYS = 30;
export const MAX_SYNC_DAYS = 90;

export interface HealthStatus { available: boolean; authorized: boolean }

/** The bridge, as the sync uses it (services/nativeBridge.ts in the app; a fake in tests) */
export interface HealthBridge {
  has(): boolean;
  call<Result = unknown>(method: string, params?: Record<string, unknown>): Promise<Result>;
}

export interface StoredEntry { id: number; content: string; metadata?: unknown }

/** Where the records go (the entries store and the encrypted entry API in the app; a fake in tests) */
export interface HealthEntryApi {
  /** The decrypted entries held now */
  entries(): readonly StoredEntry[];
  /** The Apple Health topic's id, made when there isn't one */
  topicId(): Promise<number>;
  /** Makes a record dated `day`; returns its id */
  create(content: string, metadata: Record<string, unknown>, day: string, topicId: number): Promise<number>;
  update(id: number, content: string, metadata: Record<string, unknown>): Promise<void>;
  remove(id: number): Promise<void>;
}

/** What the sync remembers on this device: no figures, only days and ids */
export interface SyncMemory {
  /** The last day read */
  lastDay?: string;
  /** When the last run finished (ms) */
  lastRunAt?: number;
  /** The record made for each day, so one the person deleted isn't made again */
  written?: Record<string, number>;
}

export interface MemoryStore { read(): SyncMemory; write(memory: SyncMemory): void }

export interface SyncDeps { bridge: HealthBridge; entries: HealthEntryApi; memory: MemoryStore }

export type SyncOutcome =
  | { status: 'unavailable' }
  | { status: 'not-authorized' }
  | { status: 'skipped' }
  | { status: 'done'; created: number; updated: number; removed: number; days: number };

/** "2026-10-01", -2 → "2026-09-29" */
export function addDays(day: string, by: number): string {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + by);
  return localDay(d);
}

export const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The days to read: the last 30 the first time, then from the day before the last synced */
export function daysToRead(memory: SyncMemory, today: string): { from: string; to: string } {
  const earliest = addDays(today, -(MAX_SYNC_DAYS - 1));
  if (!memory.lastDay || memory.lastDay > today) return { from: addDays(today, -(FIRST_SYNC_DAYS - 1)), to: today };
  const from = addDays(memory.lastDay, -1);
  return { from: from < earliest ? earliest : from, to: today };
}

const fieldsOf = (e: StoredEntry) => (((e.metadata ?? {}) as Record<string, unknown>)._customFields ?? {}) as Record<string, unknown>;
const dateOf = (e: StoredEntry) => { const d = fieldsOf(e).date; return typeof d === 'string' ? d.slice(0, 10) : ''; };

/** The day records held, by date, oldest first within a day */
export function recordsByDay(entries: readonly StoredEntry[]): Map<string, StoredEntry[]> {
  const out = new Map<string, StoredEntry[]>();
  for (const e of entries) {
    if (!isAppleHealthDay(e.metadata)) continue;
    const day = dateOf(e);
    if (!day) continue;
    out.set(day, [...(out.get(day) ?? []), e]);
  }
  for (const list of out.values()) list.sort((a, b) => a.id - b.id);
  return out;
}

/** Health status from Smith, read defensively */
export async function healthStatus(bridge: HealthBridge): Promise<HealthStatus> {
  if (!bridge.has()) return { available: false, authorized: false };
  const raw = await bridge.call<Partial<HealthStatus> | null>('health.status');
  return { available: raw?.available === true, authorized: raw?.authorized === true };
}

/** Asks Smith to show Apple's permission sheet (only ever from a Connect button: Settings' row, Health → Apple Health) */
export async function authorizeHealth(bridge: HealthBridge): Promise<HealthStatus> {
  if (!bridge.has()) return { available: false, authorized: false };
  const raw = await bridge.call<Partial<HealthStatus> | null>('health.authorize');
  return { available: raw?.available === true, authorized: raw?.authorized === true };
}

/** One run of the sync. `force`: ignore the 15-minute gap (asked for) */
export async function syncAppleHealth(
  deps: SyncDeps, { now = Date.now(), today = localDay(new Date(now)), force = false }: { now?: number; today?: string; force?: boolean } = {},
): Promise<SyncOutcome> {
  const { bridge, entries, memory } = deps;
  if (!bridge.has()) return { status: 'unavailable' };
  const remembered = memory.read();
  if (!force && remembered.lastRunAt && now - remembered.lastRunAt < MIN_SYNC_GAP_MS && now >= remembered.lastRunAt) return { status: 'skipped' };
  const status = await healthStatus(bridge);
  if (!status.available) return { status: 'unavailable' };
  if (!status.authorized) return { status: 'not-authorized' };

  const range = daysToRead(remembered, today);
  const days = parseReadDays(await bridge.call('health.readDays', range));

  let created = 0, updated = 0, removed = 0;
  const written: Record<string, number> = { ...(remembered.written ?? {}) };

  // A day with two records (two devices synced at once): the oldest stays
  const held = recordsByDay(entries.entries());
  for (const [day, list] of held) {
    for (const extra of list.slice(1)) {
      await entries.remove(extra.id);
      removed++;
    }
    held.set(day, list.slice(0, 1));
  }

  let topicId: number | null = null;
  for (const day of days) {
    const fields = dayRecordFields(day);
    if (!fields) continue;
    const record = held.get(day.date)?.[0];
    if (record) {
      written[day.date] = record.id;
      const saved = fieldsOf(record);
      if (!figuresChanged(saved, fields)) continue;
      const next = updatedFields(saved, fields);
      // Words the person added to the record are kept; only the sync's own text is rewritten
      const content = isGeneratedText(record.content, saved) ? dayRecordHtml(next) : record.content;
      const meta = (record.metadata ?? {}) as Record<string, unknown>;
      await entries.update(record.id, content, { ...meta, _customFields: next });
      updated++;
      continue;
    }
    // Made before and gone now: the person deleted it
    if (written[day.date] !== undefined) continue;
    topicId ??= await entries.topicId();
    const id = await entries.create(dayRecordHtml(fields), newRecordMetadata(fields), day.date, topicId);
    written[day.date] = id;
    created++;
  }

  // Only the days that can still be read again are remembered
  const keepFrom = addDays(today, -(MAX_SYNC_DAYS + 1));
  memory.write({
    lastDay: today,
    lastRunAt: now,
    written: Object.fromEntries(Object.entries(written).filter(([day]) => day >= keepFrom)),
  });
  return { status: 'done', created, updated, removed, days: days.length };
}

/* ── One at a time ── */

let running: Promise<SyncOutcome> | null = null;

/** Runs the sync, never two at once: a call while one runs shares it; a forced one runs again after it */
export function runAppleHealthSync(deps: SyncDeps, options: { force?: boolean; now?: number; today?: string } = {}): Promise<SyncOutcome> {
  if (running) {
    return options.force ? running.catch(() => undefined).then(() => runAppleHealthSync(deps, options)) : running;
  }
  running = withLock(() => syncAppleHealth(deps, options)).finally(() => { running = null; });
  return running;
}

/** Across tabs of the same app, where Web Locks exist */
function withLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) return task();
  return locks.request('chronicles-apple-health-sync', () => task()) as Promise<T>;
}

/* ── The memory, on this device ── */

const MEMORY_KEY = 'chronicles.appleHealthSync.v1';

/** Kept in this browser's storage (wiped with the rest at sign-out): days and ids only */
export const localMemory: MemoryStore = {
  read() {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? '{}');
      if (!raw || typeof raw !== 'object') return {};
      const m = raw as Record<string, unknown>;
      const written: Record<string, number> = {};
      if (m.written && typeof m.written === 'object') {
        for (const [day, id] of Object.entries(m.written as Record<string, unknown>)) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && typeof id === 'number') written[day] = id;
        }
      }
      return {
        lastDay: typeof m.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.lastDay) ? m.lastDay : undefined,
        lastRunAt: typeof m.lastRunAt === 'number' ? m.lastRunAt : undefined,
        written,
      };
    } catch { return {}; }
  },
  write(memory) {
    try { localStorage.setItem(MEMORY_KEY, JSON.stringify(memory)); } catch { /* storage unavailable: the next run reads 30 days again */ }
  },
};

/* ── "Sync now" from Settings ── */

let registered: ((force: boolean) => Promise<SyncOutcome>) | null = null;
const listeners = new Set<(outcome: SyncOutcome) => void>();

/** The mounted sync (hooks/useAppleHealthSync) makes itself reachable from Settings */
export function registerAppleHealthRunner(run: ((force: boolean) => Promise<SyncOutcome>) | null): void {
  registered = run;
}

/** Sync now, whatever the gap; null when no sync is mounted (not in Smith, or locked) */
export async function syncAppleHealthNow(): Promise<SyncOutcome | null> {
  if (!registered) return null;
  return registered(true);
}

/** Told after every run that wrote (Settings shows when it last synced) */
export function onAppleHealthSynced(listener: (outcome: SyncOutcome) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function announceSynced(outcome: SyncOutcome): void {
  for (const l of listeners) { try { l(outcome); } catch { /* one listener's failure doesn't stop the others */ } }
}
