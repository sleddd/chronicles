import type { Prisma } from '@prisma/client';
import { tenantDb } from './shards.js';
import { escapeSchema } from './escapeSchema.js';
import { ROW_OVERHEAD_BYTES } from '../utils/storageLimits.js';
import { addUsage, fitsWithoutCounting, forgetUsage, setUsage } from './storageUsage.js';

// =============================================================================
// Tenant Query Helpers
// =============================================================================

// =============================================================================
// Types
// =============================================================================

export interface TenantSetting {
  key: string;
  value: unknown;
  updatedAt: Date;
}

export interface TenantTaxonomy {
  id: number;
  /** Legacy plaintext (null once the browser has encrypted the topic) */
  name: string | null;
  icon: string | null;
  color: string | null;
  sort_order: number;
  /** Encrypted { name, icon } (base64), or null for a legacy row */
  payload: string | null;
  iv: string | null;
}

export interface TenantPost {
  id: number;
  content: string | null;
  metadata: Record<string, unknown> | null;
  contentEncrypted: Buffer | null;
  contentIv: Buffer | null;
  metadataEncrypted: Buffer | null;
  metadataIv: Buffer | null;
  isEncrypted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** What a query runs on: a shard's pool, or the transaction withTenantLock opened. */
export type TenantClient = Prisma.TransactionClient;

const clientFor = async (schemaName: string, client?: TenantClient): Promise<TenantClient> => client ?? tenantDb(schemaName);

/**
 * Run `fn` in one transaction holding the account's advisory lock. A storage
 * cap is a read then a write: two requests at once could each see room and
 * both write, so every capped write runs its check and its write in here,
 * on the transaction client it's handed.
 *
 * Writes for one account also queue here in the process before taking a
 * connection: a transaction waiting on the advisory lock holds its connection
 * the whole time, so a burst of saves from one account (check-in autosave,
 * doses, a journal save) could fill the small pool and starve every other
 * request, sign-in checks included. The advisory lock still covers other
 * instances.
 */
const tenantWriteQueues = new Map<string, Promise<unknown>>();

export async function withTenantLock<T>(
  schemaName: string, fn: (tx: TenantClient) => Promise<T>, opts: { keepUsage?: boolean } = {},
): Promise<T> {
  const s = escapeSchema(schemaName);
  // A write of several rows: what the account's storage was last counted at
  // (db/storageUsage.ts) no longer holds, so the next capped save counts again.
  // A caller that keeps the figure up to date itself says `keepUsage`
  if (!opts.keepUsage) forgetUsage(schemaName);
  const run = (tenantWriteQueues.get(s) ?? Promise.resolve()).then(() => lockedWrite(schemaName, s, fn));
  const tail = run.catch(() => undefined);
  tenantWriteQueues.set(s, tail);
  void tail.then(() => { if (tenantWriteQueues.get(s) === tail) tenantWriteQueues.delete(s); });
  return run;
}

async function lockedWrite<T>(schemaName: string, s: string, fn: (tx: TenantClient) => Promise<T>): Promise<T> {
  const db = await tenantDb(schemaName);
  // Prisma gives a transaction only 2 s to get a connection by default (plain
  // queries wait 10 s), so a save that came in while the pool was busy or just
  // recycled failed and had to be sent again. Wait as long as a query does, and
  // try once more when it failed before `fn` ran — nothing was written yet.
  for (let attempt = 0; ; attempt++) {
    let started = false;
    try {
      return await db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', s);
        started = true;
        return fn(tx);
      }, { maxWait: 10_000, timeout: 15_000 });
    } catch (err) {
      if (started || attempt > 0) throw err;
      console.warn('Tenant write could not start, retrying:', err instanceof Error ? err.message : err);
    }
  }
}

/**
 * A capped write as ONE trip to the database: the account's lock, then a
 * single statement that checks the cap and writes. `withTenantLock` runs its
 * callback between statements, so every statement is its own trip from Node
 * (BEGIN, lock, sum, write, COMMIT) with a pooled connection held throughout;
 * an entry save — the most common write there is — spent most of its time
 * there, and saves topped out at about a quarter of what reads do.
 *
 * The guarantee is the same: the statement starts after the lock is held, so
 * its snapshot sees every write the previous holder committed, and its cap
 * check and its write are one statement. Writes for one account still queue
 * in the process first, like `withTenantLock`.
 */
export async function lockedStatement<T>(schemaName: string, sql: string, values: unknown[]): Promise<T[]> {
  const s = escapeSchema(schemaName);
  const once = async (): Promise<T[]> => {
    const db = await tenantDb(schemaName);
    const [, rows] = await db.$transaction([
      db.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', s),
      db.$queryRawUnsafe<T[]>(sql, ...values),
    ]);
    return rows;
  };
  const run = (tenantWriteQueues.get(s) ?? Promise.resolve()).then(async () => {
    try {
      return await once();
    } catch (err) {
      // No connection in time (the pool busy or just recycled): nothing ran, so once more
      const code = (err as { code?: string }).code;
      if (code !== 'P2024' && code !== 'P2028') throw err;
      console.warn('Tenant write could not start, retrying:', err instanceof Error ? err.message : err);
      return once();
    }
  });
  const tail = run.catch(() => undefined);
  tenantWriteQueues.set(s, tail);
  void tail.then(() => { if (tenantWriteQueues.get(s) === tail) tenantWriteQueues.delete(s); });
  return run;
}

// =============================================================================
// Settings
// =============================================================================

export async function getSetting(schemaName: string, key: string): Promise<TenantSetting | null> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const result = await db.$queryRawUnsafe<TenantSetting[]>(
    `SELECT key, value, updated_at as "updatedAt" FROM ${s}.settings WHERE key = $1`,
    key
  );
  return result[0] || null;
}

export async function getAllSettings(schemaName: string): Promise<TenantSetting[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  return db.$queryRawUnsafe<TenantSetting[]>(
    `SELECT key, value, updated_at as "updatedAt" FROM ${s}.settings ORDER BY key`
  );
}

export async function countSettings(schemaName: string, client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM ${s}.settings`);
  return Number(rows[0]?.n ?? 0);
}

export async function settingExists(schemaName: string, key: string, client?: TenantClient): Promise<boolean> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ e: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM ${s}.settings WHERE key = $1) AS e`, key);
  return !!rows[0]?.e;
}

/** Bytes stored in the account's settings, leaving out one key (the one about to be replaced). */
export async function settingsStorageBytes(schemaName: string, excludeKey: string, client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ n: bigint | number | null }[]>(
    `SELECT COALESCE(SUM(octet_length(value::text)), 0) AS n FROM ${s}.settings WHERE key <> $1`, excludeKey);
  return Number(rows[0]?.n ?? 0);
}

export async function upsertSetting(schemaName: string, key: string, value: unknown, client?: TenantClient): Promise<TenantSetting> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const result = await db.$queryRawUnsafe<TenantSetting[]>(
    `INSERT INTO ${s}.settings (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()
     RETURNING key, value, updated_at as "updatedAt"`,
    key,
    JSON.stringify(value)
  );
  return result[0];
}

/**
 * Save a setting if the account has room for it — lock, both caps and the
 * write in one trip (`lockedStatement`). A key that already exists never
 * counts against the key cap; `bytes` is the value's stored size.
 */
export async function upsertSettingCapped(
  schemaName: string, key: string, value: unknown, caps: { maxKeys: number; maxBytes: number },
): Promise<TenantSetting | 'Too many settings' | 'Settings storage is full'> {
  const s = escapeSchema(schemaName);
  const json = JSON.stringify(value);
  const bytes = Buffer.byteLength(json, 'utf8');
  const keyRoom = `(EXISTS (SELECT 1 FROM ${s}.settings WHERE key = $1) OR (SELECT COUNT(*) FROM ${s}.settings) < $3::bigint)`;
  // Far below the cap by the last count: no need to add every value up again
  // (it meant turning each stored value into text, megabytes on a habit tick)
  if (fitsWithoutCounting(schemaName, 'settings', { bytes }, { maxBytes: caps.maxBytes })) {
    const rows = await lockedStatement<TenantSetting>(schemaName,
      `INSERT INTO ${s}.settings (key, value, updated_at)
       SELECT $1, $2::jsonb, NOW()
       WHERE ${keyRoom}
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
       RETURNING key, value, updated_at as "updatedAt"`,
      [key, json, caps.maxKeys]);
    if (rows[0]) { addUsage(schemaName, 'settings', { bytes }); return rows[0]; }
    return 'Too many settings';
  }
  const rows = await lockedStatement<TenantSetting & { usedBytes?: bigint | number | null }>(schemaName,
    `WITH used AS (SELECT COALESCE(SUM(octet_length(value::text)), 0) AS n FROM ${s}.settings WHERE key <> $1)
     INSERT INTO ${s}.settings (key, value, updated_at)
     SELECT $1, $2::jsonb, NOW()
     WHERE ${keyRoom}
       AND (SELECT n FROM used) + $4::bigint <= $5::bigint
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
     RETURNING key, value, updated_at as "updatedAt", (SELECT n FROM used) AS "usedBytes"`,
    [key, json, caps.maxKeys, bytes, caps.maxBytes]);
  if (rows[0]) {
    const { usedBytes, ...saved } = rows[0];
    if (usedBytes != null) setUsage(schemaName, 'settings', { bytes: Number(usedBytes) + bytes, rows: 0 });
    return saved;
  }
  // Refused: whatever figure there was is no guide any more
  forgetUsage(schemaName, 'settings');
  // Say which cap (the rare path pays for the second look)
  return !(await settingExists(schemaName, key)) && (await countSettings(schemaName)) >= caps.maxKeys
    ? 'Too many settings' : 'Settings storage is full';
}

/**
 * Save a setting only if the account doesn't have it yet (a value made once,
 * such as the AI data key): `created` when it was stored, `existing` (the one
 * stored, nothing written) when it was already there. Under the account's
 * lock, so of two saves at once exactly one is stored and the other is told
 * what was. Both caps as upsertSettingCapped.
 */
export async function insertSettingIfAbsent(
  schemaName: string, key: string, value: unknown, caps: { maxKeys: number; maxBytes: number },
): Promise<{ created: TenantSetting } | { existing: TenantSetting } | 'Too many settings' | 'Settings storage is full'> {
  const s = escapeSchema(schemaName);
  const json = JSON.stringify(value);
  const bytes = Buffer.byteLength(json, 'utf8');
  return withTenantLock(schemaName, async (transaction) => {
    const [stored] = await transaction.$queryRawUnsafe<TenantSetting[]>(
      `SELECT key, value, updated_at as "updatedAt" FROM ${s}.settings WHERE key = $1`, key);
    if (stored) return { existing: stored };
    if (await countSettings(schemaName, transaction) >= caps.maxKeys) return 'Too many settings' as const;
    if (await settingsStorageBytes(schemaName, key, transaction) + bytes > caps.maxBytes) return 'Settings storage is full' as const;
    const [created] = await transaction.$queryRawUnsafe<TenantSetting[]>(
      `INSERT INTO ${s}.settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO NOTHING
       RETURNING key, value, updated_at as "updatedAt"`,
      key, json);
    if (created) return { created };
    // (Only a write that skipped the lock could get here: what it stored is the answer)
    const [raced] = await transaction.$queryRawUnsafe<TenantSetting[]>(
      `SELECT key, value, updated_at as "updatedAt" FROM ${s}.settings WHERE key = $1`, key);
    return { existing: raced };
  });
}

/** Returns true when a row was deleted. */
export async function deleteSetting(schemaName: string, key: string): Promise<boolean> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  return (await db.$executeRawUnsafe(`DELETE FROM ${s}.settings WHERE key = $1`, key)) > 0;
}

// =============================================================================
// Taxonomies
// =============================================================================

const TAXONOMY_COLUMNS = 'id, name, icon, color, sort_order, payload_encrypted, payload_iv';

type TaxonomyRow = Omit<TenantTaxonomy, 'payload' | 'iv'> & { payload_encrypted: Buffer | null; payload_iv: Buffer | null };

function toTaxonomy(r: TaxonomyRow): TenantTaxonomy {
  return {
    id: Number(r.id),
    name: r.name,
    icon: r.icon,
    color: r.color,
    sort_order: Number(r.sort_order ?? 0),
    payload: r.payload_encrypted ? Buffer.from(r.payload_encrypted).toString('base64') : null,
    iv: r.payload_iv ? Buffer.from(r.payload_iv).toString('base64') : null,
  };
}

const topicColumnsReady = new Set<string>();

/** Whether a schema's taxonomies table already has everything ensureTopicEncryptionColumns adds. */
async function topicColumnsMigrated(s: string): Promise<boolean> {
  const db = await tenantDb(s);
  const rows = await db.$queryRawUnsafe<{ ready: boolean }[]>(
    `SELECT (SELECT count(*) FROM pg_attribute a
              WHERE a.attrelid = t.oid AND NOT a.attisdropped
                AND a.attname IN ('sort_order', 'payload_encrypted', 'payload_iv')) = 3
        AND (SELECT NOT a.attnotnull FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'name')
        AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = t.oid AND c.conname = 'taxonomies_name_key') AS ready
     FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1 AND t.relname = 'taxonomies'`,
    s
  );
  return rows[0]?.ready === true;
}

/** JIT migration: encrypted payload columns, and a name that may be empty and repeat (it lives in the payload). */
export async function ensureTopicEncryptionColumns(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (topicColumnsReady.has(s)) return;
  // A read first: each ALTER below takes an exclusive lock even when there's
  // nothing to change, and every restart used to run all five per user
  if (await topicColumnsMigrated(s)) { topicColumnsReady.add(s); return; }
  await db.$executeRawUnsafe(`ALTER TABLE ${s}.taxonomies ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0`);
  await db.$executeRawUnsafe(`ALTER TABLE ${s}.taxonomies ADD COLUMN IF NOT EXISTS payload_encrypted BYTEA`);
  await db.$executeRawUnsafe(`ALTER TABLE ${s}.taxonomies ADD COLUMN IF NOT EXISTS payload_iv BYTEA`);
  await db.$executeRawUnsafe(`ALTER TABLE ${s}.taxonomies ALTER COLUMN name DROP NOT NULL`);
  await db.$executeRawUnsafe(`ALTER TABLE ${s}.taxonomies DROP CONSTRAINT IF EXISTS taxonomies_name_key`);
  topicColumnsReady.add(s);
}

/**
 * Topic id reservations, the same design as entries' (reservePostIds): every
 * id handed out is written down, and creating a topic uses that row up in the
 * same statement, so a topic id is created at most once — a deleted topic's id
 * can't be taken again by a new topic (whose payload would then be valid under
 * the old one's id). Reservations nobody used go after RESERVATION_DAYS, and an
 * account holds at most MAX_TOPIC_RESERVATIONS (the oldest go first).
 */
export const MAX_TOPIC_RESERVATIONS = 200;

/** The topic reservations table (new schemas get it at creation). */
export function taxonomyReservationStatements(s: string): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${s}.taxonomy_id_reservations (id INTEGER PRIMARY KEY, reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_tax_reserved_at ON ${s}.taxonomy_id_reservations (reserved_at)`,
  ];
}

const taxonomyReservationsReady = new Set<string>();

/**
 * JIT migration for topic id reservations: one catalog read once it's in
 * place (never a CREATE before reading). Nothing is seeded: the browser
 * reserves a topic's id right before creating it (never a pool kept for
 * later), so the only save that can miss is one whose reserve and create
 * straddle the deploy — refused once, and the browser reserves again.
 */
export async function ensureTaxonomyReservations(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (taxonomyReservationsReady.has(s)) return;
  const [{ ready }] = await db.$queryRawUnsafe<{ ready: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
                    WHERE n.nspname = $1 AND t.relname = 'taxonomy_id_reservations') AS ready`,
    s
  );
  if (!ready) {
    await db.$transaction(taxonomyReservationStatements(s).map(sql => db.$executeRawUnsafe(sql)));
  }
  taxonomyReservationsReady.add(s);
}

/** Reserve ids for new topics (a topic's payload is bound to its id, so it's needed first). Needs ensureTaxonomyReservations. */
export async function reserveTaxonomyIds(schemaName: string, count: number): Promise<number[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ id: number }[]>(
    `WITH expired AS (
       DELETE FROM ${s}.taxonomy_id_reservations WHERE reserved_at < NOW() - make_interval(days => ${RESERVATION_DAYS})
     ), overflow AS (
       DELETE FROM ${s}.taxonomy_id_reservations WHERE id IN (
         SELECT id FROM ${s}.taxonomy_id_reservations ORDER BY reserved_at DESC, id DESC OFFSET $2)
     ), fresh AS (
       INSERT INTO ${s}.taxonomy_id_reservations (id)
       SELECT nextval('${s}.taxonomies_id_seq')::int FROM generate_series(1, $1)
       RETURNING id
     )
     SELECT id FROM fresh ORDER BY id`,
    count,
    Math.max(0, MAX_TOPIC_RESERVATIONS - count)
  );
  return rows.map(r => r.id);
}

/** Create a topic under a reserved id, using the reservation up. Null when the id was never reserved, its reservation is gone, or it is taken. */
export async function createTaxonomy(
  schemaName: string,
  data: { id: number; payload: string; iv: string; color?: string },
  client?: TenantClient
): Promise<TenantTaxonomy | null> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  // Auto-assign sort_order as max + 1
  const maxResult = await db.$queryRawUnsafe<{ max_order: number | null }[]>(
    `SELECT MAX(sort_order) as max_order FROM ${s}.taxonomies`
  );
  const nextOrder = (maxResult[0]?.max_order ?? -1) + 1;
  const result = await db.$queryRawUnsafe<TaxonomyRow[]>(
    `WITH reservation AS (
       DELETE FROM ${s}.taxonomy_id_reservations WHERE id = $1 RETURNING id
     )
     INSERT INTO ${s}.taxonomies (id, color, sort_order, payload_encrypted, payload_iv)
     SELECT reservation.id, $2, $3, $4, $5 FROM reservation
     ON CONFLICT (id) DO NOTHING
     RETURNING ${TAXONOMY_COLUMNS}`,
    data.id,
    data.color ?? null,
    nextOrder,
    Buffer.from(data.payload, 'base64'),
    Buffer.from(data.iv, 'base64'),
  );
  return result[0] ? toTaxonomy(result[0]) : null;
}

export async function getTaxonomy(schemaName: string, id: number): Promise<TenantTaxonomy | null> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const result = await db.$queryRawUnsafe<TaxonomyRow[]>(`SELECT ${TAXONOMY_COLUMNS} FROM ${s}.taxonomies WHERE id = $1`, id);
  return result[0] ? toTaxonomy(result[0]) : null;
}

/** How many topics an account has (for the per-account cap). */
export async function taxonomyCount(schemaName: string, client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ n: bigint | number }[]>(`SELECT count(*) AS n FROM ${s}.taxonomies`);
  return Number(rows[0]?.n ?? 0);
}

export async function getAllTaxonomies(schemaName: string): Promise<TenantTaxonomy[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<TaxonomyRow[]>(`SELECT ${TAXONOMY_COLUMNS} FROM ${s}.taxonomies ORDER BY sort_order, id`);
  return rows.map(toTaxonomy);
}

/** Update a topic. Writing the encrypted payload clears any legacy plaintext name and icon. Null when there's no such topic. */
export async function updateTaxonomy(
  schemaName: string,
  id: number,
  updates: { payload?: string; iv?: string; color?: string }
): Promise<TenantTaxonomy | null> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (updates.payload !== undefined && updates.iv !== undefined) {
    setClauses.push(`payload_encrypted = $${paramIndex++}`); values.push(Buffer.from(updates.payload, 'base64'));
    setClauses.push(`payload_iv = $${paramIndex++}`); values.push(Buffer.from(updates.iv, 'base64'));
    setClauses.push('name = NULL', 'icon = NULL');
  }
  if (updates.color !== undefined) { setClauses.push(`color = $${paramIndex++}`); values.push(updates.color); }

  if (setClauses.length === 0) return getTaxonomy(schemaName, id);

  values.push(id);
  const result = await db.$queryRawUnsafe<TaxonomyRow[]>(
    `UPDATE ${s}.taxonomies SET ${setClauses.join(', ')} WHERE id = $${paramIndex} RETURNING ${TAXONOMY_COLUMNS}`,
    ...values
  );
  return result[0] ? toTaxonomy(result[0]) : null;
}

export async function deleteTaxonomy(schemaName: string, id: number): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  await db.$executeRawUnsafe(`DELETE FROM ${s}.taxonomies WHERE id = $1`, id);
}

export async function reorderTaxonomies(schemaName: string, orderedIds: number[]): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  // One statement: each id's position in the list becomes its sort order
  await db.$executeRawUnsafe(
    `UPDATE ${s}.taxonomies t SET sort_order = o.pos - 1
     FROM unnest($1::int[]) WITH ORDINALITY AS o(id, pos)
     WHERE t.id = o.id`,
    orderedIds
  );
}

// =============================================================================
// Posts
// =============================================================================

/** A new encrypted entry under an id reserved by reservePostIds (its ciphertext is bound to it). */
export interface CreatePostInput {
  id: number;
  contentEncrypted: Buffer;
  contentIv: Buffer;
  metadataEncrypted: Buffer;
  metadataIv: Buffer;
  createdAt?: Date;
}

/** The four encrypted fields an update replaces together. */
export interface EncryptedPostFields {
  contentEncrypted: Buffer;
  contentIv: Buffer;
  metadataEncrypted: Buffer;
  metadataIv: Buffer;
}

const POST_SELECT = `id, content, metadata,
  content_encrypted as "contentEncrypted", content_iv as "contentIv",
  metadata_encrypted as "metadataEncrypted", metadata_iv as "metadataIv",
  is_encrypted as "isEncrypted", created_at as "createdAt", updated_at as "updatedAt"`;

/**
 * Reserve ids for new entries. The client encrypts an entry bound to its id
 * (the id is in the AAD), so it needs the id before the entry exists.
 *
 * Each id handed out is written down (post_id_reservations), and creating an
 * entry uses that row up: an id can only ever be created once, whatever later
 * happens to deleted_posts (it is trimmed) or to the sequence (a restore, a
 * setval). Reservations nobody used go after RESERVATION_DAYS, and an account
 * holds at most MAX_RESERVATIONS (the oldest go first) — one statement.
 */
export const RESERVATION_DAYS = 7;
export const MAX_RESERVATIONS = 2_000;

export async function reservePostIds(schemaName: string, count: number): Promise<number[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ id: number }[]>(
    `WITH expired AS (
       DELETE FROM ${s}.post_id_reservations WHERE reserved_at < NOW() - make_interval(days => ${RESERVATION_DAYS})
     ), overflow AS (
       DELETE FROM ${s}.post_id_reservations WHERE id IN (
         SELECT id FROM ${s}.post_id_reservations ORDER BY reserved_at DESC, id DESC OFFSET $2)
     ), fresh AS (
       INSERT INTO ${s}.post_id_reservations (id)
       SELECT nextval('${s}.posts_id_seq')::int FROM generate_series(1, $1)
       RETURNING id
     )
     SELECT id FROM fresh ORDER BY id`,
    count,
    Math.max(0, MAX_RESERVATIONS - count)
  );
  return rows.map(r => r.id);
}

function insertPostSql(s: string): string {
  // The reservation is used up by the same statement that creates the entry
  // (rolled back with it when a batch fails), so an id is created at most once
  return `WITH reservation AS (
       DELETE FROM ${s}.post_id_reservations WHERE id = $1 RETURNING id
     )
     INSERT INTO ${s}.posts (id, content_encrypted, content_iv, metadata_encrypted, metadata_iv, is_encrypted, created_at, updated_at)
     SELECT reservation.id, $2, $3, $4, $5, TRUE, COALESCE($6, NOW()), COALESCE($6, NOW())
     FROM reservation
     -- a deleted entry's id stays spent (belt and braces: its reservation is gone too)
     WHERE NOT EXISTS (SELECT 1 FROM ${s}.deleted_posts d WHERE d.id = $1)
     ON CONFLICT (id) DO NOTHING
     RETURNING ${POST_SELECT}`;
}

const insertPostArgs = (input: CreatePostInput) => [
  input.id, input.contentEncrypted, input.contentIv, input.metadataEncrypted, input.metadataIv, input.createdAt ?? null,
];

/**
 * Create an encrypted entry under a reserved id. Returns null when the id was
 * never reserved, its reservation was already used (or expired), it is taken,
 * or it belonged to a deleted entry. Server and client both
 * refuse plaintext posts, so there is no plaintext path.
 */
export async function createPost(schemaName: string, input: CreatePostInput, client?: TenantClient): Promise<TenantPost | null> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const result = await db.$queryRawUnsafe<TenantPost[]>(insertPostSql(s), ...insertPostArgs(input));
  return result[0] ?? null;
}

/**
 * Create several entries at once, all or none: null (and nothing saved) when
 * any id was never reserved or is taken.
 */
export async function createPosts(schemaName: string, inputs: CreatePostInput[], client?: TenantClient): Promise<TenantPost[] | null> {
  const s = escapeSchema(schemaName);
  const sql = insertPostSql(s);
  const insertEach = async (tx: TenantClient): Promise<TenantPost[] | null> => {
    const made: TenantPost[] = [];
    for (const input of inputs) {
      const rows = await tx.$queryRawUnsafe<TenantPost[]>(sql, ...insertPostArgs(input));
      if (!rows[0]) return null;
      made.push(rows[0]);
    }
    return made;
  };
  if (client) {
    // Inside the caller's transaction: a savepoint keeps it all or none
    await client.$executeRawUnsafe('SAVEPOINT create_posts');
    const made = await insertEach(client);
    await client.$executeRawUnsafe(made ? 'RELEASE SAVEPOINT create_posts' : 'ROLLBACK TO SAVEPOINT create_posts');
    return made;
  }
  const db = await tenantDb(schemaName);
  try {
    return await db.$transaction(async (tx) => {
      const made = await insertEach(tx);
      if (!made) throw new BatchConflict();
      return made;
    });
  } catch (err) {
    if (err instanceof BatchConflict) return null;
    throw err;
  }
}

class BatchConflict extends Error {}

/**
 * Replace the encrypted fields of several entries at once, keeping their
 * updated_at (a re-seal changes the format, not the entry). Returns how many
 * were re-sealed.
 */
export async function resealPosts(schemaName: string, posts: (EncryptedPostFields & { id: number; updatedAt: Date })[], client?: TenantClient): Promise<number> {
  const s = escapeSchema(schemaName);
  // Only while the entry is unchanged since the client loaded it: an edit in
  // between was saved id-bound already and must not be overwritten
  const unchanged = `id = $5 AND is_encrypted = TRUE AND date_trunc('milliseconds', updated_at) = $6`;
  const sql = `UPDATE ${s}.posts SET content_encrypted = $1, content_iv = $2, metadata_encrypted = $3, metadata_iv = $4
     WHERE ${unchanged}`;
  // A re-seal changes an entry's bytes, not who wrote it. Where the version
  // being re-sealed is one the Chronicles AI app wrote (assistant_wrote holds
  // its mark), the mark moves to the new bytes — otherwise a re-key would make
  // every entry the app wrote look like the owner's: its own data would stop
  // being its own, and its next edit of each would keep a version. Run before
  // the update, in the same transaction, and only when the update will apply
  const carry = `UPDATE ${s}.assistant_wrote w SET mark = sha256($2::bytea || $1::bytea || $4::bytea || $3::bytea)
     WHERE w.kind = 'entry' AND w.ref = $5::text
       AND w.mark = (SELECT sha256(COALESCE(content_iv, ''::bytea) || COALESCE(content_encrypted, ''::bytea)
                                || COALESCE(metadata_iv, ''::bytea) || COALESCE(metadata_encrypted, ''::bytea))
                     FROM ${s}.posts WHERE ${unchanged})`;
  const args = (p: (typeof posts)[number]) => [p.contentEncrypted, p.contentIv, p.metadataEncrypted, p.metadataIv, p.id, p.updatedAt];
  const marked = await assistantHasWritten(schemaName, client);
  let counts: number[];
  if (client) {
    counts = [];
    for (const p of posts) {
      if (marked) await client.$executeRawUnsafe(carry, ...args(p));
      counts.push(await client.$executeRawUnsafe(sql, ...args(p)));
    }
  } else {
    const db = await tenantDb(schemaName);
    const results = await db.$transaction(posts.flatMap(p => [
      ...(marked ? [db.$executeRawUnsafe(carry, ...args(p))] : []),
      db.$executeRawUnsafe(sql, ...args(p)),
    ]));
    // With the marks carried, every second result is an entry's own update
    counts = marked ? results.filter((_, i) => i % 2 === 1) : results;
  }
  return counts.reduce((a, b) => a + b, 0);
}

/**
 * Whether the Chronicles AI app has written any entry in this account. False
 * for nearly every account (and when its tables were never made), so a re-seal
 * there costs one catalog-backed read and nothing more.
 */
async function assistantHasWritten(schemaName: string, client?: TenantClient): Promise<boolean> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const [{ there }] = await db.$queryRawUnsafe<{ there: boolean }[]>(
    `SELECT to_regclass($1) IS NOT NULL AS there`, `${s}.assistant_wrote`);
  if (!there) return false;
  const rows = await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${s}.assistant_wrote WHERE kind = 'entry' LIMIT 1`);
  return rows.length > 0;
}

export async function getPost(schemaName: string, id: number, options: { excludeAiHidden?: boolean } = {}): Promise<TenantPost | null> {
  if (options.excludeAiHidden) await ensureAiPrivacyTables(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const result = await db.$queryRawUnsafe<TenantPost[]>(
    `SELECT ${POST_SELECT} FROM ${s}.posts WHERE id = $1${options.excludeAiHidden ? ` AND ${NOT_AI_HIDDEN(s)}` : ''}`,
    id
  );
  return result[0] || null;
}

/** Whether an entry exists (without loading its ciphertext). */
export async function postExists(schemaName: string, id: number): Promise<boolean> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ id: number }[]>(`SELECT id FROM ${s}.posts WHERE id = $1`, id);
  return rows.length > 0;
}

/** One entry's stored size: both encrypted halves. */
const POST_BYTES = `COALESCE(octet_length(content_encrypted), 0) + COALESCE(octet_length(metadata_encrypted), 0)`;

/**
 * A page of entries (newest first) that also stops at `maxBytes` of
 * ciphertext — always at least one entry — so one response can't hold an
 * account's whole storage cap in memory. `more` says another page may follow.
 */
export async function getPostPage(
  schemaName: string,
  options: { limit: number; offset: number; maxBytes: number; excludeAiHidden?: boolean },
): Promise<{ posts: TenantPost[]; more: boolean }> {
  if (options.excludeAiHidden) await ensureAiPrivacyTables(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const where = options.excludeAiHidden ? `WHERE ${NOT_AI_HIDDEN(s)}` : '';
  // Sizes first (no ciphertext read), to see how many rows fit
  const sizes = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT ${POST_BYTES} AS n FROM ${s}.posts ${where} ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
    options.limit, options.offset
  );
  let take = 0;
  let bytes = 0;
  for (const row of sizes) {
    const n = Number(row.n);
    if (take > 0 && bytes + n > options.maxBytes) break;
    bytes += n;
    take++;
  }
  if (take === 0) return { posts: [], more: false };
  const posts = await db.$queryRawUnsafe<TenantPost[]>(
    `SELECT ${POST_SELECT} FROM ${s}.posts ${where} ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
    take, options.offset
  );
  return { posts, more: take < sizes.length || sizes.length === options.limit };
}

export async function updatePost(
  schemaName: string,
  id: number,
  updates: Partial<EncryptedPostFields>,
  client?: TenantClient
): Promise<TenantPost | undefined> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (updates.contentEncrypted !== undefined) { setClauses.push(`content_encrypted = $${paramIndex++}`); values.push(updates.contentEncrypted); }
  if (updates.contentIv !== undefined) { setClauses.push(`content_iv = $${paramIndex++}`); values.push(updates.contentIv); }
  if (updates.metadataEncrypted !== undefined) { setClauses.push(`metadata_encrypted = $${paramIndex++}`); values.push(updates.metadataEncrypted); }
  if (updates.metadataIv !== undefined) { setClauses.push(`metadata_iv = $${paramIndex++}`); values.push(updates.metadataIv); }

  setClauses.push('updated_at = NOW()');
  values.push(id);

  const result = await db.$queryRawUnsafe<TenantPost[]>(
    `UPDATE ${s}.posts SET ${setClauses.join(', ')} WHERE id = $${paramIndex} RETURNING ${POST_SELECT}`,
    ...values
  );
  return result[0];
}

/** What a capped entry write found: the entry as saved, that the journal is full, or no such entry / id. */
export type CappedWrite = TenantPost | 'full' | null;

/** Every entry's stored size but one's, as SQL (the cap counts what the journal would hold after the write). */
const usedExcept = (s: string, idParam: string) =>
  `(SELECT COALESCE(SUM(COALESCE(octet_length(content_encrypted), 0) + COALESCE(octet_length(metadata_encrypted), 0) + ${ROW_OVERHEAD_BYTES}), 0) FROM ${s}.posts WHERE id <> ${idParam})`;

type CountedPost = TenantPost & { usedBytes?: bigint | number | null };

/** A save that counted the journal: remember what it holds now, and hand back the entry alone. */
function countedPost(schemaName: string, row: CountedPost, size: number): TenantPost {
  const { usedBytes, ...post } = row;
  if (usedBytes != null) setUsage(schemaName, 'posts', { bytes: Number(usedBytes) + size, rows: 0 });
  return post;
}

/**
 * Save an entry's encrypted fields if the journal has room for them: lock,
 * cap check and write in one trip (`lockedStatement`). `size` is what the
 * entry will count toward `capBytes`.
 */
export async function updatePostCapped(
  schemaName: string, id: number, fields: EncryptedPostFields, size: number, capBytes: number,
): Promise<CappedWrite> {
  const s = escapeSchema(schemaName);
  const args = [fields.contentEncrypted, fields.contentIv, fields.metadataEncrypted, fields.metadataIv, id];
  const set = `UPDATE ${s}.posts SET content_encrypted = $1, content_iv = $2, metadata_encrypted = $3, metadata_iv = $4, updated_at = NOW()`;
  // Far below the cap by the last count: the 3-second autosave doesn't add up
  // every entry in the journal each time
  if (fitsWithoutCounting(schemaName, 'posts', { bytes: size }, { maxBytes: capBytes })) {
    const rows = await lockedStatement<TenantPost>(schemaName, `${set} WHERE id = $5 RETURNING ${POST_SELECT}`, args);
    if (rows[0]) addUsage(schemaName, 'posts', { bytes: size });
    return rows[0] ?? null;
  }
  const counted = await lockedStatement<CountedPost>(schemaName,
    `WITH used AS (SELECT ${usedExcept(s, '$5')} AS n)
     ${set}
     WHERE id = $5 AND (SELECT n FROM used) + $6::bigint <= $7::bigint
     RETURNING ${POST_SELECT}, (SELECT n FROM used) AS "usedBytes"`,
    [...args, size, capBytes]);
  const rows = counted.map(row => countedPost(schemaName, row, size));
  if (rows[0]) return rows[0];
  forgetUsage(schemaName, 'posts');
  // Nothing written: no such entry, or no room (the rare path pays for the second look)
  return (await postExists(schemaName, id)) ? 'full' : null;
}

/**
 * Create an entry under its reserved id if the journal has room, in one trip.
 * With no room the reservation is left alone (the cap is part of the
 * statement that would use it up), so the same id can be tried again.
 */
export async function createPostCapped(schemaName: string, input: CreatePostInput, size: number, capBytes: number): Promise<CappedWrite> {
  const s = escapeSchema(schemaName);
  const insert = `INSERT INTO ${s}.posts (id, content_encrypted, content_iv, metadata_encrypted, metadata_iv, is_encrypted, created_at, updated_at)
     SELECT reservation.id, $2, $3, $4, $5, TRUE, COALESCE($6, NOW()), COALESCE($6, NOW())
     FROM reservation
     WHERE NOT EXISTS (SELECT 1 FROM ${s}.deleted_posts d WHERE d.id = $1)
     ON CONFLICT (id) DO NOTHING`;
  // Far below the cap by the last count: no need to add the journal up again
  if (fitsWithoutCounting(schemaName, 'posts', { bytes: size }, { maxBytes: capBytes })) {
    const rows = await lockedStatement<TenantPost>(schemaName,
      `WITH reservation AS (
         DELETE FROM ${s}.post_id_reservations WHERE id = $1 RETURNING id
       )
       ${insert}
       RETURNING ${POST_SELECT}`,
      insertPostArgs(input));
    if (rows[0]) addUsage(schemaName, 'posts', { bytes: size });
    return rows[0] ?? null;
  }
  const counted = await lockedStatement<CountedPost>(schemaName,
    `WITH used AS (SELECT ${usedExcept(s, '$1')} AS n),
     reservation AS (
       DELETE FROM ${s}.post_id_reservations WHERE id = $1 AND (SELECT n FROM used) + $7::bigint <= $8::bigint RETURNING id
     )
     ${insert}
     RETURNING ${POST_SELECT}, (SELECT n FROM used) AS "usedBytes"`,
    [...insertPostArgs(input), size, capBytes]);
  const rows = counted.map(row => countedPost(schemaName, row, size));
  if (rows[0]) return rows[0];
  forgetUsage(schemaName, 'posts');
  return (await postStorageBytes(schemaName)) + size > capBytes ? 'full' : null;
}

/** Bytes of encrypted content + metadata (+ the per-row overhead) over all entries (leaving out the ones being replaced). */
export async function postStorageBytes(schemaName: string, exclude: number | number[] = [], client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ n: bigint | number | null }[]>(
    `SELECT COALESCE(SUM(COALESCE(octet_length(content_encrypted), 0) + COALESCE(octet_length(metadata_encrypted), 0) + ${ROW_OVERHEAD_BYTES}), 0) AS n
     FROM ${s}.posts WHERE NOT (id = ANY($1::int[]))`,
    Array.isArray(exclude) ? exclude : [exclude]
  );
  return Number(rows[0]?.n ?? 0);
}

export async function deletePost(schemaName: string, id: number): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  await db.$executeRawUnsafe(`DELETE FROM ${s}.posts WHERE id = $1`, id);
  // Never fails the delete: the list is trimmed again at the next one
  await pruneDeletedPosts(schemaName).catch(err => {
    console.error('Deleted-entries trim failed:', err instanceof Error ? err.message : 'Unknown error');
  });
}

/** Delete several entries in one statement (ids that aren't entries are passed over). Returns how many went. */
export async function deletePosts(schemaName: string, ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const deleted = await db.$executeRawUnsafe(`DELETE FROM ${s}.posts WHERE id = ANY($1::int[])`, ids);
  // One trim for the lot. Never fails the delete: the list is trimmed again at the next one
  await pruneDeletedPosts(schemaName).catch(err => {
    console.error('Deleted-entries trim failed:', err instanceof Error ? err.message : 'Unknown error');
  });
  return deleted;
}

// The list of deleted ids (deleted_posts) only ever grew: a row per deletion,
// counted by no storage cap. It is trimmed to the newest DELETED_POSTS_KEEP
// once it passes that by DELETED_POSTS_SLACK (so a trim is one statement every
// couple of thousand deletions, not one per delete). Sync never needs more:
// past 5,000 changes a browser is told to load everything anyway.
//
// What was trimmed is remembered as one row with id 0 (no entry has it)
// holding the newest transaction id trimmed. A browser whose cursor is at or
// below it may have missed a deletion, so it is told to load everything
// (getPostChanges) — a full load shows what's gone by what's left.
//
// Trimming doesn't free an id for reuse: creating an entry uses up the id's
// reservation (post_id_reservations), so a deleted id can never be created
// again, trimmed or not. Every browser at or below the mark reloads.
export const DELETED_POSTS_KEEP = 10_000;
export const DELETED_POSTS_SLACK = 2_000;
const TRIM_MARK_ID = 0;

/** Trim the deleted-ids list when it has outgrown what sync uses. Returns whether it trimmed. */
export async function pruneDeletedPosts(schemaName: string): Promise<boolean> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const [{ n }] = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT count(*) AS n FROM ${s}.deleted_posts WHERE id > ${TRIM_MARK_ID}`
  );
  if (Number(n) <= DELETED_POSTS_KEEP + DELETED_POSTS_SLACK) return false;
  // One statement: the newest row past the ones kept is the cut; it and every
  // older row go (the old mark with them), and the cut becomes the mark
  await db.$executeRawUnsafe(
    `WITH cut AS (
       SELECT change_xid FROM ${s}.deleted_posts WHERE id > ${TRIM_MARK_ID}
       ORDER BY change_xid DESC OFFSET $1 LIMIT 1
     ), gone AS (
       DELETE FROM ${s}.deleted_posts d USING cut WHERE d.change_xid <= cut.change_xid
     )
     INSERT INTO ${s}.deleted_posts (id, change_xid) SELECT ${TRIM_MARK_ID}, change_xid FROM cut`,
    DELETED_POSTS_KEEP
  );
  return true;
}

// =============================================================================
// Entry sync: what changed since a client last loaded
// =============================================================================
//
// The browser keeps its entries (still encrypted) between visits and asks only
// for what changed. A trigger stamps every inserted or updated post with the
// writing transaction's id (change_xid) and records every deleted id in
// deleted_posts, so no write path can be missed. A client's cursor is the
// snapshot xmin taken *before* it read: every transaction below it had
// finished, so nothing is skipped; anything at or above it may be sent twice,
// which the client handles by id.

/** The trigger function, once per database (each shard's public schema). */
const SYNC_FUNCTION_SQL = `CREATE OR REPLACE FUNCTION public.chronicles_post_changed() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    EXECUTE format('INSERT INTO %I.deleted_posts (id, change_xid) VALUES ($1, pg_current_xact_id())', TG_TABLE_SCHEMA) USING OLD.id;
    RETURN OLD;
  END IF;
  NEW.change_xid := pg_current_xact_id();
  RETURN NEW;
END
$fn$`;

/** Create the trigger function in a database if it isn't there yet. */
export async function ensurePostSyncFunction(db: { $queryRawUnsafe: <T>(sql: string, ...v: unknown[]) => Promise<T>; $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number> }): Promise<void> {
  const [{ present }] = await db.$queryRawUnsafe<{ present: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public' AND p.proname = 'chronicles_post_changed') AS present`
  );
  if (!present) await db.$executeRawUnsafe(SYNC_FUNCTION_SQL);
}

const deletedPostsIndex = (s: string) => `idx_${s}_deleted_change`;
// /changes reads deletions by change_xid; without it every sync scans them all
const deletedPostsIndexSql = (s: string) => `CREATE INDEX IF NOT EXISTS ${deletedPostsIndex(s)} ON ${s}.deleted_posts (change_xid)`;
// Every insert checks its id was never deleted; without this one that check
// scans the whole table, which only grows
const deletedPostsIdIndex = (s: string) => `idx_${s}_deleted_id`;
const deletedPostsIdIndexSql = (s: string) => `CREATE INDEX IF NOT EXISTS ${deletedPostsIdIndex(s)} ON ${s}.deleted_posts (id)`;

/** Change tracking for a schema's posts (new schemas get these at creation). */
export function postSyncStatements(s: string): string[] {
  return [
    // A constant default: no table rewrite; older rows sort before any cursor
    `ALTER TABLE ${s}.posts ADD COLUMN IF NOT EXISTS change_xid xid8 NOT NULL DEFAULT '0'`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_posts_change ON ${s}.posts (change_xid)`,
    `CREATE TABLE IF NOT EXISTS ${s}.deleted_posts (id INTEGER NOT NULL, change_xid xid8 NOT NULL)`,
    deletedPostsIndexSql(s),
    deletedPostsIdIndexSql(s),
    `DROP TRIGGER IF EXISTS posts_sync_write ON ${s}.posts`,
    `CREATE TRIGGER posts_sync_write BEFORE INSERT OR UPDATE ON ${s}.posts FOR EACH ROW EXECUTE FUNCTION public.chronicles_post_changed()`,
    `DROP TRIGGER IF EXISTS posts_sync_delete ON ${s}.posts`,
    `CREATE TRIGGER posts_sync_delete AFTER DELETE ON ${s}.posts FOR EACH ROW EXECUTE FUNCTION public.chronicles_post_changed()`,
  ];
}

const postSyncReady = new Set<string>();

/** JIT migration for change tracking: one catalog read once it's in place. */
export async function ensurePostSync(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (postSyncReady.has(s)) return;
  const [{ ready, indexed }] = await db.$queryRawUnsafe<{ ready: boolean; indexed: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid JOIN pg_namespace n ON n.oid = t.relnamespace
                    WHERE n.nspname = $1 AND t.relname = 'posts' AND a.attname = 'change_xid' AND NOT a.attisdropped)
        AND EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND t.relname = 'deleted_posts')
        AND (SELECT count(*) FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
              WHERE n.nspname = $1 AND g.tgname IN ('posts_sync_write', 'posts_sync_delete')) = 2 AS ready,
            (SELECT count(*) FROM pg_indexes WHERE schemaname = $1 AND indexname IN ($2, $3)) = 2 AS indexed`,
    s, deletedPostsIndex(s), deletedPostsIdIndex(s)
  );
  if (!ready) {
    await ensurePostSyncFunction(db);
    await db.$transaction(postSyncStatements(s).map(sql => db.$executeRawUnsafe(sql)));
  } else if (!indexed) {
    // Tracking from before the deletions indexes: add just those (a CREATE
    // INDEX IF NOT EXISTS still locks the table, hence the catalog read first)
    await db.$executeRawUnsafe(deletedPostsIndexSql(s));
    await db.$executeRawUnsafe(deletedPostsIdIndexSql(s));
  }
  postSyncReady.add(s);
}

// =============================================================================
// Entry id reservations (see reservePostIds)
// =============================================================================

/** The reservations table (new schemas get it at creation, with nothing to seed). */
export function postReservationStatements(s: string): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${s}.post_id_reservations (id INTEGER PRIMARY KEY, reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_reserved_at ON ${s}.post_id_reservations (reserved_at)`,
  ];
}

/*
 * No seed for accounts from before reservations were recorded. It used to
 * reserve the newest 500 ids the sequence had handed out that no entry has
 * and deleted_posts doesn't name — but deletions from before change tracking
 * were never recorded there, so it could hand a deleted entry's id out again.
 * A tab still holding ids from before has its first create refused (409); the
 * browser then drops every id it holds and reserves fresh ones
 * (ENTRY_ID_REFUSED in client/src/services/api.ts → entryReseal.ts), so at most that one save
 * is refused, and the editor's autosave or a second Save goes through.
 */

const reservationsReady = new Set<string>();

/** JIT migration for id reservations: one catalog read once it's in place, nothing seeded. */
export async function ensurePostReservations(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (reservationsReady.has(s)) return;
  const [{ ready }] = await db.$queryRawUnsafe<{ ready: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
                    WHERE n.nspname = $1 AND t.relname = 'post_id_reservations') AS ready`,
    s
  );
  if (!ready) {
    await db.$transaction(postReservationStatements(s).map(sql => db.$executeRawUnsafe(sql)));
  }
  reservationsReady.add(s);
}

// =============================================================================
// Hidden from AI, and what the AI app made (the Chronicles AI app, Smith)
// =============================================================================

/**
 * Entries hidden from AI: by the entry's own "Hide from AI" switch or because
 * its topic is on the "Don't share with AI" list. The topic and the switch are
 * encrypted, so the browser that holds the key keeps this list for the server
 * to enforce: an AI-app session never receives these entries. Ids only, no
 * foreign key (an id can be marked before its entry is created, so it is never
 * visible, even for a moment; a deleted entry's row is pruned on the next set).
 *
 * assistant_creations records each entry the AI app created, so it can undo
 * its own creation for a short while (and nothing else). assistant_changes
 * keeps what it overwrote (db/assistantHistory.ts). assistant_owned lists the
 * entries that are the AI app's own data (its memories, letters, conversation
 * summaries): it may edit and delete those at any age, until the owner edits
 * one (assistantMayDelete, db/assistantHistory.ts). assistant_topic_creations
 * counts the topics it made, for its day's budget.
 */
export function aiPrivacyStatements(s: string): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${s}.ai_hidden_posts (post_id INTEGER PRIMARY KEY)`,
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_creations (post_id INTEGER PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // The version of anything the AI app overwrote, still encrypted, for the owner to put back (db/assistantHistory.ts)
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_changes (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      body BYTEA, body_iv BYTEA, meta BYTEA, meta_iv BYTEA, extra JSONB
    )`,
    // The IVs of the version the AI app last wrote to each record: a version it
    // wrote itself isn't kept again (db/assistantHistory.ts)
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_wrote (kind TEXT NOT NULL, ref TEXT NOT NULL, mark BYTEA NOT NULL, PRIMARY KEY (kind, ref))`,
    // Records other than entries that the AI app made new (a dose record), for
    // its day's budget: it can't delete them, and there is no earlier version
    // to put back (assistantNewRecordAllowed, db/assistantHistory.ts)
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_new_records (kind TEXT NOT NULL, ref TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (kind, ref))`,
    // Entries that are the AI app's own data (created with assistantOwned): it
    // may edit and delete these at any age. Kept for as long as the entry is,
    // and gone with it (the foreign key), however the entry is deleted
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_owned (post_id INTEGER PRIMARY KEY REFERENCES ${s}.posts(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Topics the AI app made, for its day's budget (ASSISTANT_TOPICS_PER_DAY).
    `CREATE TABLE IF NOT EXISTS ${s}.assistant_topic_creations (taxonomy_id INTEGER PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  ];
}

const aiPrivacyReady = new Set<string>();

/** Every table aiPrivacyStatements makes. A new one goes here too, or older accounts never get it. */
export const AI_PRIVACY_TABLES = [
  'ai_hidden_posts', 'assistant_creations', 'assistant_changes', 'assistant_wrote',
  'assistant_new_records', 'assistant_owned', 'assistant_topic_creations',
] as const;

/** How many of the AI privacy tables an account has (one catalog read). */
async function aiPrivacyTableCount(schemaName: string): Promise<number> {
  const db = await tenantDb(schemaName);
  const [{ n }] = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT COUNT(*) AS n FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1 AND t.relkind = 'r' AND t.relname = ANY($2::text[])`,
    escapeSchema(schemaName), [...AI_PRIVACY_TABLES]
  );
  return Number(n);
}

/**
 * The AI privacy tables, made the first time an account needs them: when an
 * entry is hidden from AI, or the Chronicles AI app signs in or writes. One
 * catalog read once they're all in place (each is looked for by name).
 *
 * They are NOT part of a new account's schema: seven tables for every account,
 * most of which never use AI, were seven more for every backup to lock and
 * every connection to cache. Anything that only reads or clears them asks
 * `aiPrivacyTablesExist` instead and treats "no tables" as "nothing there".
 */
export async function ensureAiPrivacyTables(schemaName: string): Promise<void> {
  const s = escapeSchema(schemaName);
  if (aiPrivacyReady.has(s)) return;
  if (await aiPrivacyTableCount(schemaName) < AI_PRIVACY_TABLES.length) {
    const db = await tenantDb(schemaName);
    await db.$transaction(aiPrivacyStatements(s).map(sql => db.$executeRawUnsafe(sql)));
  }
  aiPrivacyReady.add(s);
}

/**
 * Whether the account has the AI privacy tables, without making them. "Yes"
 * is remembered; "no" is asked again each time, since another instance may
 * have made them a moment ago (a catalog read is far cheaper than the tables).
 */
export async function aiPrivacyTablesExist(schemaName: string): Promise<boolean> {
  const s = escapeSchema(schemaName);
  if (aiPrivacyReady.has(s)) return true;
  if (await aiPrivacyTableCount(schemaName) < AI_PRIVACY_TABLES.length) return false;
  aiPrivacyReady.add(s);
  return true;
}

/** SQL that leaves out hidden entries (for an AI-app session). */
const NOT_AI_HIDDEN = (s: string) => `id NOT IN (SELECT post_id FROM ${s}.ai_hidden_posts)`;

export async function getAiHiddenIds(schemaName: string): Promise<number[]> {
  if (!(await aiPrivacyTablesExist(schemaName))) return [];
  const db = await tenantDb(schemaName);
  const rows = await db.$queryRawUnsafe<{ post_id: number }[]>(
    `SELECT post_id FROM ${escapeSchema(schemaName)}.ai_hidden_posts ORDER BY post_id`
  );
  return rows.map(r => r.post_id);
}

/**
 * Mark entries hidden from AI, or not. Only ids that are an entry or a
 * reserved id (an entry on its way) are marked, so the table can't grow past
 * the account's entries.
 */
export async function setAiHidden(schemaName: string, ids: number[], hidden: boolean): Promise<void> {
  // Sharing again with no tables: nothing was ever hidden
  if (!hidden && !(await aiPrivacyTablesExist(schemaName))) return;
  await ensureAiPrivacyTables(schemaName);
  await ensurePostReservations(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (hidden) {
    await db.$executeRawUnsafe(
      `INSERT INTO ${s}.ai_hidden_posts (post_id)
       SELECT i FROM unnest($1::int[]) AS i
       WHERE EXISTS (SELECT 1 FROM ${s}.posts p WHERE p.id = i)
          OR EXISTS (SELECT 1 FROM ${s}.post_id_reservations r WHERE r.id = i)
       ON CONFLICT DO NOTHING`, ids);
  } else {
    await db.$executeRawUnsafe(`DELETE FROM ${s}.ai_hidden_posts WHERE post_id = ANY($1::int[])`, ids);
  }
}

/** Drop rows for entries that no longer exist. Reserved-but-not-yet-created ids stay (the entry may be on its way). */
export async function pruneAiHidden(schemaName: string): Promise<void> {
  if (!(await aiPrivacyTablesExist(schemaName))) return;
  await ensurePostReservations(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  await db.$executeRawUnsafe(
    `DELETE FROM ${s}.ai_hidden_posts h WHERE NOT EXISTS (SELECT 1 FROM ${s}.posts p WHERE p.id = h.post_id)
       AND NOT EXISTS (SELECT 1 FROM ${s}.post_id_reservations r WHERE r.id = h.post_id)`
  );
}

/** With `client`: inside that transaction (the tables are then already in place: assistantWrite sees to it). */
export async function isAiHidden(schemaName: string, id: number, client?: TenantClient): Promise<boolean> {
  if (!client) await ensureAiPrivacyTables(schemaName);
  const db = await clientFor(schemaName, client);
  const rows = await db.$queryRawUnsafe<{ post_id: number }[]>(
    `SELECT post_id FROM ${escapeSchema(schemaName)}.ai_hidden_posts WHERE post_id = $1`, id
  );
  return rows.length > 0;
}

/** Every entry id an AI-app session may see (so it can drop what was hidden since). */
export async function getAiVisibleIds(schemaName: string): Promise<number[]> {
  await ensureAiPrivacyTables(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ id: number }[]>(`SELECT id FROM ${s}.posts WHERE ${NOT_AI_HIDDEN(s)} ORDER BY id`);
  return rows.map(r => r.id);
}

/**
 * When each of these entries was last saved (ids that aren't entries are left
 * out). For a browser checking a few entries against its own copy without
 * downloading them.
 */
export async function getPostUpdatedAt(schemaName: string, ids: number[]): Promise<{ id: number; updatedAt: Date }[]> {
  const db = await tenantDb(schemaName);
  return db.$queryRawUnsafe<{ id: number; updatedAt: Date }[]>(
    `SELECT id, updated_at AS "updatedAt" FROM ${escapeSchema(schemaName)}.posts WHERE id = ANY($1::int[]) ORDER BY id`, ids);
}

/** How long the AI app may undo an entry it created. */
export const ASSISTANT_UNDO_MS = 2 * 60 * 1000;

/** How many entries the AI app may create in a day: a runaway or misled app can't fill the journal (counted and recorded by assistantCreatePost, db/assistantHistory.ts). */
export const ASSISTANT_CREATES_PER_DAY = 300;

/** How many topics the AI app may create in a day (its memories, letters and conversations need three). */
export const ASSISTANT_TOPICS_PER_DAY = 5;

/** Whether the AI app has topics left in its day's budget. With `client`: inside the create's locked transaction. */
export async function assistantTopicAllowed(schemaName: string, client?: TenantClient): Promise<boolean> {
  if (!client) await ensureAiPrivacyTables(schemaName);
  const db = await clientFor(schemaName, client);
  const [{ n }] = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT COUNT(*) AS n FROM ${escapeSchema(schemaName)}.assistant_topic_creations WHERE created_at > NOW() - interval '1 day'`);
  return Number(n) < ASSISTANT_TOPICS_PER_DAY;
}

/** Count a topic the AI app just created, inside the create's transaction (the tables are in place: the route sees to it). */
export async function recordAssistantTopic(schemaName: string, id: number, client: TenantClient): Promise<void> {
  const s = escapeSchema(schemaName);
  await client.$executeRawUnsafe(
    `INSERT INTO ${s}.assistant_topic_creations (taxonomy_id) VALUES ($1) ON CONFLICT (taxonomy_id) DO UPDATE SET created_at = NOW()`, id);
  // Old rows have no further use
  await client.$executeRawUnsafe(`DELETE FROM ${s}.assistant_topic_creations WHERE created_at < NOW() - interval '2 days'`);
}

/** A cursor taken before reading: every transaction below it has finished. */
export async function getSyncCursor(schemaName: string): Promise<string> {
  const db = await tenantDb(schemaName);
  const [{ cursor }] = await db.$queryRawUnsafe<{ cursor: string }[]>(
    `SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS cursor`
  );
  return cursor;
}

/**
 * How many entries the account has and the sum of their ids: what a browser
 * compares its own copy with before trusting it for another week instead of
 * downloading the whole journal again. One index pass, no entry bodies read.
 */
export async function getPostFingerprint(schemaName: string): Promise<{ count: number; idSum: string }> {
  const db = await tenantDb(schemaName);
  const [row] = await db.$queryRawUnsafe<{ count: number; id_sum: string }[]>(
    `SELECT count(id)::int AS count, coalesce(sum(id), 0)::text AS id_sum FROM "${escapeSchema(schemaName)}".posts`
  );
  return { count: row.count, idSum: row.id_sum };
}

export type PostChanges =
  | { reset: true }
  | { reset: false; cursor: string; entries: TenantPost[]; deleted: number[] };

/**
 * Entries written and ids deleted since `since` (a cursor from this database).
 * `reset` when the client should load everything instead: more than `limit`
 * changes or `maxBytes` of them, or a cursor from the future (the database
 * was restored).
 */
export async function getPostChanges(schemaName: string, since: string, limit = 5000, maxBytes = Infinity, options: { excludeAiHidden?: boolean } = {}): Promise<PostChanges> {
  if (options.excludeAiHidden) await ensureAiPrivacyTables(schemaName);
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const visible = options.excludeAiHidden ? ` AND ${NOT_AI_HIDDEN(s)}` : '';
  const [{ cursor, future }] = await db.$queryRawUnsafe<{ cursor: string; future: boolean }[]>(
    `SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS cursor,
            $1::xid8 > pg_snapshot_xmax(pg_current_snapshot()) AS future`,
    since
  );
  if (future) return { reset: true };
  // Too much changed to send in one response: a full (paged) load instead
  if (Number.isFinite(maxBytes)) {
    const [{ n }] = await db.$queryRawUnsafe<{ n: number | bigint | null }[]>(
      `SELECT COALESCE(SUM(${POST_BYTES}), 0) AS n FROM ${s}.posts WHERE change_xid >= $1::xid8`,
      since
    );
    if (Number(n) > maxBytes) return { reset: true };
  }
  const entries = await db.$queryRawUnsafe<TenantPost[]>(
    `SELECT ${POST_SELECT} FROM ${s}.posts WHERE change_xid >= $1::xid8${visible} ORDER BY change_xid, id LIMIT $2`,
    since, limit + 1
  );
  if (entries.length > limit) return { reset: true };
  const deleted = await db.$queryRawUnsafe<{ id: number }[]>(
    `SELECT DISTINCT id FROM ${s}.deleted_posts WHERE change_xid >= $1::xid8 LIMIT $2`,
    since, limit + 1
  );
  // Too many deletions to list: a full load shows what's gone by what's left.
  // The same when the list was trimmed at or past this cursor (the mark, id 0,
  // comes back with the rest): a deletion it never heard of may be gone from it
  if (deleted.length > limit || deleted.some(d => d.id === TRIM_MARK_ID)) return { reset: true };
  return { reset: false, cursor, entries, deleted: deleted.map(d => d.id) };
}

// =============================================================================
// Finance records (one encrypted JSON payload per row)
// =============================================================================

/** Finance kind → table. Table names only ever come from this map. */
export const FINANCE_TABLES = {
  bills: 'finance_bills',
  budget: 'finance_budget_categories',
  expenses: 'finance_expenses',
  goals: 'finance_goals',
  savings: 'finance_savings',
} as const;

export type FinanceTableKind = keyof typeof FINANCE_TABLES;

export interface FinanceRecordRow {
  id: string;
  payloadEncrypted: Buffer;
  payloadIv: Buffer;
  createdAt: Date;
  updatedAt: Date;
}

/** DDL for the finance tables (shared by new-tenant setup and the JIT migration). */
export function financeTableStatements(s: string): string[] {
  return Object.values(FINANCE_TABLES).map(table => `CREATE TABLE IF NOT EXISTS ${s}.${table} (
      id TEXT PRIMARY KEY,
      payload_encrypted BYTEA NOT NULL,
      payload_iv BYTEA NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
}

const financeReady = new Set<string>();

/** JIT migration: create the finance tables if missing (once per schema per process). */
export async function ensureFinanceTables(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (financeReady.has(s)) return;
  for (const stmt of financeTableStatements(s)) {
    await db.$executeRawUnsafe(stmt);
  }
  financeReady.add(s);
}

/**
 * One page of a kind's records, oldest first, holding at most `maxBytes` of
 * ciphertext (always at least one record). Sizes are read first, so a kind at
 * the storage cap is never loaded whole for one answer.
 */
export async function getFinancePage(
  schemaName: string,
  kind: FinanceTableKind,
  options: { offset: number; limit: number; maxBytes: number },
): Promise<{ records: FinanceRecordRow[]; more: boolean }> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const table = `${s}.${FINANCE_TABLES[kind]}`;
  const sizes = await db.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT octet_length(payload_encrypted) AS n FROM ${table} ORDER BY created_at ASC, id ASC LIMIT $1 OFFSET $2`,
    options.limit, options.offset
  );
  let take = 0;
  let bytes = 0;
  for (const row of sizes) {
    const n = Number(row.n);
    if (take > 0 && bytes + n > options.maxBytes) break;
    bytes += n;
    take++;
  }
  if (take === 0) return { records: [], more: false };
  const records = await db.$queryRawUnsafe<FinanceRecordRow[]>(
    `SELECT id, payload_encrypted as "payloadEncrypted", payload_iv as "payloadIv",
            created_at as "createdAt", updated_at as "updatedAt"
     FROM ${table}
     ORDER BY created_at ASC, id ASC LIMIT $1 OFFSET $2`,
    take, options.offset
  );
  return { records, more: take < sizes.length || sizes.length === options.limit };
}

export async function upsertFinanceRecord(
  schemaName: string,
  kind: FinanceTableKind,
  id: string,
  payload: Buffer,
  iv: Buffer,
  client?: TenantClient
): Promise<FinanceRecordRow> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<FinanceRecordRow[]>(
    `INSERT INTO ${s}.${FINANCE_TABLES[kind]} (id, payload_encrypted, payload_iv)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET payload_encrypted = EXCLUDED.payload_encrypted,
       payload_iv = EXCLUDED.payload_iv, updated_at = NOW()
     RETURNING id, payload_encrypted as "payloadEncrypted", payload_iv as "payloadIv",
               created_at as "createdAt", updated_at as "updatedAt"`,
    id, payload, iv
  );
  return rows[0];
}

/**
 * Replace records already stored with new ciphertext (re-encrypting under a new
 * master key). Never creates one, so a record deleted meanwhile stays deleted.
 * Returns how many were replaced.
 */
export async function resealFinanceRecords(
  schemaName: string,
  kind: FinanceTableKind,
  records: { id: string; payload: Buffer; iv: Buffer }[],
  client?: TenantClient
): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  let n = 0;
  for (const r of records) {
    n += await db.$executeRawUnsafe(
      `UPDATE ${s}.${FINANCE_TABLES[kind]} SET payload_encrypted = $2, payload_iv = $3, updated_at = NOW() WHERE id = $1`,
      r.id, r.payload, r.iv
    );
  }
  return n;
}

/** Bytes of the named records' payloads (+ overhead), to leave them out of a size check */
export async function financeRecordBytes(schemaName: string, kind: FinanceTableKind, ids: string[], client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ n: bigint | number | null }[]>(
    `SELECT COALESCE(SUM(octet_length(payload_encrypted) + ${ROW_OVERHEAD_BYTES}), 0) AS n FROM ${s}.${FINANCE_TABLES[kind]} WHERE id = ANY($1::text[])`,
    ids
  );
  return Number(rows[0]?.n ?? 0);
}

/** Bytes of encrypted payloads (+ the per-row overhead) over every finance table (optionally leaving one row out). */
export async function financeStorageBytes(schemaName: string, exclude?: { kind: FinanceTableKind; id: string }, client?: TenantClient): Promise<number> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const parts = (Object.keys(FINANCE_TABLES) as FinanceTableKind[]).map(kind =>
    `SELECT COALESCE(SUM(octet_length(payload_encrypted) + ${ROW_OVERHEAD_BYTES}), 0) AS n FROM ${s}.${FINANCE_TABLES[kind]}`
    + (exclude?.kind === kind ? ' WHERE id <> $1' : ''));
  const rows = await db.$queryRawUnsafe<{ n: bigint | number | null }[]>(
    `SELECT COALESCE(SUM(n), 0) AS n FROM (${parts.join(' UNION ALL ')}) t`,
    ...(exclude ? [exclude.id] : [])
  );
  return Number(rows[0]?.n ?? 0);
}

/** Returns true when a row was deleted. */
export async function deleteFinanceRecord(schemaName: string, kind: FinanceTableKind, id: string): Promise<boolean> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  const n = await db.$executeRawUnsafe(`DELETE FROM ${s}.${FINANCE_TABLES[kind]} WHERE id = $1`, id);
  return n > 0;
}

// =============================================================================
// Medication dose records (encrypted, one payload per dose)
// =============================================================================
// The payload (medication, scheduled time, status, taken at) is encrypted in the
// browser with AAD bound to the row id; only the day stays readable, for the
// "today's doses" query. No foreign key, so nothing marks which posts are
// medications. Replaces medication_dose_logs (legacy, plaintext), which the
// browser migrates on unlock (GET/DELETE /api/doses/legacy).

export interface DoseRecordRow {
  id: string;
  date: string;
  payloadEncrypted: Buffer;
  payloadIv: Buffer;
  createdAt: Date;
  updatedAt: Date;
}

export function doseRecordStatements(s: string): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${s}.medication_dose_records (
      id TEXT PRIMARY KEY,
      date DATE NOT NULL,
      payload_encrypted BYTEA NOT NULL,
      payload_iv BYTEA NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_${s}_dose_records_date ON ${s}.medication_dose_records (date)`,
  ];
}

const doseRecordsReady = new Set<string>();

export async function ensureDoseRecordsTable(schemaName: string): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  if (doseRecordsReady.has(s)) return;
  for (const stmt of doseRecordStatements(s)) await db.$executeRawUnsafe(stmt);
  doseRecordsReady.add(s);
}

const DOSE_RECORD_COLUMNS = `id, TO_CHAR(date, 'YYYY-MM-DD') as "date", payload_encrypted as "payloadEncrypted",
  payload_iv as "payloadIv", created_at as "createdAt", updated_at as "updatedAt"`;

export async function getDoseRecords(schemaName: string, date?: string): Promise<DoseRecordRow[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  return date
    ? db.$queryRawUnsafe<DoseRecordRow[]>(`SELECT ${DOSE_RECORD_COLUMNS} FROM ${s}.medication_dose_records WHERE date = $1::date ORDER BY created_at ASC`, date)
    : db.$queryRawUnsafe<DoseRecordRow[]>(`SELECT ${DOSE_RECORD_COLUMNS} FROM ${s}.medication_dose_records ORDER BY date ASC, created_at ASC`);
}

export async function upsertDoseRecord(schemaName: string, id: string, date: string, payload: Buffer, iv: Buffer, client?: TenantClient): Promise<DoseRecordRow> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<DoseRecordRow[]>(
    `INSERT INTO ${s}.medication_dose_records (id, date, payload_encrypted, payload_iv)
     VALUES ($1, $2::date, $3, $4)
     ON CONFLICT (id) DO UPDATE SET date = EXCLUDED.date, payload_encrypted = EXCLUDED.payload_encrypted,
       payload_iv = EXCLUDED.payload_iv, updated_at = NOW()
     RETURNING ${DOSE_RECORD_COLUMNS}`,
    id, date, payload, iv
  );
  return rows[0];
}

/**
 * Save a dose record if the account has room (rows and bytes, leaving out the
 * record being replaced) — lock, caps and write in one trip. Null when full.
 */
export async function upsertDoseRecordCapped(
  schemaName: string, id: string, date: string, payload: Buffer, iv: Buffer, caps: { maxRows: number; maxBytes: number },
): Promise<DoseRecordRow | null> {
  const s = escapeSchema(schemaName);
  const upsert = `ON CONFLICT (id) DO UPDATE SET date = EXCLUDED.date, payload_encrypted = EXCLUDED.payload_encrypted,
       payload_iv = EXCLUDED.payload_iv, updated_at = NOW()`;
  const write = { bytes: payload.length, rows: 1 };
  // Far below both caps by the last count: ticking a dose doesn't count every record again
  if (fitsWithoutCounting(schemaName, 'doses', write, caps)) {
    const rows = await lockedStatement<DoseRecordRow>(schemaName,
      `INSERT INTO ${s}.medication_dose_records (id, date, payload_encrypted, payload_iv)
       VALUES ($1, $2::date, $3, $4)
       ${upsert}
       RETURNING ${DOSE_RECORD_COLUMNS}`,
      [id, date, payload, iv]);
    if (rows[0]) addUsage(schemaName, 'doses', write);
    return rows[0] ?? null;
  }
  const rows = await lockedStatement<DoseRecordRow & { usedRows?: bigint | number | null; usedBytes?: bigint | number | null }>(schemaName,
    `WITH used AS (
       SELECT count(*) AS rows, COALESCE(SUM(octet_length(payload_encrypted)), 0) AS bytes
       FROM ${s}.medication_dose_records WHERE id <> $1
     )
     INSERT INTO ${s}.medication_dose_records (id, date, payload_encrypted, payload_iv)
     SELECT $1, $2::date, $3, $4
     WHERE (SELECT rows FROM used) + 1 <= $5::bigint
       AND (SELECT bytes FROM used) + $6::bigint <= $7::bigint
     ${upsert}
     RETURNING ${DOSE_RECORD_COLUMNS}, (SELECT rows FROM used) AS "usedRows", (SELECT bytes FROM used) AS "usedBytes"`,
    [id, date, payload, iv, caps.maxRows, payload.length, caps.maxBytes]);
  if (!rows[0]) { forgetUsage(schemaName, 'doses'); return null; }
  const { usedRows, usedBytes, ...saved } = rows[0];
  if (usedRows != null && usedBytes != null) {
    setUsage(schemaName, 'doses', { bytes: Number(usedBytes) + payload.length, rows: Number(usedRows) + 1 });
  }
  return saved as DoseRecordRow;
}

/** Rows and payload bytes of an account's dose records (leaving out the ones being replaced). */
export async function doseRecordStorage(schemaName: string, exclude: string[] = [], client?: TenantClient): Promise<{ count: number; bytes: number }> {
  const db = await clientFor(schemaName, client);
  const s = escapeSchema(schemaName);
  const rows = await db.$queryRawUnsafe<{ count: bigint | number; bytes: bigint | number | null }[]>(
    `SELECT count(*) AS count, COALESCE(SUM(octet_length(payload_encrypted)), 0) AS bytes
     FROM ${s}.medication_dose_records WHERE NOT (id = ANY($1::text[]))`,
    exclude
  );
  return { count: Number(rows[0]?.count ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

export async function deleteDoseRecord(schemaName: string, id: string): Promise<boolean> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  return (await db.$executeRawUnsafe(`DELETE FROM ${s}.medication_dose_records WHERE id = $1`, id)) > 0;
}

/**
 * Re-save dose records sealed the newer way (bound to their day as well as
 * their id). Only rows that exist, on the same day, are touched; updated_at
 * stays. Returns how many were re-sealed.
 */
export async function resealDoseRecords(schemaName: string, records: { id: string; date: string; payload: Buffer; iv: Buffer }[], client?: TenantClient): Promise<number> {
  const s = escapeSchema(schemaName);
  const sql = `UPDATE ${s}.medication_dose_records SET payload_encrypted = $1, payload_iv = $2 WHERE id = $3 AND date = $4::date`;
  let counts: number[];
  if (client) {
    counts = [];
    for (const r of records) counts.push(await client.$executeRawUnsafe(sql, r.payload, r.iv, r.id, r.date));
  } else {
    const db = await tenantDb(schemaName);
    counts = await db.$transaction(records.map(r => db.$executeRawUnsafe(sql, r.payload, r.iv, r.id, r.date)));
  }
  return counts.reduce((a, b) => a + b, 0);
}

// =============================================================================
// Post-Taxonomy Relationships
// =============================================================================

export async function addTaxonomyToPost(schemaName: string, postId: number, taxonomyId: number): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  await db.$executeRawUnsafe(
    `INSERT INTO ${s}.post_taxonomies (post_id, tax_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    postId,
    taxonomyId
  );
}

export async function removeTaxonomyFromPost(schemaName: string, postId: number, taxonomyId: number): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  await db.$executeRawUnsafe(
    `DELETE FROM ${s}.post_taxonomies WHERE post_id = $1 AND tax_id = $2`,
    postId,
    taxonomyId
  );
}

export async function getPostTaxonomies(schemaName: string, postId: number): Promise<TenantTaxonomy[]> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  return db.$queryRawUnsafe<TenantTaxonomy[]>(
    `SELECT t.id, t.name, t.icon, t.color
     FROM ${s}.taxonomies t
     JOIN ${s}.post_taxonomies pt ON t.id = pt.tax_id
     WHERE pt.post_id = $1
     ORDER BY t.name`,
    postId
  );
}

export async function setPostTaxonomies(schemaName: string, postId: number, taxonomyIds: number[]): Promise<void> {
  const db = await tenantDb(schemaName);
  const s = escapeSchema(schemaName);
  // Wrap in transaction to prevent partial taxonomy state on failure
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`DELETE FROM ${s}.post_taxonomies WHERE post_id = $1`, postId);
    for (const taxId of taxonomyIds) {
      await tx.$executeRawUnsafe(
        `INSERT INTO ${s}.post_taxonomies (post_id, tax_id) VALUES ($1, $2)`,
        postId,
        taxId
      );
    }
  });
}
