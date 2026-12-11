/* A day's wellness check-in (`_widgetType: 'wellness-checkin'`, one entry a day),
   shared by the dashboards' check-in and the chat's /log so both find the same
   entry and file it under the same Wellness topic. */

import { topics as topicsApi } from './api.js';
import { useEntriesStore } from '../stores/entriesStore.js';

/** Whether an entry's metadata is the check-in for a day ("YYYY-MM-DD") */
export function isCheckInFor(meta: Record<string, unknown> | undefined, day: string): boolean {
  if (meta?._widgetType !== 'wellness-checkin') return false;
  return (meta._customFields as Record<string, unknown> | undefined)?.date === day;
}

/** The day's check-in in the store, if there is one */
export function findCheckIn(day: string) {
  return useEntriesStore.getState().decryptedEntries
    .find(e => isCheckInFor(e.metadata as Record<string, unknown> | undefined, day)) ?? null;
}

/** A Wellness topic being made: the dashboards and the chat asking at once share it, so only one is made */
let making: Promise<number> | null = null;

/** The Wellness topic's id, made (and added to the store) when there isn't one */
export async function ensureWellnessTopic(): Promise<number> {
  const existing = useEntriesStore.getState().allTopics.find(t => t.name.toLowerCase() === 'wellness');
  if (existing) return existing.id;
  making ??= (async () => {
    const created = await topicsApi.create({ name: 'Wellness', icon: 'heart' });
    const store = useEntriesStore.getState();
    store.setTopics([...store.allTopics, created]);
    return created.id;
  })().finally(() => { making = null; });
  return making;
}
