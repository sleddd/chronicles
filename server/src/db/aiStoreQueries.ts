/**
 * The assistant's AI store (Extended only): five tables in the account's
 * tenant schema holding memories, conversations, their turns, letters and one
 * user summary. Only ids, order fields and timestamps are readable; every
 * record's value is sealed on the device (AES-GCM with the account's master
 * key, bound to account, table, id and version — `aiRecordAad` in
 * shared/src/ai/wire.ts). The server stores and returns the ciphertext as sent
 * and never looks inside.
 *
 * The tables exist only for accounts that turned Extended on: made by
 * POST /api/ai/enable (`ensureAiStoreTables`), never at sign-up and never by
 * `migrate:tenants`; dropped by DELETE /api/ai/enable with keep=false
 * (`dropAiStoreTables`) and, with everything else, when the account's schema
 * is dropped. Routes: routes/ai.ts. Plan: docs/SAM_HARNESS_PLAN.md.
 *
 * Writes:
 *  - memories, letters, conversations and the user summary carry a version:
 *    a PUT must name exactly the stored version + 1 (1 to create), so a stale
 *    or replayed write is refused (`putAiRecord`);
 *  - a deleted memory or letter keeps its row as a tombstone (no ciphertext,
 *    `deleted_at` set, version + 1) so every device learns of the deletion;
 *  - turns are append-only: each one's seq is exactly one past the
 *    conversation's last, and none is ever changed (`appendAiTurn`);
 *  - every write runs under the account's lock (`lockedStatement`), with the
 *    store's storage cap checked in the same statement (db/storageUsage.ts).
 *
 * Timestamps are written at millisecond precision from `clock_timestamp()`
 * taken after the lock is held, so they round-trip through JSON exactly and
 * rise with each write to the account (what `?since=` lists rely on).
 */
import type { AiTable } from '@chronicles/shared';
import { tenantDb } from './shards.js';
import { escapeSchema } from './escapeSchema.js';
import { lockedStatement, withTenantLock } from './tenantQueries.js';
import { ROW_OVERHEAD_BYTES } from '../utils/storageLimits.js';
import { addUsage, fitsWithoutCounting, forgetUsage, setUsage } from './storageUsage.js';

/** Every AI store table. A new one goes here and in `aiStoreStatements`. */
export const AI_STORE_TABLES = ['ai_memories', 'ai_conversations', 'ai_turns', 'ai_letters', 'ai_user_summary'] as const;

/** Wire table name → SQL table. Table names only ever come from this map. */
const TABLE: Record<AiTable, typeof AI_STORE_TABLES[number]> = {
  memories: 'ai_memories',
  conversations: 'ai_conversations',
  turns: 'ai_turns',
  letters: 'ai_letters',
  userSummary: 'ai_user_summary',
};

/**
 * The user summary's id. There is one per account, and its sealed value is
 * bound to its id like every record, so the device must know the id before
 * the first save: it is this fixed value (the nil UUID) for every account —
 * the account's own id in the associated data keeps one account's summary
 * from opening as another's.
 */
import { AI_USER_SUMMARY_ID } from '@chronicles/shared';
export { AI_USER_SUMMARY_ID };

/** Now, to the millisecond, read when the statement runs (after the lock). */
const NOW_MS = `date_trunc('milliseconds', clock_timestamp())`;

// =============================================================================
// Tables
// =============================================================================

/** DDL for the AI store (ids are the client's UUIDs, kept as sent). */
export function aiStoreStatements(s: string): string[] {
  const tombstoned = (table: string) => [
    `CREATE TABLE IF NOT EXISTS ${s}.${table} (
      id TEXT PRIMARY KEY CHECK (char_length(id) = 36),
      ciphertext BYTEA,
      iv BYTEA,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ,
      CHECK ((ciphertext IS NULL) = (iv IS NULL)),
      CHECK ((ciphertext IS NULL) = (deleted_at IS NOT NULL))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_${table}_updated ON ${s}.${table} (updated_at, id)`,
  ];
  return [
    ...tombstoned('ai_memories'),
    ...tombstoned('ai_letters'),
    `CREATE TABLE IF NOT EXISTS ${s}.ai_conversations (
      id TEXT PRIMARY KEY CHECK (char_length(id) = 36),
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      started_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ,
      last_turn_at TIMESTAMPTZ,
      summarized_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (summarized_through_seq >= 0),
      summary_updated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_ai_conversations_updated ON ${s}.ai_conversations (updated_at, id)`,
    // Append-only; deleting a conversation deletes its turns
    `CREATE TABLE IF NOT EXISTS ${s}.ai_turns (
      id TEXT PRIMARY KEY CHECK (char_length(id) = 36),
      conversation_id TEXT NOT NULL REFERENCES ${s}.ai_conversations(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK (seq >= 1),
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (conversation_id, seq)
    )`,
    // One row per account, always under AI_USER_SUMMARY_ID
    `CREATE TABLE IF NOT EXISTS ${s}.ai_user_summary (
      id TEXT PRIMARY KEY DEFAULT '${AI_USER_SUMMARY_ID}' CHECK (id = '${AI_USER_SUMMARY_ID}'),
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      compiled_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
  ];
}

/** Schemas known (in this process) to have every AI store table. */
const aiStoreReady = new Set<string>();

/** How many of the AI store tables an account has (one catalog read). */
async function aiStoreTableCount(schemaName: string): Promise<number> {
  const db = await tenantDb(schemaName);
  const [{ n }] = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT COUNT(*) AS n FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1 AND t.relkind = 'r' AND t.relname = ANY($2::text[])`,
    escapeSchema(schemaName), [...AI_STORE_TABLES]
  );
  return Number(n);
}

/**
 * Whether the account has its AI store, without making it. "Yes" is
 * remembered in this process; "no" is asked again each time (another instance
 * may have just made the tables). A "yes" another instance has since dropped
 * is caught where a query finds a table missing (`isMissingAiTable`), which
 * forgets it.
 */
export async function aiStoreTablesExist(schemaName: string): Promise<boolean> {
  const s = escapeSchema(schemaName);
  if (aiStoreReady.has(s)) return true;
  if (await aiStoreTableCount(schemaName) < AI_STORE_TABLES.length) return false;
  aiStoreReady.add(s);
  return true;
}

/** Forget what this process knows of an account's AI store (dropped, or found missing). */
export function forgetAiStore(schemaName: string): void {
  aiStoreReady.delete(escapeSchema(schemaName));
}

/** Forget everything (tests). */
export function forgetAllAiStores(): void {
  aiStoreReady.clear();
}

/**
 * Make the account's AI store (Extended turned on). Idempotent: tables already
 * there are left as they are. Under the account's lock, in one transaction, so
 * two requests at once can't race the DDL and a failure leaves none half made.
 */
export async function ensureAiStoreTables(schemaName: string): Promise<void> {
  const s = escapeSchema(schemaName);
  if (await aiStoreTablesExist(schemaName)) return;
  await withTenantLock(schemaName, async (tx) => {
    for (const sql of aiStoreStatements(s)) await tx.$executeRawUnsafe(sql);
  });
  aiStoreReady.add(s);
}

/** Drop every AI store table (Extended turned off, "delete my data"). Idempotent. */
export async function dropAiStoreTables(schemaName: string): Promise<void> {
  const s = escapeSchema(schemaName);
  aiStoreReady.delete(s);
  // Under the account's lock: a write already queued finishes first, one
  // queued after finds the tables gone
  await withTenantLock(schemaName, async (tx) => {
    await tx.$executeRawUnsafe(`DROP TABLE IF EXISTS ${AI_STORE_TABLES.map(t => `${s}.${t}`).join(', ')}`);
  });
  aiStoreReady.delete(s);
  forgetUsage(schemaName, 'ai');
}

/** True for the error a query gets when an AI store table isn't there (undefined_table). */
export function isMissingAiTable(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string } | null;
  if (!e) return false;
  if (e.code === '42P01' || e.meta?.code === '42P01') return true;
  return typeof e.message === 'string' && /\b42P01\b/.test(e.message);
}

// =============================================================================
// Rows
// =============================================================================

/** A stored record as read back: the readable fields, the sealed value as bytes. */
export interface StoredAiRow {
  id: string;
  ciphertext: Buffer | null;
  iv: Buffer | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  [readable: string]: unknown;
}

export interface StoredAiTurn {
  id: string;
  conversationId: string;
  seq: number;
  ciphertext: Buffer;
  iv: Buffer;
  createdAt: Date;
}

export type AiVersionedTable = Exclude<AiTable, 'turns'>;
export type AiListedTable = Exclude<AiTable, 'turns' | 'userSummary'>;

const BASE_COLUMNS = `id, ciphertext, iv, version, created_at AS "createdAt", updated_at AS "updatedAt"`;
const COLUMNS: Record<AiVersionedTable, string> = {
  memories: `${BASE_COLUMNS}, deleted_at AS "deletedAt"`,
  letters: `${BASE_COLUMNS}, deleted_at AS "deletedAt"`,
  conversations: `${BASE_COLUMNS}, started_at AS "startedAt", ended_at AS "endedAt", last_turn_at AS "lastTurnAt",
    summarized_through_seq AS "summarizedThroughSeq", summary_updated_at AS "summaryUpdatedAt"`,
  userSummary: `${BASE_COLUMNS}, compiled_at AS "compiledAt"`,
};
const TURN_COLUMNS = `id, conversation_id AS "conversationId", seq, ciphertext, iv, created_at AS "createdAt"`;

const isTombstoned = (table: AiTable): table is 'memories' | 'letters' => table === 'memories' || table === 'letters';

/**
 * Bytes the AI store holds: every row's ciphertext plus ROW_OVERHEAD_BYTES (so
 * the cap also bounds how many rows there can be), leaving out one row — the
 * one a write is about to replace.
 */
function usedSql(s: string, exclude?: { table: string; idParam: string }): string {
  const parts = AI_STORE_TABLES.map(t =>
    `SELECT COALESCE(SUM(COALESCE(octet_length(ciphertext), 0) + ${ROW_OVERHEAD_BYTES}), 0) AS n FROM ${s}.${t}`
    + (exclude?.table === t ? ` WHERE id <> ${exclude.idParam}` : ''));
  return `SELECT COALESCE(SUM(n), 0) AS n FROM (${parts.join(' UNION ALL ')}) used_parts`;
}

/** What the AI store holds now, in the cap's terms (tests and reports). */
export async function aiStoreBytes(schemaName: string): Promise<number> {
  const db = await tenantDb(schemaName);
  const [{ n }] = await db.$queryRawUnsafe<{ n: bigint | number | null }[]>(usedSql(escapeSchema(schemaName)));
  return Number(n ?? 0);
}

/** A readable column a PUT sets beside the sealed value. Columns come from the routes, never the request. */
export interface ReadableColumn { column: string; value: unknown; cast: 'timestamptz' | 'int' }

export interface PutAiRecordInput {
  id: string;
  ciphertext: Buffer;
  iv: Buffer;
  version: number;
  readable?: ReadableColumn[];
}

export type PutAiRecordResult = { row: StoredAiRow } | 'conflict' | 'full';

/**
 * Create or replace a versioned record: `version` must be exactly the stored
 * version + 1, or 1 when there is none. A tombstoned memory or letter written
 * again with the next version comes back (its deletion was replaced). Lock,
 * version rule, storage cap and write in one statement.
 */
export async function putAiRecord(
  schemaName: string, table: AiVersionedTable, input: PutAiRecordInput, capBytes: number,
): Promise<PutAiRecordResult> {
  const s = escapeSchema(schemaName);
  const t = `${s}.${TABLE[table]}`;
  const readable = input.readable ?? [];
  const readableColumns = readable.map(r => `, ${r.column}`).join('');
  const readableValues = readable.map((r, i) => `, $${5 + i}::${r.cast}`).join('');
  const sizeParam = `$${5 + readable.length}`;
  const capParam = `$${6 + readable.length}`;
  const updates = ['ciphertext', 'iv', 'version', ...readable.map(r => r.column), 'updated_at'].map(c => `${c} = EXCLUDED.${c}`);
  if (isTombstoned(table)) updates.push('deleted_at = NULL');
  const size = input.ciphertext.length + ROW_OVERHEAD_BYTES;
  const values: unknown[] = [input.id, input.ciphertext, input.iv, input.version, ...readable.map(r => r.value)];

  const sql = (counted: boolean) => `${counted ? `WITH used AS (${usedSql(s, { table: TABLE[table], idParam: '$1' })}) ` : ''}
    INSERT INTO ${t} AS cur (id, ciphertext, iv, version${readableColumns}, created_at, updated_at)
    SELECT $1, $2, $3, $4::int${readableValues}, ts.now, ts.now
    FROM (SELECT ${NOW_MS} AS now) ts
    WHERE ($4::int = 1 OR EXISTS (SELECT 1 FROM ${t} WHERE id = $1))
      ${counted ? `AND (SELECT n FROM used) + ${sizeParam}::bigint <= ${capParam}::bigint` : ''}
    ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
    WHERE cur.version + 1 = EXCLUDED.version
    RETURNING ${COLUMNS[table]}${counted ? ', (SELECT n FROM used) AS "usedBytes"' : ''}`;

  // Far below the cap by the last count: no need to add the whole store up again
  if (fitsWithoutCounting(schemaName, 'ai', { bytes: size }, { maxBytes: capBytes })) {
    const rows = await lockedStatement<StoredAiRow>(schemaName, sql(false), values);
    if (!rows[0]) return 'conflict';
    addUsage(schemaName, 'ai', { bytes: size });
    return { row: rows[0] };
  }
  const rows = await lockedStatement<StoredAiRow & { usedBytes?: bigint | number | null }>(schemaName, sql(true), [...values, size, capBytes]);
  if (rows[0]) {
    const { usedBytes, ...row } = rows[0];
    if (usedBytes != null) setUsage(schemaName, 'ai', { bytes: Number(usedBytes) + size, rows: 0 });
    return { row: row as StoredAiRow };
  }
  // Nothing written: the version rule or the cap. Say which (the rare path pays for the second look)
  const db = await tenantDb(schemaName);
  const [stored] = await db.$queryRawUnsafe<{ version: number }[]>(`SELECT version FROM ${t} WHERE id = $1`, input.id);
  const versionFits = stored ? stored.version + 1 === input.version : input.version === 1;
  if (!versionFits) return 'conflict';
  forgetUsage(schemaName, 'ai');
  return 'full';
}

/**
 * Delete a memory or letter, keeping a tombstone: no ciphertext, `deleted_at`
 * set, the version one higher. Deleting a tombstone again changes nothing and
 * answers it as it is. Null when there is no such record.
 */
export async function tombstoneAiRecord(schemaName: string, table: 'memories' | 'letters', id: string): Promise<StoredAiRow | null> {
  const s = escapeSchema(schemaName);
  const t = `${s}.${TABLE[table]}`;
  const rows = await lockedStatement<StoredAiRow>(schemaName,
    `UPDATE ${t} AS cur SET ciphertext = NULL, iv = NULL, deleted_at = ts.now, updated_at = ts.now, version = cur.version + 1
     FROM (SELECT ${NOW_MS} AS now) ts
     WHERE cur.id = $1 AND cur.deleted_at IS NULL
     RETURNING ${COLUMNS[table]}`,
    [id]);
  if (rows[0]) return rows[0];
  const db = await tenantDb(schemaName);
  const [existing] = await db.$queryRawUnsafe<StoredAiRow[]>(`SELECT ${COLUMNS[table]} FROM ${t} WHERE id = $1`, id);
  return existing ?? null;
}

/** Delete a conversation and every one of its turns. False when there was none. */
export async function deleteAiConversation(schemaName: string, id: string): Promise<boolean> {
  const s = escapeSchema(schemaName);
  const rows = await lockedStatement<{ id: string }>(schemaName,
    `DELETE FROM ${s}.ai_conversations WHERE id = $1 RETURNING id`, [id]);
  return rows.length > 0;
}

/**
 * A page of a table's records written since `since` (all of them without),
 * tombstones included, oldest first, holding at most `maxBytes` of ciphertext
 * and about `maxRows` rows. Sizes are read first, so a big store is never
 * loaded whole for one answer. A page is only ever cut between two different
 * `updated_at` values, so asking again with `since` = the last row's
 * `updatedAt` gets the rest without skipping any.
 */
export async function listAiRecords(
  schemaName: string, table: AiListedTable, since: string | null, limits: { maxBytes: number; maxRows: number },
): Promise<{ rows: StoredAiRow[]; more: boolean }> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const t = `${s}.${TABLE[table]}`;
  const after = `($1::timestamptz IS NULL OR updated_at > $1::timestamptz)`;
  const sizes = await db.$queryRawUnsafe<{ updatedAt: Date; n: number | bigint | null }[]>(
    `SELECT updated_at AS "updatedAt", COALESCE(octet_length(ciphertext), 0) AS n
     FROM ${t} WHERE ${after} ORDER BY updated_at, id LIMIT $2`,
    since, limits.maxRows + 1
  );
  let taken = 0;
  let bytes = 0;
  let through: Date | null = null;
  while (taken < sizes.length) {
    const at = sizes[taken].updatedAt.getTime();
    let end = taken;
    let groupBytes = 0;
    while (end < sizes.length && sizes[end].updatedAt.getTime() === at) { groupBytes += Number(sizes[end].n ?? 0); end++; }
    // Always at least one group; after that, stop before the caps
    if (through && (bytes + groupBytes > limits.maxBytes || end > limits.maxRows)) break;
    bytes += groupBytes;
    through = sizes[taken].updatedAt;
    taken = end;
  }
  if (!through) return { rows: [], more: false };
  const rows = await db.$queryRawUnsafe<StoredAiRow[]>(
    `SELECT ${COLUMNS[table]} FROM ${t} WHERE ${after} AND updated_at <= $2::timestamptz ORDER BY updated_at, id`,
    since, through
  );
  return { rows, more: taken < sizes.length || sizes.length > limits.maxRows };
}

/** The account's user summary, or null before the first one is saved. */
export async function getAiUserSummary(schemaName: string): Promise<StoredAiRow | null> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const [row] = await db.$queryRawUnsafe<StoredAiRow[]>(`SELECT ${COLUMNS.userSummary} FROM ${s}.ai_user_summary LIMIT 1`);
  return row ?? null;
}

// =============================================================================
// Turns
// =============================================================================

/**
 * A conversation's turns after `afterSeq`, in order: at most `limit`, and at
 * most `maxBytes` of ciphertext (always at least one turn). Null when there is
 * no such conversation.
 */
export async function listAiTurns(
  schemaName: string, conversationId: string, afterSeq: number, limits: { limit: number; maxBytes: number },
): Promise<{ rows: StoredAiTurn[]; more: boolean } | null> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const [{ found }] = await db.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM ${s}.ai_conversations WHERE id = $1) AS found`, conversationId);
  if (!found) return null;
  const sizes = await db.$queryRawUnsafe<{ seq: number; n: number | bigint }[]>(
    `SELECT seq, octet_length(ciphertext) AS n FROM ${s}.ai_turns
     WHERE conversation_id = $1 AND seq > $2::int ORDER BY seq LIMIT $3`,
    conversationId, afterSeq, limits.limit + 1
  );
  let taken = 0;
  let bytes = 0;
  for (const row of sizes) {
    const n = Number(row.n);
    if (taken >= limits.limit || (taken > 0 && bytes + n > limits.maxBytes)) break;
    bytes += n;
    taken++;
  }
  if (taken === 0) return { rows: [], more: false };
  const rows = await db.$queryRawUnsafe<StoredAiTurn[]>(
    `SELECT ${TURN_COLUMNS} FROM ${s}.ai_turns
     WHERE conversation_id = $1 AND seq > $2::int AND seq <= $3::int ORDER BY seq`,
    conversationId, afterSeq, sizes[taken - 1].seq
  );
  return { rows, more: taken < sizes.length };
}

export interface AppendAiTurnInput {
  conversationId: string;
  id: string;
  seq: number;
  ciphertext: Buffer;
  iv: Buffer;
}

export type AppendAiTurnResult = { row: StoredAiTurn } | 'no-conversation' | 'out-of-order' | 'id-taken' | 'full';

/**
 * Append a turn: `seq` must be exactly one past the conversation's last turn
 * (1 for the first). Sets the conversation's last_turn_at (and updated_at, so
 * a device listing conversations `since` its last look sees the activity).
 * Lock, order, cap, insert and the conversation's update in one statement.
 */
export async function appendAiTurn(schemaName: string, input: AppendAiTurnInput, capBytes: number): Promise<AppendAiTurnResult> {
  const s = escapeSchema(schemaName);
  const size = input.ciphertext.length + ROW_OVERHEAD_BYTES;
  const values: unknown[] = [input.conversationId, input.id, input.seq, input.ciphertext, input.iv];
  const sql = (counted: boolean) => `WITH ${counted ? `used AS (${usedSql(s)}), ` : ''}
    last AS (SELECT COALESCE(MAX(seq), 0) AS n FROM ${s}.ai_turns WHERE conversation_id = $1),
    ins AS (
      INSERT INTO ${s}.ai_turns (id, conversation_id, seq, ciphertext, iv, created_at)
      SELECT $2, $1, $3::int, $4, $5, ts.now FROM (SELECT ${NOW_MS} AS now) ts
      WHERE EXISTS (SELECT 1 FROM ${s}.ai_conversations WHERE id = $1)
        AND (SELECT n FROM last) + 1 = $3::int
        ${counted ? 'AND (SELECT n FROM used) + $6::bigint <= $7::bigint' : ''}
      ON CONFLICT DO NOTHING
      RETURNING id, conversation_id, seq, ciphertext, iv, created_at
    ),
    touched AS (
      UPDATE ${s}.ai_conversations AS c SET last_turn_at = ins.created_at, updated_at = ins.created_at
      FROM ins WHERE c.id = ins.conversation_id
    )
    SELECT ${TURN_COLUMNS}${counted ? ', (SELECT n FROM used) AS "usedBytes"' : ''} FROM ins`;

  const counted = !fitsWithoutCounting(schemaName, 'ai', { bytes: size }, { maxBytes: capBytes });
  const rows = await lockedStatement<StoredAiTurn & { usedBytes?: bigint | number | null }>(schemaName,
    sql(counted), counted ? [...values, size, capBytes] : values);
  if (rows[0]) {
    const { usedBytes, ...row } = rows[0];
    if (counted && usedBytes != null) setUsage(schemaName, 'ai', { bytes: Number(usedBytes) + size, rows: 0 });
    if (!counted) addUsage(schemaName, 'ai', { bytes: size });
    return { row: row as StoredAiTurn };
  }
  // Nothing written: say why
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ conversation: boolean; last: number; taken: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM ${s}.ai_conversations WHERE id = $1) AS conversation,
            (SELECT COALESCE(MAX(seq), 0) FROM ${s}.ai_turns WHERE conversation_id = $1)::int AS last,
            EXISTS (SELECT 1 FROM ${s}.ai_turns WHERE id = $2) AS taken`,
    input.conversationId, input.id);
  if (!state?.conversation) return 'no-conversation';
  if (state.last + 1 !== input.seq) return 'out-of-order';
  if (state.taken) return 'id-taken';
  if (counted) { forgetUsage(schemaName, 'ai'); return 'full'; }
  // Written by another request between the two looks: it's no longer next
  return 'out-of-order';
}
