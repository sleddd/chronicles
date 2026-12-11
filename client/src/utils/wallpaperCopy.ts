/* A copy of the person's own background photo for the Smith app (the sealed
   `wallpaperCopy` setting). Their photos live in their own storage bucket, whose
   keys the app is never given; this small copy, sealed with the account's key
   like every setting, lets it show the same background without them. It is made
   while the photo is the background, and cleared once it no longer is one. */

import { shrinkToJpeg, type ShrinkAttempt } from './shrinkToJpeg.js';

export const WALLPAPER_COPY_KEY = 'wallpaperCopy';

/** The copy: which photo it was made from (its object key), and the JPEG as base64 */
export interface WallpaperCopy {
  source: string;
  jpeg: string;
}

/** A setting is capped at 64 KB once sealed; the JPEG's base64 keeps well inside it */
export const MAX_COPY_BASE64 = 44_000;

/** Widths and qualities tried in turn, the first that fits being kept */
const ATTEMPTS: ShrinkAttempt[] = [
  { size: 1280, quality: 0.72 }, { size: 1280, quality: 0.6 }, { size: 1100, quality: 0.55 },
  { size: 960, quality: 0.5 }, { size: 800, quality: 0.45 }, { size: 640, quality: 0.4 },
];

/** The copy's base64 JPEG, made from an opened photo's address, or null when it can't be made small enough */
export const makeWallpaperCopy = (photoUrl: string) => shrinkToJpeg(photoUrl, ATTEMPTS, MAX_COPY_BASE64, 'width');

/** Whether a saved copy is one made from this photo */
export function copyIsOf(copy: unknown, photoKey: string): boolean {
  return !!copy && typeof copy === 'object' && (copy as { source?: unknown }).source === photoKey;
}
