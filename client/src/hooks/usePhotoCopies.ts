import { useEffect, useRef } from 'react';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { entries as entriesApi } from '../services/api.js';
import { getImageObjectUrl, isImageStorageConfigured } from '../services/imageStorage.js';
import { useAiAppInUse } from './useAiPrivacy.js';
import { makePhotoCopy, photoCopyNeed, PHOTO_COPY_KEY, type PhotoCopy } from '../utils/photoCopy.js';
import type { MediaItem } from '../utils/media.js';

type Entry = ReturnType<typeof useEntriesStore.getState>['decryptedEntries'][number];

/** The entries in the store by id, read afresh (one pass over the journal, not one per item) */
const entriesById = () => new Map(useEntriesStore.getState().decryptedEntries.map(e => [e.id, e]));

/**
 * Keeps each media entry's copy of its own photo for the Smith app (utils/photoCopy) in step
 * with the photo the shelf shows (its thumbnail, already opened for the shelf): made when there
 * isn't one (or the photo changed), taken off when the photo is gone.
 *
 * Only while the account uses the Smith app (on its list and switched on): for anyone else
 * the copies would only add to every download and sync.
 *
 * A copy is saved only if the entry is still the version this browser holds (the server's
 * re-seal route, which also keeps its saved time), so it never writes an older rating or
 * note back over an edit made elsewhere; a refused one is tried at the next visit.
 *
 * One pass at a time, one entry at a time. A change to the journal while a pass runs (its own
 * saves, a sync) doesn't stop it: it asks for another pass once this one ends, so a photo
 * already opened is never thrown away. Each entry and photo is tried once per visit; one that
 * can't be opened here (photos not set up on this device, offline) is left for another visit.
 */
export function usePhotoCopies(items: MediaItem[]): void {
  const { encryptPost, decryptBytes } = useEncryption();
  const inUse = useAiAppInUse();
  const latest = useRef({ items, encryptPost, decryptBytes });
  latest.current = { items, encryptPost, decryptBytes };
  const tried = useRef(new Set<string>());
  const running = useRef(false);
  const again = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!inUse) return;
    if (running.current) { again.current = true; return; }
    running.current = true;
    void (async () => {
      try {
        do {
          again.current = false;
          await onePass();
        } while (again.current && mounted.current);
      } finally {
        running.current = false;
      }
    })();

    async function onePass() {
      const { items: list, encryptPost: seal, decryptBytes: open } = latest.current;
      let byId = entriesById();
      for (const item of list) {
        if (!mounted.current) return;
        const entry = byId.get(item.id);
        const need = photoCopyNeed(entry?.metadata as Record<string, unknown> | undefined, item.image?.key);
        if (!entry || need === 'none') continue;
        const attempt = `${item.id}:${item.image?.key ?? ''}`;
        if (tried.current.has(attempt)) continue;
        tried.current.add(attempt);
        try {
          let copy: PhotoCopy | undefined;
          if (need === 'make' && item.image) {
            if (!isImageStorageConfigured()) continue;
            const url = await getImageObjectUrl(item.image.key, item.image.iv, item.image.mimeType, open);
            const jpeg = await makePhotoCopy(url);
            if (!jpeg) continue;
            copy = { source: item.image.key, jpeg };
          }
          // Read again: the entry may have changed (or gone) while the photo was opened
          byId = entriesById();
          const now = byId.get(item.id);
          if (!now || !mounted.current) continue;
          await saveCopy(now, copy, seal);
        } catch (err) {
          console.error('Keeping the photo copy failed:', err instanceof Error ? err.message : err);
        }
      }
    }
  }, [inUse, items, encryptPost, decryptBytes]);
}

/** Puts the copy on the entry (or takes it off) — only if the server still holds the version
    this browser has (no write at all otherwise) */
async function saveCopy(entry: Entry, copy: PhotoCopy | undefined, seal: ReturnType<typeof useEncryption>['encryptPost']) {
  // `undefined` rather than a missing key: the save means "no copy", which encryptPost
  // would otherwise fill back in from the entry (withPhotoCopyKept)
  const metadata: Record<string, unknown> = { ...((entry.metadata as Record<string, unknown>) ?? {}), [PHOTO_COPY_KEY]: copy };
  const sealed = await seal(entry.id, entry.content, metadata);
  const { resealed } = await entriesApi.reseal([{
    id: entry.id, updatedAt: new Date(entry.updatedAt).toISOString(),
    contentEncrypted: sealed.contentEncrypted, contentIv: sealed.contentIv,
    metadataEncrypted: sealed.metadataEncrypted, metadataIv: sealed.metadataIv,
  }]);
  // Changed elsewhere since it loaded: left for the next visit, once the change has synced
  if (resealed === 0) return;
  if (!copy) delete metadata[PHOTO_COPY_KEY];
  useEntriesStore.getState().updateDecryptedEntry(entry.id, { metadata });
}
