/**
 * The assistant's AI store (Extended only): tables in the account's tenant
 * schema holding memories, conversations, their turns, letters and one user
 * summary, beside the store's on/off switch and the ids deleted for good. Only
 * ids, order fields and timestamps are readable; every record's value is
 * sealed on the device (AES-GCM with the account's master key, bound to
 * account, table, id and version — `aiRecordAad`, and for a turn to its
 * conversation and seq — `aiTurnAad`, both in shared/src/ai/wire.ts). The
 * server stores and returns the ciphertext as sent and never looks inside.
 * (The key is the AI data key, shared/src/ai/aiStoreKey.ts; records from
 * before it are under the master key until the device moves them.)
 *
 * The tables exist only for accounts that turned Extended on: made by
 * POST /api/ai/enable (`ensureAiStoreTables`), never at sign-up and never by
 * `migrate:tenants`; dropped by DELETE /api/ai/enable with keep=false
 * (`dropAiStoreTables`) and, with everything else, when the account's schema
 * is dropped. DELETE /api/ai/enable with keep=true switches the store off and
 * keeps the tables (`switchOffAiStore`): every route then answers "not
 * enabled" until POST /api/ai/enable switches it on again. Whether it is on is
 * read from the database on every request (`aiStoreEnabled`), never
 * remembered in this process, so every server instance sees a switch at once.
 * A store made before the switch existed (the five record tables alone) is
 * on: its switch and retired ids are added the first time it is touched
 * (`completeOlderAiStore`).
 * Routes: routes/ai.ts. Plan: docs/SAM_HARNESS_PLAN.md.
 *
 * Writes:
 *  - memories, letters, conversations and the user summary carry a version:
 *    a PUT must name exactly the stored version + 1 (1 to create), so a stale
 *    or replayed write is refused (`putAiRecord`);
 *  - a deleted memory or letter keeps its row as a tombstone (no ciphertext,
 *    `deleted_at` set, version + 1) so every device learns of the deletion;
 *    after AI_TOMBSTONE_DAYS it is removed (`pruneAiTombstones`);
 *  - a deleted conversation, and a removed tombstone, leaves its id in
 *    ai_retired_ids: ids are never reused, so replaying the first version of
 *    a record deleted for good can't bring it back;
 *  - turns are append-only: each one's seq is exactly one past the
 *    conversation's last (`appendAiTurn`). The one change a turn ever has is
 *    its sealed value replaced in place — same id, conversation and seq —
 *    when the store moves from the master key to the AI data key
 *    (`resealAiTurn`; the person's own session only, never the AI app's);
 *  - a write sent again because its answer was lost (the same id and version,
 *    or for a turn the same id, conversation and seq, with the identical
 *    ciphertext and IV) is answered with the stored row, not refused;
 *  - every write runs under the account's lock (`lockedStatement`), with the
 *    store's switch and its storage cap checked in the same statement
 *    (db/storageUsage.ts).
 *
 * Timestamps are written at millisecond precision from `clock_timestamp()`
 * taken after the lock is held, so they round-trip through JSON exactly and
 * rise with each write to the account (what `?since=` lists rely on).
 */
import { AI_TOMBSTONE_DAYS, AI_USER_SUMMARY_ID, type AiTable } from '@chronicles/shared';
import { tenantDb } from './shards.js';
import { escapeSchema } from './escapeSchema.js';
import { lockedStatement, withTenantLock, type TenantClient } from './tenantQueries.js';
import { ROW_OVERHEAD_BYTES } from '../utils/storageLimits.js';
import { addUsage, fitsWithoutCounting, forgetUsage, setUsage } from './storageUsage.js';

/**
 * The user summary's id. There is one per account, and its sealed value is
 * bound to its id like every record, so the device must know the id before
 * the first save: it is this fixed value (the nil UUID) for every account —
 * the account's own id in the associated data keeps one account's summary
 * from opening as another's.
 */
export { AI_USER_SUMMARY_ID };

/** The tables holding the assistant's records: each row's ciphertext counts toward the store's cap. */
const AI_RECORD_TABLES = ['ai_memories', 'ai_conversations', 'ai_turns', 'ai_letters', 'ai_user_summary'] as const;
type AiRecordSqlTable = typeof AI_RECORD_TABLES[number];

/** Every AI store table: the records', the on/off switch and the retired ids. A new one goes here and in `aiStoreStatements`. */
export const AI_STORE_TABLES = [...AI_RECORD_TABLES, 'ai_store_state', 'ai_retired_ids'] as const;

/** Wire table name → SQL table. Table names only ever come from this map. */
const SQL_TABLE: Record<AiTable, AiRecordSqlTable> = {
  memories: 'ai_memories',
  conversations: 'ai_conversations',
  turns: 'ai_turns',
  letters: 'ai_letters',
  userSummary: 'ai_user_summary',
};

/** What a retired id costs in the store's cap: its row is tiny, but deleting without end mustn't grow it for free. */
const RETIRED_ID_BYTES = 64;

/** Now, to the millisecond, read when the statement runs (after the lock). */
const NOW_MS = `date_trunc('milliseconds', clock_timestamp())`;

/** True while the store is switched on, inside a statement (the switch row is read under the same lock as the write). */
const switchedOnSql = (schema: string) => `EXISTS (SELECT 1 FROM ${schema}.ai_store_state WHERE id = 1 AND enabled)`;

// =============================================================================
// Tables
// =============================================================================

/** DDL for the AI store (ids are the client's UUIDs, kept as sent). */
export function aiStoreStatements(schema: string): string[] {
  const tombstonedTable = (table: 'ai_memories' | 'ai_letters') => [
    `CREATE TABLE IF NOT EXISTS ${schema}.${table} (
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
    `CREATE INDEX IF NOT EXISTS idx_${schema}_${table}_updated ON ${schema}.${table} (updated_at, id)`,
    // Finds the tombstones old enough to remove without reading the live rows
    `CREATE INDEX IF NOT EXISTS idx_${schema}_${table}_deleted ON ${schema}.${table} (deleted_at) WHERE deleted_at IS NOT NULL`,
  ];
  return [
    ...tombstonedTable('ai_memories'),
    ...tombstonedTable('ai_letters'),
    `CREATE TABLE IF NOT EXISTS ${schema}.ai_conversations (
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
    `CREATE INDEX IF NOT EXISTS idx_${schema}_ai_conversations_updated ON ${schema}.ai_conversations (updated_at, id)`,
    // Append-only; deleting a conversation deletes its turns
    `CREATE TABLE IF NOT EXISTS ${schema}.ai_turns (
      id TEXT PRIMARY KEY CHECK (char_length(id) = 36),
      conversation_id TEXT NOT NULL REFERENCES ${schema}.ai_conversations(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK (seq >= 1),
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (conversation_id, seq)
    )`,
    // One row per account, always under AI_USER_SUMMARY_ID
    `CREATE TABLE IF NOT EXISTS ${schema}.ai_user_summary (
      id TEXT PRIMARY KEY DEFAULT '${AI_USER_SUMMARY_ID}' CHECK (id = '${AI_USER_SUMMARY_ID}'),
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      compiled_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // The store's switch (one row): off keeps every record but answers "not
    // enabled" everywhere. Also when tombstones were last removed, per table
    `CREATE TABLE IF NOT EXISTS ${schema}.ai_store_state (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      enabled BOOLEAN NOT NULL,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      memories_pruned_through TIMESTAMPTZ,
      letters_pruned_through TIMESTAMPTZ
    )`,
    // Ids deleted for good (a deleted conversation, a removed tombstone): never taken again
    `CREATE TABLE IF NOT EXISTS ${schema}.ai_retired_ids (
      table_name TEXT NOT NULL CHECK (table_name IN ('memories', 'letters', 'conversations')),
      id TEXT NOT NULL CHECK (char_length(id) = 36),
      retired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (table_name, id)
    )`,
  ];
}

/** Which AI store tables the account's schema has (one catalog read). */
async function aiStoreTablesPresent(client: Pick<TenantClient, '$queryRawUnsafe'>, schema: string): Promise<Set<string>> {
  const rows = await client.$queryRawUnsafe<{ tableName: string }[]>(
    `SELECT tables.relname AS "tableName" FROM pg_class tables JOIN pg_namespace namespaces ON namespaces.oid = tables.relnamespace
     WHERE namespaces.nspname = $1 AND tables.relkind = 'r' AND tables.relname = ANY($2::text[])`,
    schema, [...AI_STORE_TABLES]
  );
  return new Set(rows.map(row => row.tableName));
}

/**
 * Bring a store made before the switch existed up to date, inside a
 * transaction holding the account's lock: when every record table is there
 * but the switch or the retired ids are not, make what is missing, with the
 * switch on (it was in use). Looked at again under the lock, so a store
 * dropped meanwhile stays dropped and two requests at once make it once; a
 * switch already there keeps its setting.
 */
async function completeOlderAiStore(transaction: TenantClient, schema: string): Promise<void> {
  const present = await aiStoreTablesPresent(transaction, schema);
  if (!AI_RECORD_TABLES.every(table => present.has(table))) return;
  if (present.has('ai_store_state') && present.has('ai_retired_ids')) return;
  for (const statement of aiStoreStatements(schema)) await transaction.$executeRawUnsafe(statement);
  await transaction.$executeRawUnsafe(
    `INSERT INTO ${schema}.ai_store_state (id, enabled, changed_at) VALUES (1, TRUE, ${NOW_MS}) ON CONFLICT (id) DO NOTHING`);
}

/**
 * Whether the account's AI store is there and switched on. Read from the
 * database every time: another instance may have just made, switched or
 * dropped it. A store made before the switch existed is completed first (it
 * was in use, so it is on).
 */
export async function aiStoreEnabled(schemaName: string): Promise<boolean> {
  return (await aiStoreStatus(schemaName)).enabled;
}

/**
 * Whether the account's AI store `exists` (its tables are there, switched on
 * or off — kept while Extended is off) and whether it is `enabled` (there and
 * switched on). Read as aiStoreEnabled.
 */
export async function aiStoreStatus(schemaName: string): Promise<{ enabled: boolean; exists: boolean }> {
  const db = await tenantDb(schemaName);
  const schema = escapeSchema(schemaName);
  const present = await aiStoreTablesPresent(db, schema);
  if (!AI_RECORD_TABLES.every(table => present.has(table))) return { enabled: false, exists: false };
  if (!present.has('ai_store_state') || !present.has('ai_retired_ids')) {
    await withTenantLock(schemaName, transaction => completeOlderAiStore(transaction, schema), { keepUsage: true });
  }
  try {
    const [state] = await db.$queryRawUnsafe<{ enabled: boolean }[]>(`SELECT enabled FROM ${schema}.ai_store_state WHERE id = 1`);
    return { enabled: state?.enabled === true, exists: true };
  } catch (error) {
    // Dropped between the looks
    if (isMissingAiTable(error)) return { enabled: false, exists: false };
    throw error;
  }
}

/**
 * Make the account's AI store and switch it on (Extended turned on). Every
 * table is made if missing, every time, under the account's lock and in one
 * transaction: two requests at once can't race the DDL, a failure leaves none
 * half made, and a store dropped by another instance is made again. Records
 * already there are kept as they are (switched off with keep=true, they come
 * back).
 */
export async function ensureAiStoreTables(schemaName: string): Promise<void> {
  const schema = escapeSchema(schemaName);
  await withTenantLock(schemaName, async (transaction) => {
    for (const statement of aiStoreStatements(schema)) await transaction.$executeRawUnsafe(statement);
    await transaction.$executeRawUnsafe(
      `INSERT INTO ${schema}.ai_store_state (id, enabled, changed_at) VALUES (1, TRUE, ${NOW_MS})
       ON CONFLICT (id) DO UPDATE SET enabled = TRUE, changed_at = EXCLUDED.changed_at`);
  }, { keepUsage: true });
}

/**
 * Switch the store off and keep everything (Extended turned off, "keep my
 * data"). Idempotent; nothing to do for an account without the store. Under
 * the account's lock: a write already queued finishes first, one queued after
 * finds the store off.
 */
export async function switchOffAiStore(schemaName: string): Promise<void> {
  const schema = escapeSchema(schemaName);
  await withTenantLock(schemaName, async (transaction) => {
    // A store made before the switch existed gets it first, so it can be turned off
    await completeOlderAiStore(transaction, schema);
    const [{ present }] = await transaction.$queryRawUnsafe<{ present: boolean }[]>(
      `SELECT to_regclass($1::text) IS NOT NULL AS present`, `${schema}.ai_store_state`);
    if (!present) return;
    await transaction.$executeRawUnsafe(`UPDATE ${schema}.ai_store_state SET enabled = FALSE, changed_at = ${NOW_MS} WHERE id = 1`);
  }, { keepUsage: true });
}

/** Drop every AI store table (Extended turned off, "delete my data"). Idempotent. */
export async function dropAiStoreTables(schemaName: string): Promise<void> {
  const schema = escapeSchema(schemaName);
  // Under the account's lock: a write already queued finishes first, one
  // queued after finds the tables gone
  await withTenantLock(schemaName, async (transaction) => {
    await transaction.$executeRawUnsafe(`DROP TABLE IF EXISTS ${AI_STORE_TABLES.map(table => `${schema}.${table}`).join(', ')}`);
  });
  forgetUsage(schemaName, 'ai');
}

/** True for the error a query gets when an AI store table isn't there (undefined_table). */
export function isMissingAiTable(error: unknown): boolean {
  const failure = error as { code?: string; meta?: { code?: string }; message?: string } | null;
  if (!failure) return false;
  if (failure.code === '42P01' || failure.meta?.code === '42P01') return true;
  return typeof failure.message === 'string' && /\b42P01\b/.test(failure.message);
}

// =============================================================================
// Rows
// =============================================================================

/** What every stored record has: the readable fields, the sealed value as bytes. */
interface StoredAiRowBase {
  id: string;
  ciphertext: Buffer | null;
  iv: Buffer | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A memory or letter: a tombstone has no ciphertext and `deletedAt` set. */
export interface StoredAiTombstonedRow extends StoredAiRowBase {
  deletedAt: Date | null;
}

export interface StoredAiConversationRow extends StoredAiRowBase {
  startedAt: Date;
  endedAt: Date | null;
  lastTurnAt: Date | null;
  summarizedThroughSeq: number;
  summaryUpdatedAt: Date | null;
}

export interface StoredAiUserSummaryRow extends StoredAiRowBase {
  compiledAt: Date;
}

export type AiVersionedTable = Exclude<AiTable, 'turns'>;
export type AiListedTable = Exclude<AiTable, 'turns' | 'userSummary'>;
export type AiTombstonedTable = 'memories' | 'letters';

/** The stored row each versioned table answers. */
export interface StoredAiRowOf {
  memories: StoredAiTombstonedRow;
  letters: StoredAiTombstonedRow;
  conversations: StoredAiConversationRow;
  userSummary: StoredAiUserSummaryRow;
}
export type StoredAiRow = StoredAiRowOf[AiVersionedTable];

export interface StoredAiTurn {
  id: string;
  conversationId: string;
  seq: number;
  ciphertext: Buffer;
  iv: Buffer;
  createdAt: Date;
}

const BASE_COLUMNS = `id, ciphertext, iv, version, created_at AS "createdAt", updated_at AS "updatedAt"`;
const COLUMNS: Record<AiVersionedTable, string> = {
  memories: `${BASE_COLUMNS}, deleted_at AS "deletedAt"`,
  letters: `${BASE_COLUMNS}, deleted_at AS "deletedAt"`,
  conversations: `${BASE_COLUMNS}, started_at AS "startedAt", ended_at AS "endedAt", last_turn_at AS "lastTurnAt",
    summarized_through_seq AS "summarizedThroughSeq", summary_updated_at AS "summaryUpdatedAt"`,
  userSummary: `${BASE_COLUMNS}, compiled_at AS "compiledAt"`,
};
const TURN_COLUMNS = `id, conversation_id AS "conversationId", seq, ciphertext, iv, created_at AS "createdAt"`;

/** The switch row's column holding when a table's tombstones were last removed. */
const PRUNED_THROUGH_COLUMN: Record<AiTombstonedTable, string> = {
  memories: 'memories_pruned_through',
  letters: 'letters_pruned_through',
};

const isTombstonedTable = (table: AiTable): table is AiTombstonedTable => table === 'memories' || table === 'letters';

/** Whether two stored byte values are the same bytes (the database answers Uint8Array or Buffer). */
function sameBytes(stored: Uint8Array | null, sent: Uint8Array): boolean {
  return stored != null && Buffer.from(stored).equals(Buffer.from(sent));
}

/**
 * Bytes the AI store holds: every record row's ciphertext plus
 * ROW_OVERHEAD_BYTES (so the cap also bounds how many rows there can be) and
 * RETIRED_ID_BYTES for each retired id, leaving out one row — the one a write
 * is about to replace.
 */
function usedBytesSql(schema: string, excluded?: { table: AiRecordSqlTable; idParam: string }): string {
  const recordParts = AI_RECORD_TABLES.map(table =>
    `SELECT COALESCE(SUM(COALESCE(octet_length(ciphertext), 0) + ${ROW_OVERHEAD_BYTES}), 0) AS bytes FROM ${schema}.${table}`
    + (excluded?.table === table ? ` WHERE id <> ${excluded.idParam}` : ''));
  const retiredPart = `SELECT COUNT(*) * ${RETIRED_ID_BYTES} AS bytes FROM ${schema}.ai_retired_ids`;
  return `SELECT COALESCE(SUM(bytes), 0) AS bytes FROM (${[...recordParts, retiredPart].join(' UNION ALL ')}) used_parts`;
}

/** What the AI store holds now, in the cap's terms (tests and reports). */
export async function aiStoreBytes(schemaName: string): Promise<number> {
  const db = await tenantDb(schemaName);
  const [{ bytes }] = await db.$queryRawUnsafe<{ bytes: bigint | number | null }[]>(usedBytesSql(escapeSchema(schemaName)));
  return Number(bytes ?? 0);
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

/**
 * `row`: written now, or (`repeated`) already stored exactly as sent — a
 * retry of a write whose answer was lost. `conflict`: the version isn't the
 * next one, or the id was retired. `full`: past the store's cap.
 * `not-enabled`: the store was switched off.
 */
export type PutAiRecordResult<Row = StoredAiRow> = { row: Row; repeated?: true } | 'conflict' | 'full' | 'not-enabled';

/**
 * Create or replace a versioned record: `version` must be exactly the stored
 * version + 1, or 1 when there is none and the id was never retired. A
 * tombstoned memory or letter written again with the next version comes back
 * (its deletion was replaced). Switch, lock, version rule, storage cap and
 * write in one statement.
 */
export async function putAiRecord<Table extends AiVersionedTable>(
  schemaName: string, table: Table, input: PutAiRecordInput, capBytes: number,
): Promise<PutAiRecordResult<StoredAiRowOf[Table]>> {
  const schema = escapeSchema(schemaName);
  const qualifiedTable = `${schema}.${SQL_TABLE[table]}`;
  const readable = input.readable ?? [];
  const readableColumns = readable.map(field => `, ${field.column}`).join('');
  const readableValues = readable.map((field, position) => `, $${5 + position}::${field.cast}`).join('');
  const sizeParam = `$${5 + readable.length}`;
  const capParam = `$${6 + readable.length}`;
  const updates = ['ciphertext', 'iv', 'version', ...readable.map(field => field.column), 'updated_at'].map(column => `${column} = EXCLUDED.${column}`);
  if (isTombstonedTable(table)) updates.push('deleted_at = NULL');
  const size = input.ciphertext.length + ROW_OVERHEAD_BYTES;
  const values: unknown[] = [input.id, input.ciphertext, input.iv, input.version, ...readable.map(field => field.value)];
  // `table` is one of the four wire names, never the request's
  const retiredSql = `EXISTS (SELECT 1 FROM ${schema}.ai_retired_ids WHERE table_name = '${table}' AND id = $1)`;

  const statement = (counted: boolean) => `${counted ? `WITH used AS (${usedBytesSql(schema, { table: SQL_TABLE[table], idParam: '$1' })}) ` : ''}
    INSERT INTO ${qualifiedTable} AS stored (id, ciphertext, iv, version${readableColumns}, created_at, updated_at)
    SELECT $1, $2, $3, $4::int${readableValues}, clock.now, clock.now
    FROM (SELECT ${NOW_MS} AS now) clock
    WHERE ${switchedOnSql(schema)}
      AND (($4::int = 1 AND NOT ${retiredSql}) OR EXISTS (SELECT 1 FROM ${qualifiedTable} WHERE id = $1))
      ${counted ? `AND (SELECT bytes FROM used) + ${sizeParam}::bigint <= ${capParam}::bigint` : ''}
    ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
    WHERE stored.version + 1 = EXCLUDED.version
    RETURNING ${COLUMNS[table]}${counted ? ', (SELECT bytes FROM used) AS "usedBytes"' : ''}`;

  type Row = StoredAiRowOf[Table];
  // Far below the cap by the last count: no need to add the whole store up again
  const counted = !fitsWithoutCounting(schemaName, 'ai', { bytes: size }, { maxBytes: capBytes });
  const rows = await lockedStatement<Row & { usedBytes?: bigint | number | null }>(
    schemaName, statement(counted), counted ? [...values, size, capBytes] : values);
  if (rows[0]) {
    const { usedBytes, ...row } = rows[0];
    if (counted && usedBytes != null) setUsage(schemaName, 'ai', { bytes: Number(usedBytes) + size, rows: 0 });
    if (!counted) addUsage(schemaName, 'ai', { bytes: size });
    return { row: row as unknown as Row };
  }

  // Nothing written: the switch, a retry, the version rule or the cap. Say which (the rare path pays for the second look)
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ switchedOn: boolean; retired: boolean }[]>(
    `SELECT ${switchedOnSql(schema)} AS "switchedOn", ${retiredSql} AS retired`, input.id);
  if (!state.switchedOn) return 'not-enabled';
  const [stored] = await db.$queryRawUnsafe<Row[]>(`SELECT ${COLUMNS[table]} FROM ${qualifiedTable} WHERE id = $1`, input.id);
  if (stored && stored.version === input.version && sameBytes(stored.ciphertext, input.ciphertext) && sameBytes(stored.iv, input.iv)) {
    return { row: stored, repeated: true };
  }
  const versionFits = stored ? stored.version + 1 === input.version : input.version === 1 && !state.retired;
  // Without the count, only the version rule (or a write in between) could have stopped it
  if (!versionFits || !counted) return 'conflict';
  forgetUsage(schemaName, 'ai');
  return 'full';
}

/**
 * Delete a memory or letter, keeping a tombstone: no ciphertext, `deleted_at`
 * set, the version one higher. Deleting a tombstone again changes nothing and
 * answers it as it is. Null when there is no such record.
 */
export async function tombstoneAiRecord(
  schemaName: string, table: AiTombstonedTable, id: string,
): Promise<StoredAiTombstonedRow | null | 'not-enabled'> {
  const schema = escapeSchema(schemaName);
  const qualifiedTable = `${schema}.${SQL_TABLE[table]}`;
  const rows = await lockedStatement<StoredAiTombstonedRow>(schemaName,
    `UPDATE ${qualifiedTable} AS stored SET ciphertext = NULL, iv = NULL, deleted_at = clock.now, updated_at = clock.now, version = stored.version + 1
     FROM (SELECT ${NOW_MS} AS now) clock
     WHERE stored.id = $1 AND stored.deleted_at IS NULL AND ${switchedOnSql(schema)}
     RETURNING ${COLUMNS[table]}`,
    [id]);
  if (rows[0]) return rows[0];
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ switchedOn: boolean }[]>(`SELECT ${switchedOnSql(schema)} AS "switchedOn"`);
  if (!state.switchedOn) return 'not-enabled';
  const [existing] = await db.$queryRawUnsafe<StoredAiTombstonedRow[]>(`SELECT ${COLUMNS[table]} FROM ${qualifiedTable} WHERE id = $1`, id);
  return existing ?? null;
}

/**
 * Remove a table's tombstones older than AI_TOMBSTONE_DAYS, retiring their
 * ids, and note the newest one removed (the lists' `prunedThrough`). A device
 * that looked within that window has already been sent each of them, or will
 * be: they changed after its look. Looked for first without the lock (an
 * index of tombstones alone), so the usual list pays one small read.
 */
export async function pruneAiTombstones(schemaName: string, table: AiTombstonedTable): Promise<number> {
  const db = await tenantDb(schemaName);
  const schema = escapeSchema(schemaName);
  const qualifiedTable = `${schema}.${SQL_TABLE[table]}`;
  const cutoff = (now: string) => `${now} - make_interval(days => ${AI_TOMBSTONE_DAYS})`;
  const [{ due }] = await db.$queryRawUnsafe<{ due: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM ${qualifiedTable} WHERE deleted_at IS NOT NULL AND deleted_at < ${cutoff('NOW()')}) AS due`);
  if (!due) return 0;
  const prunedThroughColumn = PRUNED_THROUGH_COLUMN[table];
  const [{ removed }] = await lockedStatement<{ removed: number | bigint }>(schemaName,
    `WITH clock AS (SELECT ${NOW_MS} AS now),
     pruned AS (
       DELETE FROM ${qualifiedTable}
       WHERE deleted_at IS NOT NULL AND deleted_at < ${cutoff('(SELECT now FROM clock)')}
       RETURNING id, updated_at
     ),
     retired AS (
       INSERT INTO ${schema}.ai_retired_ids (table_name, id, retired_at)
       SELECT '${table}', id, (SELECT now FROM clock) FROM pruned
       ON CONFLICT DO NOTHING
     ),
     noted AS (
       UPDATE ${schema}.ai_store_state SET ${prunedThroughColumn} = GREATEST(${prunedThroughColumn}, (SELECT MAX(updated_at) FROM pruned))
       WHERE id = 1 AND EXISTS (SELECT 1 FROM pruned)
     )
     SELECT COUNT(*) AS removed FROM pruned`,
    []);
  return Number(removed);
}

/** Delete a conversation and every one of its turns, retiring its id. */
export async function deleteAiConversation(schemaName: string, id: string): Promise<'deleted' | 'not-found' | 'not-enabled'> {
  const schema = escapeSchema(schemaName);
  const rows = await lockedStatement<{ id: string }>(schemaName,
    `WITH removed AS (
       DELETE FROM ${schema}.ai_conversations WHERE id = $1 AND ${switchedOnSql(schema)} RETURNING id
     ),
     retired AS (
       INSERT INTO ${schema}.ai_retired_ids (table_name, id, retired_at)
       SELECT 'conversations', id, ${NOW_MS} FROM removed
       ON CONFLICT DO NOTHING
     )
     SELECT id FROM removed`,
    [id]);
  if (rows.length > 0) return 'deleted';
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ switchedOn: boolean }[]>(`SELECT ${switchedOnSql(schema)} AS "switchedOn"`);
  return state.switchedOn ? 'not-found' : 'not-enabled';
}

/**
 * A page of a table's records written since `since` (all of them without),
 * tombstones included, oldest first, holding at most `maxBytes` of ciphertext
 * and about `maxRows` rows. Sizes are read first, so a big store is never
 * loaded whole for one answer. A page is only ever cut between two different
 * `updated_at` values, so asking again with `since` = the last row's
 * `updatedAt` gets the rest without skipping any. For memories and letters,
 * tombstones past AI_TOMBSTONE_DAYS are removed first, and `prunedThrough`
 * says when the newest removed one was last changed.
 */
export async function listAiRecords<Table extends AiListedTable>(
  schemaName: string, table: Table, since: string | null, limits: { maxBytes: number; maxRows: number },
): Promise<{ rows: StoredAiRowOf[Table][]; more: boolean; prunedThrough?: Date | null }> {
  let prunedThrough: Date | null | undefined;
  if (isTombstonedTable(table)) {
    await pruneAiTombstones(schemaName, table);
    prunedThrough = await tombstonesPrunedThrough(schemaName, table);
  }
  const db = await tenantDb(schemaName);
  const schema = escapeSchema(schemaName);
  const qualifiedTable = `${schema}.${SQL_TABLE[table]}`;
  const afterSince = `($1::timestamptz IS NULL OR updated_at > $1::timestamptz)`;
  const sizes = await db.$queryRawUnsafe<{ updatedAt: Date; bytes: number | bigint | null }[]>(
    `SELECT updated_at AS "updatedAt", COALESCE(octet_length(ciphertext), 0) AS bytes
     FROM ${qualifiedTable} WHERE ${afterSince} ORDER BY updated_at, id LIMIT $2`,
    since, limits.maxRows + 1
  );
  let taken = 0;
  let pageBytes = 0;
  let through: Date | null = null;
  while (taken < sizes.length) {
    const groupTime = sizes[taken].updatedAt.getTime();
    let groupEnd = taken;
    let groupBytes = 0;
    while (groupEnd < sizes.length && sizes[groupEnd].updatedAt.getTime() === groupTime) {
      groupBytes += Number(sizes[groupEnd].bytes ?? 0);
      groupEnd++;
    }
    // Always at least one group; after that, stop before the caps
    if (through && (pageBytes + groupBytes > limits.maxBytes || groupEnd > limits.maxRows)) break;
    pageBytes += groupBytes;
    through = sizes[taken].updatedAt;
    taken = groupEnd;
  }
  const answer = (rows: StoredAiRowOf[Table][], more: boolean) => (prunedThrough === undefined ? { rows, more } : { rows, more, prunedThrough });
  if (!through) return answer([], false);
  const rows = await db.$queryRawUnsafe<StoredAiRowOf[Table][]>(
    `SELECT ${COLUMNS[table]} FROM ${qualifiedTable} WHERE ${afterSince} AND updated_at <= $2::timestamptz ORDER BY updated_at, id`,
    since, through
  );
  return answer(rows, taken < sizes.length || sizes.length > limits.maxRows);
}

/** When the newest tombstone removed from a table was last changed; null when none has been. */
async function tombstonesPrunedThrough(schemaName: string, table: AiTombstonedTable): Promise<Date | null> {
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ prunedThrough: Date | null }[]>(
    `SELECT ${PRUNED_THROUGH_COLUMN[table]} AS "prunedThrough" FROM ${escapeSchema(schemaName)}.ai_store_state WHERE id = 1`);
  return state?.prunedThrough ?? null;
}

/** The account's user summary, or null before the first one is saved. */
export async function getAiUserSummary(schemaName: string): Promise<StoredAiUserSummaryRow | null> {
  const db = await tenantDb(schemaName);
  const schema = escapeSchema(schemaName);
  const [row] = await db.$queryRawUnsafe<StoredAiUserSummaryRow[]>(`SELECT ${COLUMNS.userSummary} FROM ${schema}.ai_user_summary LIMIT 1`);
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
  const schema = escapeSchema(schemaName);
  const [{ found }] = await db.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM ${schema}.ai_conversations WHERE id = $1) AS found`, conversationId);
  if (!found) return null;
  const sizes = await db.$queryRawUnsafe<{ seq: number; bytes: number | bigint }[]>(
    `SELECT seq, octet_length(ciphertext) AS bytes FROM ${schema}.ai_turns
     WHERE conversation_id = $1 AND seq > $2::int ORDER BY seq LIMIT $3`,
    conversationId, afterSeq, limits.limit + 1
  );
  let taken = 0;
  let pageBytes = 0;
  for (const turnSize of sizes) {
    const turnBytes = Number(turnSize.bytes);
    if (taken >= limits.limit || (taken > 0 && pageBytes + turnBytes > limits.maxBytes)) break;
    pageBytes += turnBytes;
    taken++;
  }
  if (taken === 0) return { rows: [], more: false };
  const rows = await db.$queryRawUnsafe<StoredAiTurn[]>(
    `SELECT ${TURN_COLUMNS} FROM ${schema}.ai_turns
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

/** `row`: appended now, or (`repeated`) already stored exactly as sent — a retry whose answer was lost. */
export type AppendAiTurnResult =
  | { row: StoredAiTurn; repeated?: true } | 'no-conversation' | 'out-of-order' | 'id-taken' | 'full' | 'not-enabled';

/**
 * Append a turn: `seq` must be exactly one past the conversation's last turn
 * (1 for the first). Sets the conversation's last_turn_at (and updated_at, so
 * a device listing conversations `since` its last look sees the activity).
 * Switch, lock, order, cap, insert and the conversation's update in one statement.
 */
export async function appendAiTurn(schemaName: string, input: AppendAiTurnInput, capBytes: number): Promise<AppendAiTurnResult> {
  const schema = escapeSchema(schemaName);
  const size = input.ciphertext.length + ROW_OVERHEAD_BYTES;
  const values: unknown[] = [input.conversationId, input.id, input.seq, input.ciphertext, input.iv];
  const statement = (counted: boolean) => `WITH ${counted ? `used AS (${usedBytesSql(schema)}), ` : ''}
    last_turn AS (SELECT COALESCE(MAX(seq), 0) AS seq FROM ${schema}.ai_turns WHERE conversation_id = $1),
    inserted AS (
      INSERT INTO ${schema}.ai_turns (id, conversation_id, seq, ciphertext, iv, created_at)
      SELECT $2, $1, $3::int, $4, $5, clock.now FROM (SELECT ${NOW_MS} AS now) clock
      WHERE ${switchedOnSql(schema)}
        AND EXISTS (SELECT 1 FROM ${schema}.ai_conversations WHERE id = $1)
        AND (SELECT seq FROM last_turn) + 1 = $3::int
        ${counted ? 'AND (SELECT bytes FROM used) + $6::bigint <= $7::bigint' : ''}
      ON CONFLICT DO NOTHING
      RETURNING id, conversation_id, seq, ciphertext, iv, created_at
    ),
    touched AS (
      UPDATE ${schema}.ai_conversations AS conversation SET last_turn_at = inserted.created_at, updated_at = inserted.created_at
      FROM inserted WHERE conversation.id = inserted.conversation_id
    )
    SELECT ${TURN_COLUMNS}${counted ? ', (SELECT bytes FROM used) AS "usedBytes"' : ''} FROM inserted`;

  const counted = !fitsWithoutCounting(schemaName, 'ai', { bytes: size }, { maxBytes: capBytes });
  const rows = await lockedStatement<StoredAiTurn & { usedBytes?: bigint | number | null }>(schemaName,
    statement(counted), counted ? [...values, size, capBytes] : values);
  if (rows[0]) {
    const { usedBytes, ...row } = rows[0];
    if (counted && usedBytes != null) setUsage(schemaName, 'ai', { bytes: Number(usedBytes) + size, rows: 0 });
    if (!counted) addUsage(schemaName, 'ai', { bytes: size });
    return { row };
  }
  // Nothing written: say why
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ switchedOn: boolean; conversationExists: boolean; lastSeq: number }[]>(
    `SELECT ${switchedOnSql(schema)} AS "switchedOn",
            EXISTS (SELECT 1 FROM ${schema}.ai_conversations WHERE id = $1) AS "conversationExists",
            (SELECT COALESCE(MAX(seq), 0) FROM ${schema}.ai_turns WHERE conversation_id = $1)::int AS "lastSeq"`,
    input.conversationId);
  if (!state.switchedOn) return 'not-enabled';
  if (!state.conversationExists) return 'no-conversation';
  const [existing] = await db.$queryRawUnsafe<StoredAiTurn[]>(`SELECT ${TURN_COLUMNS} FROM ${schema}.ai_turns WHERE id = $1`, input.id);
  if (existing && existing.conversationId === input.conversationId && existing.seq === input.seq
    && sameBytes(existing.ciphertext, input.ciphertext) && sameBytes(existing.iv, input.iv)) {
    return { row: existing, repeated: true };
  }
  if (state.lastSeq + 1 !== input.seq) return 'out-of-order';
  if (existing) return 'id-taken';
  if (counted) { forgetUsage(schemaName, 'ai'); return 'full'; }
  // Written by another request between the two looks: it's no longer next
  return 'out-of-order';
}

export interface ResealAiTurnInput {
  conversationId: string;
  id: string;
  seq: number;
  ciphertext: Buffer;
  iv: Buffer;
}

/** `row`: the turn as now stored (also when it already held exactly this). */
export type ResealAiTurnResult = { row: StoredAiTurn } | 'not-found' | 'full' | 'not-enabled';

/**
 * Replace the sealed value of a turn that is already there — the same id, in
 * the same conversation, at the same seq — and nothing else about it: its
 * time, its place and every other turn stay as they were. It never makes a
 * turn (`not-found` when there is no turn with that id, conversation and seq,
 * so it can't move one either). For the move from the master key to the AI
 * data key, which seals every turn again in order. Switch, lock, the storage
 * cap (counting the new value in place of the old; a value no bigger than the
 * old one always fits) and the write in one statement.
 */
export async function resealAiTurn(schemaName: string, input: ResealAiTurnInput, capBytes: number): Promise<ResealAiTurnResult> {
  const schema = escapeSchema(schemaName);
  const size = input.ciphertext.length + ROW_OVERHEAD_BYTES;
  const statement = `WITH used AS (${usedBytesSql(schema, { table: 'ai_turns', idParam: '$2' })})
    UPDATE ${schema}.ai_turns AS turn SET ciphertext = $4, iv = $5
    WHERE turn.id = $2 AND turn.conversation_id = $1 AND turn.seq = $3::int
      AND ${switchedOnSql(schema)}
      -- Within the cap, or no bigger than the value it replaces (a store already
      -- over its cap can still be moved: the move doesn't grow it)
      AND ((SELECT bytes FROM used) + $6::bigint <= $7::bigint OR octet_length($4::bytea) <= octet_length(turn.ciphertext))
    RETURNING ${TURN_COLUMNS}, (SELECT bytes FROM used) AS "usedBytes"`;
  const rows = await lockedStatement<StoredAiTurn & { usedBytes?: bigint | number | null }>(schemaName, statement,
    [input.conversationId, input.id, input.seq, input.ciphertext, input.iv, size, capBytes]);
  if (rows[0]) {
    const { usedBytes, ...row } = rows[0];
    if (usedBytes != null) setUsage(schemaName, 'ai', { bytes: Number(usedBytes) + size, rows: 0 });
    return { row };
  }
  // Nothing written: say why
  const db = await tenantDb(schemaName);
  const [state] = await db.$queryRawUnsafe<{ switchedOn: boolean; found: boolean }[]>(
    `SELECT ${switchedOnSql(schema)} AS "switchedOn",
            EXISTS (SELECT 1 FROM ${schema}.ai_turns WHERE id = $2 AND conversation_id = $1 AND seq = $3::int) AS found`,
    input.conversationId, input.id, input.seq);
  if (!state.switchedOn) return 'not-enabled';
  if (!state.found) return 'not-found';
  forgetUsage(schemaName, 'ai');
  return 'full';
}
