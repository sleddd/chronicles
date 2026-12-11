import { useEffect, useRef } from 'react';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { entries as entriesApi } from '../services/api.js';
import { getImageObjectUrl, isImageStorageConfigured } from '../services/imageStorage.js';
import { makePhotoCopy, photoCopyNeed, PHOTO_COPY_KEY } from '../utils/photoCopy.js';
import type { MediaItem } from '../utils/media.js';

/**
 * Keeps each media entry's copy of its own photo for the Smith app (utils/photoCopy) in step
 * with the photo the shelf shows: made when there isn't one (or the photo changed), taken off
 * when the photo is gone. One entry at a time, each once per visit; a photo that can't be
 * opened here (photos not set up on this device, offline) is left for another visit.
 */
export function usePhotoCopies(items: MediaItem[]): void {
  const { encryptPost, decryptBytes } = useEncryption();
  const tried = useRef(new Set<string>());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const item of items) {
        if (cancelled) return;
        const entry = useEntriesStore.getState().decryptedEntries.find(e => e.id === item.id);
        const metadata = (entry?.metadata ?? undefined) as Record<string, unknown> | undefined;
        const need = photoCopyNeed(metadata, item.image?.key);
        if (!entry || need === 'none') continue;
        const attempt = `${item.id}:${item.image?.key ?? ''}`;
        if (tried.current.has(attempt)) continue;
        tried.current.add(attempt);
        try {
          let copy: { source: string; jpeg: string } | undefined;
          if (need === 'make' && item.image) {
            if (!isImageStorageConfigured()) continue;
            const url = await getImageObjectUrl(item.image.key, item.image.iv, item.image.mimeType, decryptBytes);
            const jpeg = await makePhotoCopy(url);
            if (!jpeg) continue;
            copy = { source: item.image.key, jpeg };
          }
          // Read again: the entry may have changed while the photo was opened
          const now = useEntriesStore.getState().decryptedEntries.find(e => e.id === item.id);
          if (!now || cancelled) continue;
          const nowMetadata = { ...((now.metadata as Record<string, unknown>) ?? {}) };
          if (copy) nowMetadata[PHOTO_COPY_KEY] = copy; else delete nowMetadata[PHOTO_COPY_KEY];
          const sealed = await encryptPost(now.id, now.content, nowMetadata);
          const topicId = nowMetadata._taxonomyId as number | undefined;
          await entriesApi.update(now.id, {
            contentEncrypted: sealed.contentEncrypted, contentIv: sealed.contentIv,
            metadataEncrypted: sealed.metadataEncrypted, metadataIv: sealed.metadataIv,
            taxonomyIds: topicId ? [topicId] : [],
          });
          useEntriesStore.getState().updateDecryptedEntry(now.id, { metadata: nowMetadata });
        } catch (err) {
          console.error('Keeping the photo copy failed:', err instanceof Error ? err.message : err);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [items, encryptPost, decryptBytes]);
}
