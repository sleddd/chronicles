/**
 * Applies a memory note to the AI store (Oread's applyMemoryOperations.js / revertMemoryChanges,
 * for one companion), with the AI store's rules:
 *  - only what the person said: every operation carries "said", the person's own words it rests
 *    on, and is applied only when those words are in what the person said in this conversation
 *    (text from entries, tools or earlier conversations can't save a memory);
 *  - a memory the person wrote or edited (editedByPerson) is never changed;
 *  - each memory keeps its source (the conversation it came from);
 *  - every change is returned with the memory before and after, so a regenerated reply can undo it.
 */
import type { AiMemory, AiMemoryChange } from '@chronicles/shared';
import type { Stored } from '../contract.js';
import type { AiStore } from '../store/aiStore.js';
import type { MemoryOperation } from './memoryNote.js';
import { newId, resolveShortId } from '../util/ids.js';
import { normalized, wordsOf } from '../util/text.js';

/** How much of "said" must be found among the person's words when it isn't found whole. */
const SAID_WORDS_FOUND = 0.8;
const SAID_MIN_WORDS_FOR_LOOSE_MATCH = 3;

/** Whether `said` is the person's own words: found whole in what they said (loosely: case, punctuation and spacing aside), or nearly all its words are. */
export function isSaidByPerson(said: string, personWords: string): boolean {
  const saidNormalized = normalized(said);
  if (!saidNormalized) return false;
  const personNormalized = normalized(personWords);
  if (` ${personNormalized} `.includes(` ${saidNormalized} `)) return true;
  const saidWords = wordsOf(said);
  if (saidWords.length < SAID_MIN_WORDS_FOR_LOOSE_MATCH) return false;
  const personSet = new Set(wordsOf(personWords));
  return saidWords.filter(word => personSet.has(word)).length / saidWords.length >= SAID_WORDS_FOUND;
}

export interface ApplyResult {
  changes: AiMemoryChange[];
  /** Operations not applied, and why (for the developer panel). */
  declined: string[];
}

export async function applyMemoryOperations(options: {
  store: AiStore;
  memories: Stored<AiMemory>[];
  operations: MemoryOperation[];
  personWords: string;
  conversationId: string;
}): Promise<ApplyResult> {
  const { store, operations, personWords, conversationId } = options;
  const byId = new Map(options.memories.map(memory => [memory.id, memory]));
  const changes: AiMemoryChange[] = [];
  const declined: string[] = [];

  for (const operation of operations) {
    try {
      await applyOne(operation);
    } catch (error) {
      declined.push(`${operation.op}: failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  return { changes, declined };

  async function applyOne(operation: MemoryOperation): Promise<void> {
    if (!isSaidByPerson(operation.said, personWords)) {
      declined.push(`${operation.op}: not in what the person said`);
      return;
    }
    if (operation.op === 'add') {
      const duplicate = [...byId.values()].some(memory => memory.value.state === 'current' && normalized(memory.value.text) === normalized(operation.text));
      if (duplicate) { declined.push('add: already remembered'); return; }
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

/**
 * Undoes a turn's memory changes, newest first. A memory changed since (by the person or a later
 * turn) is left as it is now: their change wins. Returns how many were undone.
 */
export async function revertMemoryChanges(store: AiStore, changes: AiMemoryChange[]): Promise<number> {
  if (changes.length === 0) return 0;
  const { memories } = await store.memories();
  const byId = new Map(memories.map(memory => [memory.id, memory]));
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
