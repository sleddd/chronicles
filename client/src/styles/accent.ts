/**
 * The accent colours (the user's palette, 2026-12-06): each is one identity with two shades — a
 * deeper one for light theme and a lighter one for dark. An account's saved accent is the
 * identity's LIGHT hex (the setting has always been a hex); `accentFor` gives the shade to draw
 * in the theme showing.
 */
export const ACCENT_IDENTITIES: { name: string; light: string; dark: string }[] = [
  // The app's original Teal, kept as the default (the user's call): #34a5a2 in dark, as it always
  // was, and the deeper shade light theme always drew its text and outlines in
  { name: 'Classic teal', light: '#23706e', dark: '#34a5a2' },
  { name: 'Terracotta', light: '#a34f3d', dark: '#db907b' },
  { name: 'Rosewood',   light: '#a13f59', dark: '#d9849a' },
  { name: 'Mulberry',   light: '#873e68', dark: '#c482ad' },
  { name: 'Dusty rose', light: '#a04e70', dark: '#d99ab2' },
  { name: 'Copper',     light: '#98532f', dark: '#d49a70' },
  { name: 'Amber',      light: '#89621e', dark: '#d7b16c' },
  { name: 'Olive',      light: '#65702d', dark: '#abb76e' },
  { name: 'Sage',       light: '#527443', dark: '#98bb87' },
  { name: 'Forest',     light: '#356b50', dark: '#80b69a' },
  { name: 'Jade',       light: '#28775d', dark: '#6dba9d' },
  { name: 'Teal',       light: '#347d70', dark: '#65b5a4' },
  { name: 'Lagoon',     light: '#26757e', dark: '#6bbac2' },
  { name: 'Ocean',      light: '#316b91', dark: '#7cafd0' },
  { name: 'Steel blue', light: '#4a687e', dark: '#91adc3' },
  { name: 'Indigo',     light: '#495ba3', dark: '#929fdf' },
  { name: 'Lavender',   light: '#7058a1', dark: '#b2a0d9' },
  { name: 'Orchid',     light: '#884b91', dark: '#c393d0' },
  { name: 'Graphite',   light: '#596674', dark: '#a5b0bd' },
];

/** Classic teal (the original #34a5a2) — the accent every account starts with, and the fallback
 *  wherever an accent is missing. (An identity's light hex, as every saved accent is.) */
export const DEFAULT_ACCENT_COLOR = '#23706e';

/** The identity a saved accent belongs to (by either of its shades), if it is one of ours */
export function accentIdentity(saved: string | null | undefined) {
  const hex = (saved ?? '').toLowerCase();
  return ACCENT_IDENTITIES.find(i => i.light === hex || i.dark === hex);
}

/** The shade to draw for a saved accent in a theme: the identity's light or dark shade; a colour
 *  that isn't one of ours (an older custom hex) is used as it is in both themes */
export function accentFor(saved: string | null | undefined, theme: 'light' | 'dark'): string {
  const id = accentIdentity(saved);
  return id ? id[theme] : saved || accentFor(DEFAULT_ACCENT_COLOR, theme);
}

/**
 * The accent as a plain hex colour, else the default (Teal). The saved accent is a readable
 * setting — the server could send any text — and it ends up in CSS, so nothing
 * but a hex colour is ever taken.
 */
export function safeAccent(value: unknown): string {
  if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return DEFAULT_ACCENT_COLOR;
  const hex = RETUNED_PRESETS[value.toLowerCase()] ?? value;
  // One of ours: always its light shade (the saved form), whichever shade came in
  return accentIdentity(hex)?.light ?? hex;
}

/* The presets before 2026-12-06 (and Taupe's earlier shades): a saved accent is its hex, so an
   account that chose one gets the nearest identity of the new palette */
const RETUNED_PRESETS: Record<string, string> = {
  '#b54a3c': '#a34f3d', // Brick → Terracotta
  '#c9694f': '#a34f3d', // Coral → Terracotta
  '#b8455e': '#a13f59', // Rose → Rosewood
  '#9c3f6b': '#873e68', // Berry → Mulberry
  '#7e4a7f': '#873e68', // Plum → Mulberry
  '#c06f86': '#a04e70', // Blush → Dusty rose
  '#b0653f': '#98532f', // Terracotta (old) → Copper
  '#6e4f3f': '#98532f', // Cocoa → Copper
  '#a39080': '#98532f', // Taupe → Copper
  '#8a7564': '#98532f',
  '#9c8877': '#98532f',
  '#b8853d': '#89621e', // Amber
  '#9f8a35': '#89621e', // Ochre → Amber
  '#7d8a3e': '#65702d', // Olive
  '#6f9a58': '#527443', // Sage
  '#5b7a4a': '#527443', // Moss → Sage
  '#3f6e4f': '#356b50', // Forest
  '#3c8f73': '#28775d', // Jade
  '#4fa38a': '#28775d', // Mint → Jade
  '#2f7f9e': '#26757e', // Ocean (old) → Lagoon
  '#4a8fc0': '#316b91', // Sky → Ocean
  '#2e4a7d': '#316b91', // Navy → Ocean
  '#4f7390': '#4a687e', // Steel → Steel blue
  '#3d64b8': '#495ba3', // Denim → Indigo
  '#4d4fa3': '#495ba3', // Indigo
  '#6e53ac': '#7058a1', // Purple → Lavender
  '#8a74b8': '#7058a1', // Lavender
  '#8a4fa3': '#884b91', // Violet → Orchid
  '#5a6b7d': '#596674', // Slate → Graphite
  '#4a4a4a': '#596674', // Graphite
};
