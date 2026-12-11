/* Auto theme: light by day, dark at night, by the local clock. */

export type ThemePreference = 'light' | 'dark' | 'auto';

/** Light from 7:00 AM, dark from 7:00 PM (local time) */
export const AUTO_LIGHT_FROM_HOUR = 7;
export const AUTO_DARK_FROM_HOUR = 19;

/** The theme Auto shows at this moment */
export function autoThemeFor(date: Date = new Date()): 'light' | 'dark' {
  const h = date.getHours();
  return h >= AUTO_LIGHT_FROM_HOUR && h < AUTO_DARK_FROM_HOUR ? 'light' : 'dark';
}

/** The theme in effect for a preference */
export function resolveTheme(pref: ThemePreference, date: Date = new Date()): 'light' | 'dark' {
  return pref === 'auto' ? autoThemeFor(date) : pref;
}

/** A saved `themeMode` setting → a preference (unknown values → null) */
export function parseThemePreference(v: unknown): ThemePreference | null {
  return v === 'light' || v === 'dark' || v === 'auto' ? v : null;
}

/* The theme last chosen in this browser, so a fresh load (and the sign-in
   page, before any settings are read) starts in it instead of flashing
   another. Light when nothing's remembered. Per browser, not secret. */
const THEME_KEY = 'chronicles.theme-v1';

export function rememberedTheme(): ThemePreference | null {
  try { return parseThemePreference(localStorage.getItem(THEME_KEY)); } catch { return null; }
}

export function rememberTheme(pref: ThemePreference): void {
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* storage unavailable */ }
}

/** The theme to start in: the remembered one, else dark (the app's default theme) */
export const startingTheme = (): ThemePreference => rememberedTheme() ?? 'dark';

/** Page colour per theme (--bg-app), for the first paint and the browser bar */
export const PAGE_COLOR = { light: '#f5f7fa', dark: '#131519' } as const;

/** Sign in, sign up and recovery are always in the dark theme, whatever the person chose */
const AUTH_PATHS = ['/login', '/sign-up', '/register', '/recover'];
export const isAuthPath = (pathname: string): boolean => AUTH_PATHS.some(p => pathname === p || pathname.startsWith(`${p}/`));

/** The landing page and public shelves are always light (their templates pin the light tokens),
    so the page behind them and the browser bar are light too */
export const isLightPath = (pathname: string): boolean => pathname === '/' || pathname.startsWith('/public-shelf/');

/** The theme a path is drawn in whatever the person chose, if any */
export const forcedThemeFor = (pathname: string): 'light' | 'dark' | null =>
  isAuthPath(pathname) ? 'dark' : isLightPath(pathname) ? 'light' : null;

