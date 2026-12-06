/**
 * Wallpapers (Settings → Theme → Background): photos from Unsplash and our
 * own (ids starting own-, no credit or link), served
 * from public/wallpapers — 2,400px wide, with 480 × 300 thumbnails for the
 * picker — and loaded only once chosen. The originals are kept outside the
 * app (src/assets/wallpaper, not committed). Each carries its credit:
 * "Photo by <name> on Unsplash", linking to the photo's page.
 */

import type { EntryImage } from '../services/imageStorage.js';
import { parseStoredImage } from './storedImage.js';

export interface Wallpaper {
  id: string;
  /** The photographer, as Unsplash credits them. None on our own photos */
  by?: string;
  /** The photo's Unsplash page. None on our own photos */
  url?: string;
  /** A hash of the built photo (npm run wallpapers), added to its address so a re-cropped photo
   *  is loaded afresh instead of from a browser's or the service worker's older copy */
  v?: string;
}

export const WALLPAPERS: Wallpaper[] = [
  { id: 'own-4d55c7f5-19c5-4921-9dad-be2b7720b1ac', v: '15d3d5f1' },
  { id: 'own-04da7d03-6dde-4422-a0f9-76f9d365a8ba', v: '95e13d03' },
  { id: 'own-12-sunset-dock', v: 'd73c7e6f' },
  { id: 'own-23800b7b-eaf9-469a-b95c-2e10519f0ded', v: 'a7a536b9' },
  { id: 'own-37030bbf-4088-4fa3-b248-74ce2e6694b3', v: '6bae1909' },
  { id: 'own-8b03fbb5-b64e-4504-a678-1bc62378244b', v: '73bab5ac' },
  { id: 'own-9a04f8c0-db99-427c-93f1-568c01c354c9', v: '7d56b840' },
  { id: 'own-9b76a2e7-679d-4b73-bdb7-3cc028b2d9b5', v: '5eb37ebc' },
  { id: 'own-a1c13867-4af6-443f-a95e-3bb5d13f5d74', v: '9772b322' },
  { id: 'own-autumn-serenity-in-a-zen-rock-garden-4', v: '3faaedb9' },
  { id: 'own-e2cf6b93-8fb1-4858-b70b-c8f2e6e12173', v: '926f89fc' },
  { id: 'own-misty-coastal-bay-with-rocky-shores-6', v: '90449599' },
  { id: 'own-misty-evergreen-mountainscape-3', v: '4599072d' },
  { id: 'own-misty-mountain-meadow-at-sunrise-4', v: 'ff95a139' },
  { id: 'own-misty-mountain-river-at-golden-dawn-5', v: '99af10be' },
  { id: 'own-misty-mountain-valley-at-sunrise-1', v: 'e3f098fb' },
  { id: 'own-misty-woodland-stream-and-cascades-2', v: 'dc4221b7' },
  { id: 'own-serene-stack-of-river-stones-6', v: 'c6ede7d4' },
  { id: 'own-tranquil-teal-coastline-at-dawn-3', v: '1fb4964c' },
  { id: 'own-tropical-paradise-with-mountain-coastline-1', v: '2c671977' },
  { id: 'own-tropical-pavilion-zen-retreat-5', v: 'bbbb7195' },
  { id: 'own-tropical-rainforest-waterfall-oasis-2', v: 'bbee71b6' },
];

const UTM = '?utm_source=chronicles&utm_medium=referral';

const versionOf = (id: string) => {
  const v = WALLPAPERS.find(w => w.id === id)?.v;
  return v ? `?v=${v}` : '';
};
export const wallpaperSrc = (id: string) => `/wallpapers/${id}.jpg${versionOf(id)}`;
export const wallpaperThumb = (id: string) => `/wallpapers/thumbs/${id}.jpg${versionOf(id)}`;
export const wallpaperById = (id: string | null | undefined) => (id ? WALLPAPERS.find(w => w.id === id) : undefined);
/** The photo's page, with Unsplash's referral tag */
export const wallpaperLink = (w: Wallpaper) => `${w.url}${UTM}`;
export const UNSPLASH_LINK = `https://unsplash.com/${UTM}`;

/* The choice is remembered per browser, so a reload shows it at once (the
   sealed `wallpaper` setting is the record; this is only a head start) */
const KEY = 'chronicles.wallpaper-v1';

/** The background everyone starts with: the user's pick (2026-12-06), our own photo 4d55c7f5…
 *  ("Misty Mountain Valley at Sunrise", "Serene Alpine Lake at Dawn", own-2 and Unsplash photos before it) */
export const DEFAULT_WALLPAPER = 'own-4d55c7f5-19c5-4921-9dad-be2b7720b1ac';

/** The default background for each theme — shown to anyone who hasn't picked one. Both themes
 *  start on the same photo */
export const DEFAULT_WALLPAPERS: Record<'light' | 'dark', string | null> = {
  light: DEFAULT_WALLPAPER,
  dark: DEFAULT_WALLPAPER,
};

/** The choice "never picked one": the theme's default, which changes with the theme */
export const DEFAULT_CHOICE = 'default';

/** What's saved when someone picks None — kept apart from "never chosen",
 *  which means the default */
export const NO_WALLPAPER = 'none';

/** The choice "my own photo" (only while Entry Images is on and set up): the photo
 *  itself is kept beside the choice in the sealed setting */
export const CUSTOM_WALLPAPER = 'custom';

/** The sealed `wallpaper` setting: just the choice (a photo's id / NO_WALLPAPER), or —
 *  once the person has a photo of their own — the choice with that photo, which is kept
 *  while another background is chosen so it can be picked again */
export type WallpaperSetting = string | { choice: string; custom: EntryImage } | null;

/** The person's own photo in a saved value (null: none) */
export function customWallpaperFrom(saved: unknown): EntryImage | null {
  return saved && typeof saved === 'object' ? parseStoredImage((saved as { custom?: unknown }).custom) : null;
}

/** What to save for a choice, keeping the person's own photo with it */
export function wallpaperSetting(choice: string | null, custom: EntryImage | null): WallpaperSetting {
  const value = choice ?? NO_WALLPAPER;
  return custom ? { choice: value, custom } : value;
}

/** The choice a saved value stands for: None → null, a known photo → it, the person's
 *  own photo → CUSTOM_WALLPAPER, nothing saved (or a photo that's since been removed)
 *  → DEFAULT_CHOICE, the theme's default */
export function resolveWallpaper(saved: unknown): string | null {
  if (saved && typeof saved === 'object') {
    const choice = (saved as { choice?: unknown }).choice;
    if (choice === CUSTOM_WALLPAPER) return customWallpaperFrom(saved) ? CUSTOM_WALLPAPER : DEFAULT_CHOICE;
    return resolveWallpaper(typeof choice === 'string' ? choice : null);
  }
  if (saved === NO_WALLPAPER) return null;
  // The browser's remembered choice: the photo itself arrives with the settings
  if (saved === CUSTOM_WALLPAPER) return CUSTOM_WALLPAPER;
  return typeof saved === 'string' && wallpaperById(saved) ? saved : DEFAULT_CHOICE;
}

/** The photo to show for a choice in a theme (null = none) */
export function shownWallpaper(choice: string | null, theme: 'light' | 'dark'): string | null {
  return choice === DEFAULT_CHOICE ? DEFAULT_WALLPAPERS[theme] : choice;
}

export function startingWallpaper(): string | null {
  try {
    return resolveWallpaper(localStorage.getItem(KEY));
  } catch { return DEFAULT_CHOICE; }
}

export function rememberWallpaper(id: string | null): void {
  try {
    localStorage.setItem(KEY, id ?? NO_WALLPAPER);
  } catch { /* storage unavailable */ }
}
