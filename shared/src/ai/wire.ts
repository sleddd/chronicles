/**
 * The AI store as the server sees it: ids, order and timestamps in the clear, everything else
 * sealed on the device (AES-GCM with the account's master key). Each record is sealed with
 * associated data binding it to its account, table, id and version (`aiRecordAad`), so the
 * server can't swap rows between records or accounts, or pass off an older version as current.
 * Routes: server/src/routes/ai.ts. Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';
import { IV_FIELD } from '../validation/schemas.js';

export const AI_TABLES = ['memories', 'conversations', 'turns', 'letters', 'userSummary'] as const;
export type AiTable = typeof AI_TABLES[number];

/** The associated data a record is sealed with (and must be opened with). */
export function aiRecordAad(accountUserId: string, table: AiTable, id: string, version: number): string {
  return `chronicles-ai:v1:${accountUserId}:${table}:${id}:${version}`;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const sealed = (max: number) => z.string().min(24).max(max).regex(BASE64, 'Invalid ciphertext');
const ISO_DATE = z.string().datetime({ offset: true });
const UUID = z.string().uuid();

/** Largest sealed payload per table (base64 characters). */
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
/** DELETE /api/ai/enable: turn the AI store off. keep=true leaves the data for later; false deletes every AI table. */
export const disableAiStoreSchema = z.object({ keep: z.boolean() });

export type PutAiMemory = z.infer<typeof putAiMemorySchema>;
export type PutAiLetter = z.infer<typeof putAiLetterSchema>;
export type PutAiUserSummary = z.infer<typeof putAiUserSummarySchema>;
export type PutAiConversation = z.infer<typeof putAiConversationSchema>;
export type PostAiTurn = z.infer<typeof postAiTurnSchema>;

// ---- Responses ----

/** GET /api/ai/enable — whether the account has its AI tables (the server's only view of "Extended"). */
export interface AiStoreStatus { enabled: boolean }
/** The answer for an account without AI tables, on every AI route but /enable. */
export const AI_STORE_NOT_ENABLED = 'ai_store_not_enabled';
/** The answer when a PUT's version isn't exactly one past the stored one (a stale or replayed write). */
export const AI_VERSION_CONFLICT = 'ai_version_conflict';
/** The answer when a turn's seq isn't the next one. */
export const AI_TURN_OUT_OF_ORDER = 'ai_turn_out_of_order';

/** The answer when the account's AI store is over its storage cap (HTTP 413). */
export const AI_STORE_FULL = 'ai_store_full';

/** The user summary is one row per account, always under this id (sealed with it in the associated data). */
export const AI_USER_SUMMARY_ID = '00000000-0000-0000-0000-000000000000';

/** GET lists: rows oldest first by updatedAt (turns: by seq); `more` = ask again with since = the last row's updatedAt (turns: afterSeq = its seq). Re-ask with about a minute of overlap: rows are keyed by id and version, so receiving one twice is harmless. */
export interface AiRowsResponse<Row> { rows: Row[]; more: boolean }
/** PUT, a tombstoning DELETE and POST turn (201) answer the stored row. */
export interface AiRowResponse<Row> { row: Row }
/** DELETE /api/ai/conversations/:id */
export interface AiDeletedResponse { deleted: true }
