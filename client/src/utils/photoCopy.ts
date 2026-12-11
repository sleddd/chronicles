/* A copy of a media entry's own photo for the Smith app (the entry's `_photoCopy`). The
   photo lives in the person's storage bucket, whose keys the app is never given; this
   small JPEG, inside the entry (so sealed with it), lets it show the same picture without
   them. It is made from the photo the shelf shows (the featured one, else the first), and
   records which photo that was, so a changed photo gets a fresh copy and a removed one
   takes its copy with it. Kept out of the entry's fields, so nothing that shares fields
   (the public shelf) ever carries it. */

import { shrinkToJpeg, type ShrinkAttempt } from './shrinkToJpeg.js';

export const PHOTO_COPY_KEY = '_photoCopy';

/** The copy: which photo it was made from (its object key), and the JPEG as base64 */
export interface PhotoCopy {
  source: string;
  jpeg: string;
}

/** About 20 KB at most: every copy counts toward the account's storage and rides along
    with the journal on every full download, so it is kept to what a phone shelf needs */
export const MAX_PHOTO_COPY_BASE64 = 20_000;

/** Longest sides and qualities tried in turn, the first that fits being kept */
const ATTEMPTS: ShrinkAttempt[] = [
  { size: 320, quality: 0.7 }, { size: 320, quality: 0.6 }, { size: 280, quality: 0.55 }, { size: 240, quality: 0.5 },
];

/** The copy's base64 JPEG, made from an opened photo's address, or null when it can't be made small enough */
export const makePhotoCopy = (photoUrl: string) => shrinkToJpeg(photoUrl, ATTEMPTS, MAX_PHOTO_COPY_BASE64, 'longest');

/** Whether an entry's copy was made from this photo, at today's size (one made larger before is made again) */
export function photoCopyIsOf(copy: unknown, photoKey: string): boolean {
  if (!copy || typeof copy !== 'object') return false;
  const { source, jpeg } = copy as { source?: unknown; jpeg?: unknown };
  return source === photoKey && typeof jpeg === 'string' && jpeg.length <= MAX_PHOTO_COPY_BASE64;
}

/** What an entry's copy needs: made (or made again) from this photo, taken off (no photo now), or nothing */
export function photoCopyNeed(metadata: Record<string, unknown> | undefined, photoKey: string | undefined): 'make' | 'remove' | 'none' {
  const copy = metadata?.[PHOTO_COPY_KEY];
  if (!photoKey) return copy ? 'remove' : 'none';
  return photoCopyIsOf(copy, photoKey) ? 'none' : 'make';
}

/** A save that rebuilt the metadata without the copy (the journal builds it afresh) keeps the
    one the entry had while that photo is still on the entry; a save that sets or clears the
    key itself decides. */
export function withPhotoCopyKept(
  existing: Record<string, unknown> | null | undefined, metadata: Record<string, unknown>,
): Record<string, unknown> {
  if (PHOTO_COPY_KEY in metadata) return metadata;
  const copy = existing?.[PHOTO_COPY_KEY] as { source?: unknown } | undefined;
  if (!copy || typeof copy !== 'object') return metadata;
  const images = Array.isArray(metadata._images) ? metadata._images as { key?: unknown }[] : [];
  return images.some(img => img?.key === copy.source) ? { ...metadata, [PHOTO_COPY_KEY]: copy } : metadata;
}
