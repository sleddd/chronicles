/**
 * The AI store as the server sees it: ids, order and timestamps in the clear, everything else
 * sealed on the device (AES-GCM with the account's AI data key). Each record is sealed with
 * associated data binding it to its account, table, id and version (`aiRecordAad`), so the
 * server can't swap rows between records or accounts, or pass off an older version as current.
 * A turn is bound to its account, conversation, seq and id (`aiTurnAad`), so it can't be moved
 * to another conversation or another place in its own. The key is the AI data key
 * (shared/src/ai/aiStoreKey.ts); records sealed before it existed are under the master key
 * until the one-time move seals them again.
 * Routes: server/src/routes/ai.ts. Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';
import { IV_FIELD } from '../validation/schemas.js';

export const AI_TABLES = ['memories', 'conversations', 'turns', 'letters', 'userSummary'] as const;
export type AiTable = typeof AI_TABLES[number];

/** The associated data a memory, letter, conversation or the user summary is sealed with (and must be opened with). */
export function aiRecordAad(accountUserId: string, table: AiTable, id: string, version: number): string {
  return `chronicles-ai:v1:${accountUserId}:${table}:${id}:${version}`;
}

/**
 * The associated data a turn is sealed with (and must be opened with): its account, its
 * conversation, its seq and its id. A turn opened with this can't have been moved to another
 * conversation or to another seq in its own. Turns sealed before this existed were bound with
 * `aiRecordAad(accountUserId, 'turns', id, 1)`; an opener tries that when this one fails.
 */
export function aiTurnAad(accountUserId: string, conversationId: string, seq: number, id: string): string {
  return `chronicles-ai:v2:${accountUserId}:turns:${conversationId}:${seq}:${id}`;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const sealed = (max: number) => z.string().min(24).max(max).regex(BASE64, 'Invalid ciphertext');
const ISO_DATE = z.string().datetime({ offset: true });
const UUID = z.string().uuid();

/** Largest sealed payload per table (base64 characters: 4 for every 3 bytes of ciphertext). */
export const AI_SEALED_MAX: Record<AiTable, number> = {
  memories: 20_000,
  conversations: 40_000,
  turns: 1_500_000,
  letters: 300_000,
  userSummary: 200_000,
};

/** What every row carries. A deleted memory or letter keeps its row as a tombstone (no ciphertext) so every device sees the deletion. */
const rowBase = {
  id: UUID,
  ciphertext: z.string().nullable(),
  iv: z.string().nullable(),
  version: z.number().int().min(1),
  createdAt: ISO_DATE,
  updatedAt: ISO_DATE,
};

export const aiMemoryRowSchema = z.object({ ...rowBase, deletedAt: ISO_DATE.nullable() });
export const aiLetterRowSchema = z.object({ ...rowBase, deletedAt: ISO_DATE.nullable() });
export const aiConversationRowSchema = z.object({
  ...rowBase,
  startedAt: ISO_DATE,
  endedAt: ISO_DATE.nullable(),
  lastTurnAt: ISO_DATE.nullable(),
  /** The last turn the sealed recap covers (0: none yet). */
  summarizedThroughSeq: z.number().int().min(0),
  summaryUpdatedAt: ISO_DATE.nullable(),
});
export const aiTurnRowSchema = z.object({
  id: UUID,
  conversationId: UUID,
  seq: z.number().int().min(1),
  ciphertext: z.string(),
  iv: z.string(),
  createdAt: ISO_DATE,
});
export const aiUserSummaryRowSchema = z.object({ ...rowBase, compiledAt: ISO_DATE });

export type AiMemoryRow = z.infer<typeof aiMemoryRowSchema>;
export type AiLetterRow = z.infer<typeof aiLetterRowSchema>;
export type AiConversationRow = z.infer<typeof aiConversationRowSchema>;
export type AiTurnRow = z.infer<typeof aiTurnRowSchema>;
export type AiUserSummaryRow = z.infer<typeof aiUserSummaryRowSchema>;

// ---- Requests ----

/** PUT a memory, letter or the user summary: the new sealed value and its version, one above the stored one (1 to create). */
const putSealed = (table: AiTable) => z.object({
  ciphertext: sealed(AI_SEALED_MAX[table]),
  iv: IV_FIELD,
  version: z.number().int().min(1),
});
export const putAiMemorySchema = putSealed('memories');
export const putAiLetterSchema = putSealed('letters');
export const putAiUserSummarySchema = putSealed('userSummary').extend({ compiledAt: ISO_DATE });
export const putAiConversationSchema = putSealed('conversations').extend({
  startedAt: ISO_DATE,
  endedAt: ISO_DATE.nullable(),
  summarizedThroughSeq: z.number().int().min(0),
  summaryUpdatedAt: ISO_DATE.nullable(),
});
/** POST a turn: append-only; `seq` must be exactly one past the conversation's last turn. Turns are never updated. */
export const postAiTurnSchema = z.object({
  id: UUID,
  seq: z.number().int().min(1),
  ciphertext: sealed(AI_SEALED_MAX.turns),
  iv: IV_FIELD,
});
/**
 * POST /api/ai/conversations/:id/exchange: a chat turn saved in one request — the person's message and the reply
 * appended in order (each exactly as POST …/turns would), then the conversation saved with its new head (as PUT
 * /api/ai/conversations/:id would). It stops at the first turn refused, with that route's answer; a conversation
 * refused after the turns were saved is answered 200 with `conversationError`, as the turns stand.
 */
export const postAiExchangeSchema = z.object({
  turns: z.array(postAiTurnSchema).min(1).max(2),
  conversation: putAiConversationSchema,
});
export type PostAiExchange = z.infer<typeof postAiExchangeSchema>;

/**
 * PUT /api/ai/conversations/:id/turns/:turnId: the one change a turn ever has — its sealed value replaced when the
 * AI store moves from the master key to the AI data key (Sam's moveToAiKey), with the previous-turn hash it carries
 * recomputed. Only an existing turn, at the same id, conversation and seq; never a new one, and never by the
 * Chronicles AI app's session. Everything else about turns stays append-only.
 */
export const resealAiTurnSchema = z.object({
  seq: z.number().int().min(1),
  ciphertext: sealed(AI_SEALED_MAX.turns),
  iv: IV_FIELD,
});
/**
 * DELETE /api/ai/enable: turn the AI store off. keep=true switches it off and keeps the data: every
 * route but /enable answers AI_STORE_NOT_ENABLED until POST /enable switches it on again, with the
 * data as it was. keep=false deletes every AI table, and the data with them.
 */
export const disableAiStoreSchema = z.object({ keep: z.boolean() });

export type PutAiMemory = z.infer<typeof putAiMemorySchema>;
export type PutAiLetter = z.infer<typeof putAiLetterSchema>;
export type PutAiUserSummary = z.infer<typeof putAiUserSummarySchema>;
export type PutAiConversation = z.infer<typeof putAiConversationSchema>;
export type PostAiTurn = z.infer<typeof postAiTurnSchema>;
export type ResealAiTurn = z.infer<typeof resealAiTurnSchema>;

// ---- Responses ----

/**
 * GET, POST and DELETE /api/ai/enable — whether the account's AI store is there and switched on (the server's only view
 * of "Extended"). GET also says whether it `exists`: its tables are there, switched on or off (data kept while
 * Extended is off).
 */
export interface AiStoreStatus { enabled: boolean; exists?: boolean }
/** The answer for an account without AI tables, or with its store switched off (keep=true), on every AI route but /enable. */
export const AI_STORE_NOT_ENABLED = 'ai_store_not_enabled';
/** The answer when a PUT's version isn't exactly one past the stored one (a stale or replayed write), or its id
 *  belongs to a record that was deleted for good (a deleted conversation, a pruned tombstone): ids are never reused. */
export const AI_VERSION_CONFLICT = 'ai_version_conflict';
/** The answer when a turn's seq isn't the next one. */
export const AI_TURN_OUT_OF_ORDER = 'ai_turn_out_of_order';

/** The answer when the account's AI store is over its storage cap (HTTP 413). */
export const AI_STORE_FULL = 'ai_store_full';

/** The user summary is one row per account, always under this id (sealed with it in the associated data). */
export const AI_USER_SUMMARY_ID = '00000000-0000-0000-0000-000000000000';

/** How long a deleted memory or letter is kept as a tombstone (listed to every device) before it is removed for good. */
export const AI_TOMBSTONE_DAYS = 30;

/**
 * GET lists: rows oldest first by updatedAt (turns: by seq); `more` = ask again with since = the last row's updatedAt
 * (turns: afterSeq = its seq). Re-ask with about a minute of overlap: rows are keyed by id and version, so receiving one
 * twice is harmless.
 *
 * Memories and letters also say `prunedThrough`: tombstones last changed at or before this time (always more than
 * AI_TOMBSTONE_DAYS ago) have been removed. A device that keeps what it listed and asks only for what changed since
 * its last look must, when that look was at or before `prunedThrough`, list again from the start (no since) and drop
 * whatever isn't listed: a deletion it hadn't seen may be gone. Null when none has been removed.
 */
export interface AiRowsResponse<Row> { rows: Row[]; more: boolean; prunedThrough?: string | null }
/**
 * PUT, a tombstoning DELETE and POST turn (201) answer the stored row. A retried write whose first answer was lost
 * (the same id and version — for a turn the same id, conversation and seq — with the identical ciphertext and IV) is
 * answered with the stored row too (200), not refused.
 */
export interface AiRowResponse<Row> { row: Row }
/** DELETE /api/ai/conversations/:id */
export interface AiDeletedResponse { deleted: true }
