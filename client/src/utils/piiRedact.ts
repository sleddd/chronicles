/**
 * Personal details out of everything sent to an AI provider (pure).
 *
 * Every request goes through `completeTurns` in services/aiAssistant.ts, which
 * makes one redactor per request: the system prompt and every turn are
 * redacted with it, so one value gets one placeholder throughout ("Sam" is
 * [PERSON_1] everywhere), and the answer has the real values put back before
 * anyone reads or saves it. The table lives only for that request.
 *
 * Found by pattern: email addresses, web links, IP addresses, phone numbers
 * (toll-free ones are left — they are businesses and helplines, such as the
 * crisis lines the safety rules name), Social Security numbers, card numbers
 * (Luhn-checked), street addresses and PO boxes, and numbers or IDs named as
 * one ("account 12345678", "passport no. X1234567", "routing #…", "IBAN …").
 * Found by name: the names handed in (the person's own, the ones they list,
 * meeting attendees) — nothing in the browser can recognise a name by itself.
 */

export type PiiKind = 'PERSON' | 'EMAIL' | 'LINK' | 'IP' | 'PHONE' | 'SSN' | 'CARD' | 'ACCOUNT' | 'ID' | 'ADDRESS';

const KINDS: PiiKind[] = ['PERSON', 'EMAIL', 'LINK', 'IP', 'PHONE', 'SSN', 'CARD', 'ACCOUNT', 'ID', 'ADDRESS'];

/** What the model is told when anything was replaced */
export const PII_PLACEHOLDER_NOTE =
  'Some personal details in this request were replaced with placeholders such as [PERSON_1], [PHONE_1] or [ADDRESS_1]. ' +
  'Where you need one, write the placeholder exactly as it is. Never guess what a placeholder stands for, and never make up a name, number or address in its place.';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Luhn check, for card numbers */
function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const TOLL_FREE = /^(?:\+?1[\s.-]?)?\(?8(?:00|33|44|55|66|77|88)\)?/;

const STREET_SUFFIX =
  'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Ter|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Square|Sq|Trail|Trl|Loop|Crescent|Close|Alley';

interface Rule {
  kind: PiiKind;
  re: RegExp;
  /** The part of the match to replace (a capture group), else the whole match */
  group?: number;
  keep?: (value: string) => boolean;
}

// Order matters: an earlier rule's placeholders are never matched by a later one
const RULES: Rule[] = [
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'LINK', re: /\b(?:https?:\/\/|www\.)[^\s<>"'`)\]]+/gi },
  { kind: 'IP', re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
  { kind: 'IP', re: /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi },
  { kind: 'SSN', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  {
    kind: 'CARD',
    re: /\b[2-6]\d{3}(?:[ -]?\d{3,4}){2,4}\b/g,
    keep: v => {
      const d = v.replace(/\D/g, '');
      return d.length >= 13 && d.length <= 19 && luhn(d);
    },
  },
  // Named numbers: account / routing / IBAN, then IDs
  {
    kind: 'ACCOUNT',
    re: /\b(?:account|acct|routing|aba|iban|sort code|bsb)\b\.?\s*(?:number|no\.?|num|#)?\s*[:#]?\s*([A-Z]{2}\d{2}[A-Z0-9 ]{8,30}[A-Z0-9]|[0-9][0-9 -]{4,30}[0-9])/gi,
    group: 1,
  },
  {
    kind: 'ID',
    re: /\b(?:passport|driver'?s? licen[cs]e|licen[cs]e|member(?:ship)?|policy|patient|medical record|mrn|insurance|tax|ein|itin|nhs|medicare|medicaid|national insurance|social insurance|sin|id)\b\.?\s*(?:number|no\.?|num|#|id)?\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,24}[A-Z0-9])\b/gi,
    group: 1,
  },
  {
    kind: 'PHONE',
    re: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\b\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g,
    keep: v => {
      const d = v.replace(/\D/g, '');
      if (d.length < 10 || d.length > 15) return false;
      if (TOLL_FREE.test(v.trim())) return false;
      // A date or a run of years, not a number to call
      if (/^\d{4}[-./]\d{2}[-./]\d{2}$/.test(v.trim())) return false;
      return true;
    },
  },
  { kind: 'ADDRESS', re: /\b(?:P\.?\s?O\.?\s?Box|Post Office Box)\s+\d+\b/gi },
  {
    kind: 'ADDRESS',
    re: new RegExp(
      `\\b\\d{1,6}[A-Za-z]?\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z][A-Za-z'.-]*\\s+){0,4}(?:${STREET_SUFFIX})\\b\\.?` +
      // Optional unit, then city, state and ZIP
      `(?:,?\\s*(?:Apt|Apartment|Unit|Suite|Ste|#)\\.?\\s*[A-Za-z0-9-]+)?` +
      `(?:,\\s*[A-Z][A-Za-z .'-]{1,40}(?:,\\s*[A-Z]{2})?(?:\\s+\\d{5}(?:-\\d{4})?)?)?`,
      'g',
    ),
  },
  { kind: 'ADDRESS', re: /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/g },
];

const PLACEHOLDER_RE = new RegExp(`\\[?\\b(${KINDS.join('|')})_(\\d+)\\b\\]?`, 'g');

/**
 * The names to look for. A name of several words is matched in any case; a
 * one-word name, and each capitalised part of a longer one (three letters or
 * more), only as written with its capital — so "may", "will" or "rose" stay.
 */
export function nameTerms(names: readonly string[]): { multi: string[]; single: string[] } {
  const multi = new Set<string>();
  const single = new Set<string>();
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 80) continue;
    const words = name.split(' ');
    if (words.length === 1) {
      single.add(name);
      continue;
    }
    multi.add(name);
    for (const w of words) {
      const word = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      if (word.length >= 3 && /^\p{Lu}/u.test(word)) single.add(word);
    }
  }
  // Longest first, so "Sam Lee" wins over "Sam"
  const byLength = (a: string, b: string) => b.length - a.length;
  return { multi: [...multi].sort(byLength), single: [...single].sort(byLength) };
}

/** People's names out of free text such as "Sarah (manager), Sam and Jo" */
export function namesFromList(text: string): string[] {
  return text
    .replace(/\([^)]*\)/g, ' ')
    .split(/[,;/&\n]|\band\b|\bwith\b|\+/i)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(s => /^\p{Lu}/u.test(s) && s.length >= 2 && s.length <= 60 && s.split(' ').length <= 4);
}

export class PiiRedactor {
  private byValue = new Map<string, string>();
  private byToken = new Map<string, string>();
  private counts = new Map<PiiKind, number>();
  private exactRe: RegExp | null;
  private partRe: RegExp | null;

  constructor(names: readonly string[] = []) {
    this.exactRe = null;
    this.partRe = null;
    this.useNames(names);
  }

  /**
   * Look for these names from now on, keeping every placeholder handed out so far (a redactor
   * that lives longer than one request — Sam's shield — learns of a new name without forgetting
   * what [PERSON_1] stands for).
   */
  useNames(names: readonly string[]): void {
    const { multi, single } = nameTerms(names);
    const bounded = (list: string[]) => `(?<![\\p{L}\\p{N}_])(?:${list.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`;
    this.exactRe = multi.length ? new RegExp(bounded(multi), 'giu') : null;
    this.partRe = single.length ? new RegExp(bounded(single), 'gu') : null;
  }

  /** How many details were replaced so far */
  get size(): number { return this.byToken.size; }

  private tokenFor(kind: PiiKind, value: string): string {
    const key = `${kind}:${kind === 'PERSON' || kind === 'EMAIL' ? value.toLowerCase() : value}`;
    const known = this.byValue.get(key);
    if (known) return known;
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    const token = `[${kind}_${n}]`;
    this.byValue.set(key, token);
    this.byToken.set(`${kind}_${n}`, value);
    return token;
  }

  /** The text with every detail found swapped for its placeholder */
  redact(text: string): string {
    if (!text) return text;
    let out = text;
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      out = out.replace(rule.re, (match: string, ...rest: unknown[]) => {
        if (/\[[A-Z]+_\d+\]/.test(match)) return match;
        const part = rule.group ? rest[rule.group - 1] : match;
        if (typeof part !== 'string' || !part) return match;
        if (rule.keep && !rule.keep(part)) return match;
        const value = part.trim();
        const token = this.tokenFor(rule.kind, value);
        return rule.group ? match.replace(part, token) : match.replace(value, token);
      });
    }
    // Full names first, then single names and the parts of full ones
    if (this.exactRe) out = out.replace(this.exactRe, m => this.tokenFor('PERSON', m));
    if (this.partRe) out = out.replace(this.partRe, m => this.tokenFor('PERSON', m));
    return out;
  }

  /** The answer with the real values put back. In JSON, each value is escaped for a JSON string. */
  restore(text: string, json = false): string {
    if (!text || !this.byToken.size) return text;
    return text.replace(PLACEHOLDER_RE, (match: string, kind: string, n: string) => {
      const value = this.byToken.get(`${kind}_${n}`);
      if (value === undefined) return match;
      return json ? JSON.stringify(value).slice(1, -1) : value;
    });
  }
}
