import { useEffect, useRef } from 'react';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { entries as entriesApi } from '../services/api.js';
import { callNative, nativeHas, onNativeEvent } from '../services/nativeBridge.js';
import { deleteEntryWithImages } from '../utils/entryActions.js';
import { getOrCreateTopic } from '../utils/getOrCreateJournalTopic.js';
import { APPLE_HEALTH_TOPIC, APPLE_HEALTH_TOPIC_ICON } from '../utils/appleHealthDays.js';
import {
  announceSynced, localMemory, registerAppleHealthRunner, runAppleHealthSync,
  type HealthBridge, type HealthEntryApi, type SyncDeps,
} from '../services/appleHealthSync.js';

/** Events from Smith wait this long, so a burst of them makes one run */
const EVENT_DEBOUNCE_MS = 2000;

/** Smith's bridge, for Apple Health */
export const nativeHealthBridge: HealthBridge = {
  has: () => nativeHas('health'),
  call: (method, params) => callNative(method, params),
};

/** A topic being made: two runs asking at once share it */
let makingTopic: Promise<number> | null = null;

/**
 * Mounts the Apple Health sync (services/appleHealthSync.ts) inside Smith: a run on unlock and
 * when Smith says the app came forward or Apple Health changed (debounced; the sync itself
 * keeps 15 minutes between runs unless asked). Does nothing in a browser.
 */
export function useAppleHealthSync(): void {
  const { encryptPost, encryptNewPost, isUnlocked } = useEncryption();
  const isInitialized = useEntriesStore(s => s.isInitialized);
  const encryptRef = useRef({ encryptPost, encryptNewPost });
  encryptRef.current = { encryptPost, encryptNewPost };

  useEffect(() => {
    if (!nativeHas('health') || !isUnlocked || !isInitialized) return;

    const api: HealthEntryApi = {
      entries: () => useEntriesStore.getState().decryptedEntries,
      topicId: () => {
        makingTopic ??= getOrCreateTopic(APPLE_HEALTH_TOPIC, APPLE_HEALTH_TOPIC_ICON).finally(() => { makingTopic = null; });
        return makingTopic;
      },
      create: async (content, metadata, day, topicId) => {
        // Dated the day it holds, so it sits on that day in the journal
        const createdAt = new Date(`${day}T12:00:00`).toISOString();
        const meta = { ...metadata, _taxonomyId: topicId, _createdAt: createdAt };
        const sealed = await encryptRef.current.encryptNewPost(content, meta);
        const result = await entriesApi.create({
          id: sealed.id,
          contentEncrypted: sealed.contentEncrypted, contentIv: sealed.contentIv,
          metadataEncrypted: sealed.metadataEncrypted, metadataIv: sealed.metadataIv,
          isEncrypted: true, taxonomyIds: [topicId], createdAt,
        });
        const id = result.id as number;
        useEntriesStore.getState().addDecryptedEntry({
          id, content, metadata: meta, isEncrypted: true,
          createdAt: new Date((result.createdAt as string) ?? createdAt),
          updatedAt: new Date(((result.updatedAt ?? result.createdAt) as string) ?? createdAt),
        });
        return id;
      },
      update: async (id, content, metadata) => {
        const topicId = typeof metadata._taxonomyId === 'number' ? metadata._taxonomyId : null;
        const sealed = await encryptRef.current.encryptPost(id, content, metadata);
        await entriesApi.update(id, {
          id,
          contentEncrypted: sealed.contentEncrypted, contentIv: sealed.contentIv,
          metadataEncrypted: sealed.metadataEncrypted, metadataIv: sealed.metadataIv,
          isEncrypted: true, taxonomyIds: topicId === null ? [] : [topicId],
        });
        useEntriesStore.getState().updateDecryptedEntry(id, { content, metadata, updatedAt: new Date() });
      },
      remove: id => deleteEntryWithImages(id),
    };
    const deps: SyncDeps = { bridge: nativeHealthBridge, entries: api, memory: localMemory };

    let stopped = false;
    const run = async (force: boolean) => {
      const outcome = await runAppleHealthSync(deps, { force });
      if (!stopped) announceSynced(outcome);
      return outcome;
    };
    const kick = () => { void run(false).catch(err => console.warn('Apple Health sync:', err instanceof Error ? err.message : err)); };
    registerAppleHealthRunner(run);
    kick();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(timer); timer = setTimeout(kick, EVENT_DEBOUNCE_MS); };
    const stopForeground = onNativeEvent('app.foreground', soon);
    const stopChanged = onNativeEvent('health.changed', soon);
    return () => {
      stopped = true;
      clearTimeout(timer);
      stopForeground();
      stopChanged();
      registerAppleHealthRunner(null);
    };
  }, [isUnlocked, isInitialized]);
}
