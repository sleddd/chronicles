/**
 * Record ids. Sam has no crypto of its own (everything secret goes through the host), and an id
 * is not a secret: it only has to be unique and a valid UUID (version 4, RFC 9562 variant), so
 * Math.random, which every runtime has, is enough.
 */
const HEX_DIGITS = '0123456789abcdef';
const DASH_POSITIONS = new Set([8, 13, 18, 23]);
const VERSION_POSITION = 14;
const VARIANT_POSITION = 19;
const UUID_LENGTH = 36;

export function newId(): string {
  let id = '';
  for (let position = 0; position < UUID_LENGTH; position++) {
    if (DASH_POSITIONS.has(position)) id += '-';
    else if (position === VERSION_POSITION) id += '4';
    else if (position === VARIANT_POSITION) id += HEX_DIGITS[8 + Math.floor(Math.random() * 4)];
    else id += HEX_DIGITS[Math.floor(Math.random() * 16)];
  }
  return id;
}

/** How a memory is named to the model: the first 8 characters of its id (as Smith's shortID). */
export const SHORT_ID_LENGTH = 8;
export function shortId(id: string): string {
  return id.slice(0, SHORT_ID_LENGTH);
}

/** The full id a short one names, when exactly one id starts with it. */
export function resolveShortId(written: string, ids: Iterable<string>): string | null {
  const wanted = written.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (wanted.length < 4) return null;
  const matches = [...ids].filter(id => id.toLowerCase().startsWith(wanted));
  return matches.length === 1 ? matches[0] : null;
}
