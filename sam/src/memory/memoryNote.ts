/**
 * The memory note: Oread's hidden <<memory>> note (backend/src/stream/hiddenNotesFilter.js,
 * hiddenNotes.js, memory/memoryNoteParser.js), for one companion instead of a cast:
 *
 *   <<memory>>{"operations":[
 *     {"op":"add","kind":"fact|event|topic|critical","subject":"…","text":"…","tags":["…"],"occurred":"yyyy-mm-dd","said":"…"},
 *     {"op":"update","id":"<short id>","text":"…","subject":"…","said":"…"},
 *     {"op":"retire","id":"<short id>","state":"historical|superseded","by":"<short id>","said":"…"}
 *   ]}<</memory>>
 *
 * Everything from the opening tag on is held back from what streams to the person and from the
 * stored reply. As in Oread, models bend the format, so a bare list, a single operation, a
 * missing "op" on something with text, or an unknown kind are read as what they clearly are.
 */
import { MEMORY_KINDS, type AiMemory } from '@chronicles/shared';
import { cleanString, isPlainObject } from '../util/text.js';

export const NOTE_OPEN_TAG = '<<memory>>';
export const NOTE_CLOSE_TAG = '<</memory>>';
export const MAX_OPERATIONS_PER_TURN = 8;
const MAX_TEXT_LENGTH = 2_000;
const MAX_SAID_LENGTH = 1_000;
const FALLBACK_KIND: AiMemory['kind'] = 'fact';

// ---------------------------------------------------------------------------------------------
// Holding the note back while the reply streams
// ---------------------------------------------------------------------------------------------

/**
 * The note's opening tag as models may bend it ("<<memory>>", "<< Memory >>"), matched as
 * neutralizeNoteTags (util/text.ts) matches it, so any form it would neutralize is held back.
 */
const OPEN_TAG_PATTERN = /<<\s*memory\s*>>/i;
const CLOSE_TAG_PATTERN = /<<\s*\/\s*memory\s*>>/i;
/** An end of text that could still grow into the opening tag ("<", "<<", "<< mem", "<<memory "). */
const PARTIAL_OPEN_TAG = /<(?:<\s*(?:m(?:e(?:m(?:o(?:r(?:y\s*>?)?)?)?)?)?)?)?$/i;

/** The length of the end of `text` that could be the start of the note tag. */
function partialTagLength(text: string): number {
  return PARTIAL_OPEN_TAG.exec(text)?.[0].length ?? 0;
}

/**
 * Streams the reply up to the note: a tag split across chunks is held until it can be told apart
 * from reply text, and trailing whitespace is held until more text follows, so the blank line
 * before the note is never shown.
 */
export class HiddenNoteFilter {
  private held = '';
  private hiding = false;
  hidden = '';

  /** The text that may be shown now. */
  push(chunk: string): string {
    if (this.hiding) {
      this.hidden += chunk;
      return '';
    }
    const text = this.held + chunk;
    this.held = '';
    const tag = OPEN_TAG_PATTERN.exec(text);
    if (tag) {
      this.hiding = true;
      this.hidden += text.slice(tag.index);
      return text.slice(0, tag.index).replace(/\s+$/, '').replace(/\s*```(?:json)?\s*$/, '');
    }
    const withoutPartialTag = text.slice(0, text.length - partialTagLength(text));
    const showable = withoutPartialTag.replace(/\s+$/, '');
    this.held = text.slice(showable.length);
    return showable;
  }

  /** The stream ended: the last showable text. */
  finish(): string {
    const text = this.hiding ? '' : this.held.replace(/\s+$/, '');
    this.held = '';
    return text;
  }
}

// ---------------------------------------------------------------------------------------------
// Reading the note
// ---------------------------------------------------------------------------------------------

export type MemoryOperation =
  | { op: 'add'; kind: AiMemory['kind']; text: string; subject?: string; tags: string[]; occurredAt?: string; said: string }
  | { op: 'update'; id: string; text?: string; subject?: string; tags?: string[]; occurredAt?: string; said: string }
  | { op: 'retire'; id: string; state: 'historical' | 'superseded'; by?: string; said: string };

/** The body of the last note in the held-back text, or null (a note with no closing tag was cut off and is ignored). */
export function noteBody(hidden: string): string | null {
  const openings = [...hidden.matchAll(new RegExp(OPEN_TAG_PATTERN.source, 'gi'))];
  const last = openings[openings.length - 1];
  if (!last) return null;
  const bodyStart = last.index + last[0].length;
  const close = CLOSE_TAG_PATTERN.exec(hidden.slice(bodyStart));
  if (!close) return null;
  return hidden.slice(bodyStart, bodyStart + close.index);
}

function rawOperationsOf(body: string): unknown[] {
  const cleaned = body.replace(/```(?:json)?/g, '').trim();
  if (!cleaned) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(cleaned); } catch { return []; }
  if (Array.isArray(parsed)) return parsed;
  if (isPlainObject(parsed)) {
    if (Array.isArray(parsed.operations)) return parsed.operations;
    return [parsed];
  }
  return [];
}

function kindOf(value: unknown): AiMemory['kind'] {
  const kind = String(value ?? '').trim().toLowerCase();
  return (MEMORY_KINDS as readonly string[]).includes(kind) ? kind as AiMemory['kind'] : FALLBACK_KIND;
}

/** A real yyyy-mm-dd day as an ISO time (noon UTC, so the day reads the same everywhere), or undefined. */
function occurredAtOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return undefined;
  const date = new Date(`${value.trim()}T12:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value.trim() ? undefined : date.toISOString();
}

function tagsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(tag => cleanString(tag, 60)).filter((tag): tag is string => !!tag).slice(0, 20);
}

function readOperation(raw: unknown): MemoryOperation | null {
  if (!isPlainObject(raw)) return null;
  const text = cleanString(raw.text, MAX_TEXT_LENGTH);
  const id = cleanString(raw.id, 100);
  const said = cleanString(raw.said, MAX_SAID_LENGTH) ?? '';
  let op = String(raw.op ?? '').trim().toLowerCase();
  if (!op && !id && text) op = 'add';
  if (op === 'remove' || op === 'delete') op = 'retire';
  const subject = cleanString(raw.subject, 200);
  const occurredAt = occurredAtOf(raw.occurred ?? raw.occurredAt);
  if (op === 'add') {
    if (!text) return null;
    return { op: 'add', kind: kindOf(raw.kind), text, ...(subject ? { subject } : {}), tags: tagsOf(raw.tags) ?? [], ...(occurredAt ? { occurredAt } : {}), said };
  }
  if (op === 'update') {
    if (!id) return null;
    const tags = tagsOf(raw.tags);
    if (!text && !subject && !tags && !occurredAt) return null;
    return { op: 'update', id, ...(text ? { text } : {}), ...(subject ? { subject } : {}), ...(tags ? { tags } : {}), ...(occurredAt ? { occurredAt } : {}), said };
  }
  if (op === 'retire') {
    if (!id) return null;
    const by = cleanString(raw.by, 100);
    return { op: 'retire', id, state: raw.state === 'superseded' ? 'superseded' : 'historical', ...(by ? { by } : {}), said };
  }
  return null;
}

/** The note's operations, cleaned (at most MAX_OPERATIONS_PER_TURN); [] for no note or an unreadable one. */
export function parseMemoryNote(hidden: string): MemoryOperation[] {
  const body = noteBody(hidden);
  if (body === null) return [];
  return rawOperationsOf(body).map(readOperation).filter((operation): operation is MemoryOperation => operation !== null).slice(0, MAX_OPERATIONS_PER_TURN);
}
