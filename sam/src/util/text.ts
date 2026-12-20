/** Small text helpers: the prompt guard, word matching and JSON read out of a model's answer. */

/**
 * The tags of Sam's hidden memory note. Text written by anyone else (the person, an entry, a
 * tool's result, a stored memory or turn) has them rewritten into a look-alike before it goes into
 * a prompt, so nothing can pass for a note Sam wrote (Oread's promptSafety).
 */
const NOTE_TAG_PATTERN = /<<\s*(\/?)\s*memory\s*>>/gi;

export function neutralizeNoteTags(text: string): string {
  return text.replace(NOTE_TAG_PATTERN, (_tag, slash: string) => `\u2039${slash}memory\u203A`);
}

/** Lower case words of two or more letters or digits. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(word => word.length >= 2);
}

/** Text reduced to its words, one space apart, for loose comparison. */
export function normalized(text: string): string {
  return wordsOf(text).join(' ');
}

/** How much of `first`'s words `second` shares, 0–1 (Smith's AboutYouStore.overlap, by words). */
export function wordOverlap(first: string, second: string): number {
  const firstWords = new Set(wordsOf(first));
  const secondWords = new Set(wordsOf(second));
  if (firstWords.size === 0 || secondWords.size === 0) return 0;
  let shared = 0;
  for (const word of firstWords) if (secondWords.has(word)) shared++;
  return shared / Math.min(firstWords.size, secondWords.size);
}

/** A score for how well `text` matches `query`: the share of the query's words it holds. */
export function matchScore(query: string, text: string): number {
  const queryWords = [...new Set(wordsOf(query))];
  if (queryWords.length === 0) return 0;
  const textWords = new Set(wordsOf(text));
  const found = queryWords.filter(word => textWords.has(word) || [...textWords].some(candidate => candidate.startsWith(word) && word.length >= 4));
  return found.length / queryWords.length;
}

/** The first JSON object in a model's answer (code fences and words around it are ignored), or null. */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```(?:json)?/g, '');
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index++) {
    const character = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth++;
    else if (character === '}') {
      depth--;
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(cleaned.slice(start, index + 1));
          return isPlainObject(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A trimmed string, at most `maxLength` long, or undefined when there is none. */
export function cleanString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

/**
 * The text with its first letter capitalised (after any leading space), for a sentence whose start
 * was taken out. A word that keeps a capital inside it ("iPhone", "eBay") is left as it is.
 */
export function capitalisedStart(text: string): string {
  const first = /\S/.exec(text);
  if (!first) return text;
  const word = /^\S+/.exec(text.slice(first.index))![0];
  if (/^\p{Ll}+\p{Lu}/u.test(word)) return text;
  return text.slice(0, first.index) + text[first.index].toUpperCase() + text.slice(first.index + 1);
}

/** Fills {companion} and {person}. */
export function fillNames(template: string, companion: string, person: string): string {
  return template.split('{companion}').join(companion).split('{person}').join(person);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
