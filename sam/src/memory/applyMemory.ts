/**
 * Applies a memory note to the AI store (Oread's applyMemoryOperations.js / revertMemoryChanges,
 * for one companion), with the AI store's rules:
 *  - only what the person said: every operation carries "said", the person's own words it rests
 *    on, and is applied only when those words are in one of the person's messages in this
 *    conversation (text from entries, tools or earlier conversations can't save a memory). "said"
 *    must be more than a word or two, and what is remembered must be about those words: the
 *    memory's text shares a content word with them;
 *  - a memory the person wrote or edited (editedByPerson) is never changed;
 *  - each memory keeps its source (the conversation it came from);
 *  - every change is returned with the memory before and after, so a regenerated reply can undo it.
 * The memories are passed as one map per turn (memory/turnMemories.ts) and kept current here as
 * changes are written, so a turn lists and opens them once.
 */
import type { AiMemory, AiMemoryChange } from '@chronicles/shared';
import type { Stored } from '../contract.js';
import type { AiStore } from '../store/aiStore.js';
import type { MemoryOperation } from './memoryNote.js';
import { newId, resolveShortId } from '../util/ids.js';
import { normalized } from '../util/text.js';

/** How much of "said" must be found in one message when it isn't found there whole. */
const SAID_WORDS_FOUND = 0.8;
/** "said" must hold at least this many words, or this many characters (a single "yes" rests on nothing). */
const SAID_MIN_WORDS = 3;
const SAID_MIN_CHARACTERS = 15;
/** The loose match (most of the words, in any order) is only for a longer "said". */
const SAID_MIN_WORDS_FOR_LOOSE_MATCH = 4;
/** At most this many new memories from one reply: a memory is for what matters, not a log of the conversation. */
export const MAX_NEW_MEMORIES_PER_TURN = 3;
/** A new memory whose meaningful words are this much the same as a current one's is the same memory said again. */
const SAME_MEMORY = 0.8;
/** Two words count as the same when they share this long a start ("tomato", "tomatoes"). */
const SHARED_STEM_LENGTH = 4;

/** Words that say nothing of what a memory is about. */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'so', 'yet', 'if', 'then', 'than', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with',
  'from', 'into', 'onto', 'about', 'as', 'up', 'down', 'out', 'over', 'off', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'do', 'does', 'did', 'done', 'have', 'has', 'had', 'having', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'i', 'im', 'ive', 'id', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'he', 'him', 'his', 'she', 'her', 'hers', 'it', 'its',
  'we', 'us', 'our', 'ours', 'they', 'them', 'their', 'theirs', 'themselves', 'this', 'that', 'these', 'those', 'there', 'here',
  'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'all', 'any', 'some', 'no', 'not', 'yes', 'yeah', 'ok', 'okay',
  'just', 'very', 'really', 'too', 'also', 'now', 'still', 'again', 'once', 'more', 'most', 'much', 'many', 'such', 'only', 'own',
  'same', 'other', 'each', 'every', 'both', 'few', 'get', 'got', 'gets', 'person', 'user', 'thing', 'things', 's', 't', 'm', 're', 've', 'll', 'd',
]);

/** Lower case words (letters and digits), single letters included; apostrophes dropped, so "don't" and "dont" are one word. */
function wordsIn(text: string): string[] {
  return text.toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(Boolean);
}

/**
 * Edits between two words (insert, delete, change, or two letters swapped), stopping once past `limit`.
 * Models fix the person's typos when they copy "said" ("friedn" → "friend"), so the person's words are
 * matched with a slip or two allowed: one in a word of four letters or more, two from eight.
 */
function editsWithin(first: string, second: string, limit: number): boolean {
  if (Math.abs(first.length - second.length) > limit) return false;
  let before: number[] = [];
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let i = 1; i <= first.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= second.length; j++) {
      const cost = first[i - 1] === second[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && first[i - 1] === second[j - 2] && first[i - 2] === second[j - 1]) value = Math.min(value, before[j - 2] + 1);
      current.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return false;
    before = previous;
    previous = current;
  }
  return previous[second.length] <= limit;
}

/** The same word, allowing for a typo on either side. */
function typedAlike(first: string, second: string): boolean {
  if (first === second) return true;
  const shorter = Math.min(first.length, second.length);
  if (shorter < 4) return false;
  return editsWithin(first, second, shorter >= 8 ? 2 : 1);
}

const contentWords = (text: string): string[] => wordsIn(text).filter(word => word.length >= 3 && !STOPWORDS.has(word));

function sameWord(first: string, second: string): boolean {
  if (typedAlike(first, second)) return true;
  if (first.length < SHARED_STEM_LENGTH || second.length < SHARED_STEM_LENGTH) return false;
  return first.startsWith(second) || second.startsWith(first) || first.slice(0, SHARED_STEM_LENGTH + 1) === second.slice(0, SHARED_STEM_LENGTH + 1);
}

/** Whether "said" is long enough to rest a memory on. */
export function isSubstantialSaid(said: string): boolean {
  const words = wordsIn(said);
  return words.length >= SAID_MIN_WORDS || words.join(' ').length >= SAID_MIN_CHARACTERS;
}

/**
 * Whether `said` is the person's own words: long enough to mean something, and found whole in one
 * of their messages (case, punctuation, apostrophes, spacing and a typo per word aside); or, for
 * four words or more, nearly all its words are in one message.
 */
export function isSaidByPerson(said: string, personMessages: string[]): boolean {
  if (!isSubstantialSaid(said)) return false;
  const saidWords = wordsIn(said);
  const saidText = saidWords.join(' ');
  for (const message of personMessages) {
    const messageWords = wordsIn(message);
    if (` ${messageWords.join(' ')} `.includes(` ${saidText} `)) return true;
    // Found in order, typos allowed
    for (let start = 0; start + saidWords.length <= messageWords.length; start++) {
      if (saidWords.every((word, index) => typedAlike(word, messageWords[start + index]))) return true;
    }
    if (saidWords.length >= SAID_MIN_WORDS_FOR_LOOSE_MATCH) {
      const found = saidWords.filter(word => messageWords.some(messageWord => typedAlike(word, messageWord))).length;
      if (found / saidWords.length >= SAID_WORDS_FOUND) return true;
    }
  }
  return false;
}

/**
 * Whether two memories say the same thing: their meaningful words (stopwords aside, a typo or a
 * word's ending allowed) nearly all shared, both ways — "Joanna, their sister, lives in Leeds"
 * and "Their sister Joanna lives in Leeds", never "They like coffee" and "They don't like coffee".
 */
export function saysTheSame(first: string, second: string): boolean {
  const firstWords = [...new Set(contentWords(first))];
  const secondWords = [...new Set(contentWords(second))];
  if (firstWords.length < 2 || secondWords.length < 2) return normalized(first) === normalized(second);
  const shared = firstWords.filter(word => secondWords.some(other => sameWord(word, other))).length;
  const union = firstWords.length + secondWords.length - shared;
  return shared / union >= SAME_MEMORY;
}

/** Whether what is remembered is about the words it rests on: the memory's text shares a content word with "said". */
export function restsOnSaid(memoryText: string, said: string): boolean {
  const saidWords = contentWords(said);
  return contentWords(memoryText).some(word => saidWords.some(saidWord => sameWord(word, saidWord)));
}

export interface ApplyResult {
  changes: AiMemoryChange[];
  /** Operations not applied, and why (for the developer panel). */
  declined: string[];
}

export async function applyMemoryOperations(options: {
  store: AiStore;
  /** The memories by id, as this turn sees them; updated in place as changes are written. */
  memories: Map<string, Stored<AiMemory>>;
  operations: MemoryOperation[];
  /** The person's messages in this conversation (each on its own: "said" must be found in one). */
  personMessages: string[];
  conversationId: string;
}): Promise<ApplyResult> {
  const { store, operations, personMessages, conversationId, memories: byId } = options;
  const changes: AiMemoryChange[] = [];
  const declined: string[] = [];
  let added = 0;

  for (const operation of operations) {
    try {
      await applyOne(operation);
    } catch (error) {
      declined.push(`${operation.op}: failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  return { changes, declined };

  async function applyOne(operation: MemoryOperation): Promise<void> {
    if (!isSaidByPerson(operation.said, personMessages)) {
      declined.push(`${operation.op}: not in what the person said`);
      return;
    }
    if (operation.op === 'add') {
      if (!restsOnSaid(operation.text, operation.said)) { declined.push('add: the memory isn\'t about what the person said'); return; }
      const duplicate = [...byId.values()].some(memory => memory.value.state === 'current' && saysTheSame(memory.value.text, operation.text));
      if (duplicate) { declined.push('add: already remembered'); return; }
      if (added >= MAX_NEW_MEMORIES_PER_TURN) { declined.push(`add: more than ${MAX_NEW_MEMORIES_PER_TURN} new memories in one reply`); return; }
      added++;
      const memory: AiMemory = {
        text: operation.text,
        kind: operation.kind,
        ...(operation.subject ? { subject: operation.subject } : {}),
        tags: operation.tags,
        ...(operation.occurredAt ? { occurredAt: operation.occurredAt } : {}),
        state: 'current',
        relatedIds: [],
        source: 'conversation',
        conversationId,
        editedByPerson: false,
      };
      const saved = await store.putMemory(newId(), 1, memory);
      byId.set(saved.id, saved);
      changes.push({ op: 'add', memoryId: saved.id, before: null, after: saved.value });
      return;
    }
    const memoryId = resolveShortId(operation.id, byId.keys());
    const existing = memoryId ? byId.get(memoryId) : undefined;
    if (!existing) { declined.push(`${operation.op}: no memory ${operation.id}`); return; }
    if (existing.value.editedByPerson) { declined.push(`${operation.op}: ${operation.id} was written by the person`); return; }
    // An update's new text, or the memory as it is (a retirement, an update of its tags), must be about what they said
    const about = operation.op === 'update' && operation.text ? operation.text : existing.value.text;
    if (!restsOnSaid(about, operation.said)) { declined.push(`${operation.op}: the memory isn't about what the person said`); return; }
    let after: AiMemory;
    if (operation.op === 'update') {
      after = {
        ...existing.value,
        ...(operation.text ? { text: operation.text } : {}),
        ...(operation.subject ? { subject: operation.subject } : {}),
        ...(operation.tags ? { tags: operation.tags } : {}),
        ...(operation.occurredAt ? { occurredAt: operation.occurredAt } : {}),
      };
    } else {
      const byMemoryId = operation.by ? resolveShortId(operation.by, byId.keys()) : null;
      after = {
        ...existing.value,
        state: operation.state,
        ...(byMemoryId && !existing.value.relatedIds.includes(byMemoryId) ? { relatedIds: [...existing.value.relatedIds, byMemoryId].slice(0, 20) } : {}),
      };
    }
    const saved = await store.putMemory(existing.id, existing.version + 1, after);
    byId.set(saved.id, saved);
    changes.push({ op: operation.op, memoryId: existing.id, before: existing.value, after: saved.value });
  }
}

const sameMemory = (first: AiMemory, second: AiMemory): boolean => JSON.stringify(first) === JSON.stringify(second);

/** The memories by id, listed and opened from the store (`cached`: what was kept, when fresh — a chat turn). */
export async function memoriesById(store: AiStore, options: { cached?: boolean } = {}): Promise<Map<string, Stored<AiMemory>>> {
  const { memories } = await store.memories(options);
  return new Map(memories.map(memory => [memory.id, memory]));
}

/**
 * Undoes a turn's memory changes, newest first. A memory changed since (by the person or a later
 * turn) is left as it is now: their change wins. Returns how many were undone. `memories`: the
 * turn's map (kept current here); read from the store when not given.
 */
export async function revertMemoryChanges(store: AiStore, changes: AiMemoryChange[], memories?: Map<string, Stored<AiMemory>>): Promise<number> {
  if (changes.length === 0) return 0;
  const byId = memories ?? await memoriesById(store);
  let undone = 0;
  for (const change of [...changes].reverse()) {
    const current = byId.get(change.memoryId);
    if (change.after && (!current || !sameMemory(current.value, change.after))) continue;
    if (!current) continue;
    if (change.before === null) {
      await store.deleteMemory(change.memoryId);
      byId.delete(change.memoryId);
    } else {
      const restored = await store.putMemory(current.id, current.version + 1, change.before);
      byId.set(restored.id, restored);
    }
    undone++;
  }
  return undone;
}

/**
 * The memories as they will be once `changes` are undone, without writing anything: what a reply
 * written in place of an earlier one sees (that reply's changes are undone only once the new one
 * is saved). A memory changed since keeps its current value, as revertMemoryChanges keeps it.
 * Ids and versions stay the store's, so a change written from this view lands on the stored record.
 */
export function memoriesAfterUndo(memories: Map<string, Stored<AiMemory>>, changes: AiMemoryChange[]): Map<string, Stored<AiMemory>> {
  const view = new Map(memories);
  for (const change of [...changes].reverse()) {
    const current = view.get(change.memoryId);
    if (!current || (change.after && !sameMemory(current.value, change.after))) continue;
    if (change.before === null) view.delete(change.memoryId);
    else view.set(change.memoryId, { ...current, value: change.before });
  }
  return view;
}
