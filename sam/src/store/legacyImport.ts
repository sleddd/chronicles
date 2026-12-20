/**
 * The one-time move of what was kept before the AI store: Smith's "AI Memory" (and its older topics) and saved
 * chats, already read and shaped by the app (client/src/services/legacyAiMove.ts), written here with the store's
 * own sealing, versions and turn hash chain.
 *  - Every record is created under the id it is given (version 1). Ids are stable, so a create the server refuses
 *    as a version conflict means the record is already there (moved before, or moved and since deleted): skipped.
 *  - A saved chat's conversation is created, then its turns appended in order, each chained to the one before.
 *    One already there with fewer turns than given (a move cut short) gets the rest. Once its turns are in, the
 *    row's summaryUpdatedAt is set to the last moved turn's time (the server's): an old chat moved today is not
 *    "a conversation with no recap yet" that the next turn would sum up as today's, and turns said in it since
 *    (a moved chat continued, then moved again) are still owed theirs.
 *  - One record that fails never stops the rest; each failure is listed with the entry it came from. Only what
 *    stops every write stops the move: the store not enabled (thrown), full or too many requests (the rest listed
 *    as not moved, to finish by moving again later).
 * Writes go one at a time (the server limits writes at once per account).
 */
import {
  AI_STORE_FULL, AI_STORE_NOT_ENABLED, AI_VERSION_CONFLICT, aiConversationSchema, aiLetterSchema, aiMemorySchema,
  type AiConversationRow,
} from '@chronicles/shared';
import type { LegacyConversationItem, LegacyImportBatch, LegacyImportCounts, LegacyImportResult } from '../contract.js';
import { AiStore, StoreError } from './aiStore.js';
import { newId } from '../util/ids.js';
import { errorMessage } from '../util/text.js';

const TOO_MANY_REQUESTS = 429;

const isConflict = (error: unknown): boolean => error instanceof StoreError && error.code === AI_VERSION_CONFLICT;

/** Why every write from here on would fail too, or null. */
function stoppingProblem(error: unknown): string | null {
  if (error instanceof StoreError && error.code === AI_STORE_FULL) return error.message || 'The AI store is full.';
  if (error instanceof StoreError && error.status === TOO_MANY_REQUESTS) {
    return 'Too many requests at once. Move again in a few minutes to finish.';
  }
  return null;
}

const emptyCounts = (): LegacyImportCounts => ({ added: 0, alreadyThere: 0, failed: [] });

type Outcome = 'added' | 'alreadyThere';

export async function importLegacy(store: AiStore, batch: LegacyImportBatch): Promise<LegacyImportResult> {
  const result: LegacyImportResult = { memories: emptyCounts(), letters: emptyCounts(), conversations: emptyCounts() };
  let stopped: string | null = null;

  const attempt = async (counts: LegacyImportCounts, id: string, entryId: number, write: () => Promise<Outcome>) => {
    if (stopped) {
      counts.failed.push({ id, entryId, problem: stopped });
      return;
    }
    try {
      counts[await write()]++;
    } catch (error) {
      if (error instanceof Error && error.message === AI_STORE_NOT_ENABLED) throw error;
      stopped = stoppingProblem(error);
      counts.failed.push({ id, entryId, problem: stopped ?? errorMessage(error) });
    }
  };

  /** A create that answers a version conflict: the record is already there. */
  const create = async (put: () => Promise<unknown>): Promise<Outcome> => {
    try {
      await put();
      return 'added';
    } catch (error) {
      if (isConflict(error)) return 'alreadyThere';
      throw error;
    }
  };

  for (const item of batch.memories) {
    const id = item.id.toLowerCase();
    await attempt(result.memories, id, item.entryId, () => create(() => store.putMemory(id, 1, aiMemorySchema.parse(item.memory))));
  }
  for (const item of batch.letters) {
    const id = item.id.toLowerCase();
    await attempt(result.letters, id, item.entryId, () => create(() => store.putLetter(id, 1, aiLetterSchema.parse(item.letter))));
  }
  for (const item of batch.conversations) {
    const id = item.id.toLowerCase();
    await attempt(result.conversations, id, item.entryId, () => moveConversation(store, id, item));
  }
  return result;
}

async function moveConversation(store: AiStore, id: string, item: LegacyConversationItem): Promise<Outcome> {
  const value = aiConversationSchema.parse(item.conversation);
  const turns = (item.turns ?? []).filter(turn => turn.content.trim());
  const meta = { startedAt: item.startedAt, endedAt: item.endedAt, summarizedThroughSeq: 0, summaryUpdatedAt: null };
  let row: AiConversationRow | undefined;
  try {
    await store.putConversation(id, 1, value, meta);
  } catch (error) {
    if (!isConflict(error)) throw error;
    row = (await store.conversationRows()).find(candidate => candidate.id === id);
    // Already there but not listed: deleted since (a conversation's delete leaves no row) or out of reach
    if (!row) return 'alreadyThere';
  }
  if (turns.length === 0) return row ? 'alreadyThere' : 'added';

  // The turns already there (a move cut short leaves some, a chat continued since has more): the rest follow on from the last one
  const existing = row ? await store.turnRows(id) : [];
  let previousCiphertext = existing.length ? existing[existing.length - 1].ciphertext : null;
  // When the last moved turn was stored (the server's time): turn number turns.length, never a turn said after the move
  let lastMovedTurnAt = existing.length >= turns.length ? existing[turns.length - 1].createdAt : null;
  for (let index = existing.length; index < turns.length; index++) {
    const turn = turns[index];
    const appended = await store.appendTurnRow(id, newId(), index + 1, { role: turn.role, content: turn.content, memoryChanges: [] }, previousCiphertext);
    previousCiphertext = appended.ciphertext;
    lastMovedTurnAt = appended.row?.createdAt ?? lastMovedTurnAt;
  }
  const appendedAny = existing.length < turns.length;

  // Its turns are in, and no recap is owed for them: the row's lastTurnAt is when they moved, not when they were said.
  // Marked up to the last moved turn only: turns said since in a continued chat are still owed their recap.
  if (!row || row.summaryUpdatedAt === null) {
    const version = row ? row.version + 1 : 2;
    const stored = row ? (await store.openConversation(row)).value : value;
    // Its head is the conversation's last turn: the last moved one, or the last said since in a continued chat
    const lastSeq = Math.max(existing.length, turns.length);
    const head = previousCiphertext ? await store.headOf(lastSeq, previousCiphertext) : undefined;
    await store.putConversation(id, version, stored, {
      startedAt: row?.startedAt ?? meta.startedAt,
      endedAt: row ? row.endedAt : meta.endedAt,
      summarizedThroughSeq: row?.summarizedThroughSeq ?? 0,
      summaryUpdatedAt: lastMovedTurnAt,
    }, head);
  }
  return row && !appendedAny ? 'alreadyThere' : 'added';
}
