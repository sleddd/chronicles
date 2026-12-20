import { isNativeApp } from './nativeBridge.js';

/** Where Chronicles is on the web: what links made inside Smith point to. */
export const CHRONICLES_WEB_ORIGIN = 'https://mydailychronicles.com';

/**
 * The origin for links other people (or other apps) open: a share link, a
 * public shelf, the calendar feed. In a browser it is this page's own origin,
 * as always. Inside Smith the page's origin is the app's private scheme
 * (smith://app), which nothing outside the app can open, so the links point to
 * the Chronicles website instead.
 */
export function publicWebOrigin(): string {
  if (isNativeApp()) return CHRONICLES_WEB_ORIGIN;
  return typeof location !== 'undefined' ? location.origin : '';
}
