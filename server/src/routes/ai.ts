/**
 * The assistant's AI store (Extended only): memories, conversations and their
 * turns, letters and the user summary, all sealed on the device. The server
 * only stores and returns ciphertext (db/aiStoreQueries.ts); every body is
 * checked against the contract in shared/src/ai/wire.ts.
 *
 * An account has the store only once Extended is turned on (POST /enable).
 * Until then, and after DELETE /enable with keep=false, every route here but
 * /enable answers 404 { error: AI_STORE_NOT_ENABLED }.
 *
 * Nothing here logs a body or a ciphertext: errors are logged by their codes.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  AI_SEALED_MAX, AI_STORE_FULL, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_VERSION_CONFLICT,
  aiMemoryRowSchema, disableAiStoreSchema, postAiTurnSchema,
  putAiConversationSchema, putAiLetterSchema, putAiMemorySchema, putAiUserSummarySchema,
} from '@chronicles/shared';
import {
  AI_USER_SUMMARY_ID, aiStoreTablesExist, appendAiTurn, deleteAiConversation, dropAiStoreTables, ensureAiStoreTables,
  forgetAiStore, getAiUserSummary, isMissingAiTable, listAiRecords, listAiTurns, putAiRecord, tombstoneAiRecord,
  type AiListedTable, type PutAiRecordResult, type StoredAiRow, type StoredAiTurn,
} from '../db/aiStoreQueries.js';
import { AI_STORE_LIMIT_BYTES } from '../utils/storageLimits.js';
import { aiStoreSwitchLimiter } from '../middleware/rateLimiter.js';
import { readGate } from '../middleware/readGate.js';

const router = Router();

const NOT_ENABLED = { error: AI_STORE_NOT_ENABLED };
const VERSION_CONFLICT = { error: AI_VERSION_CONFLICT };
const STORE_FULL = { error: AI_STORE_FULL, message: 'The assistant’s storage is full — delete some conversations or letters to make room' };

// One list answer holds at most this much ciphertext (sent as base64 in JSON,
// ~1.4× it) and about this many rows; the client keeps asking while `more`
const AI_PAGE_BYTES = 16 * 1024 * 1024;
const AI_PAGE_ROWS = 5000;
const TURNS_DEFAULT = 200;
const TURNS_MAX = 1000;
const MAX_SEQ = 2_147_483_647;
// Lists running at once per account, in this process (each holds a page in memory)
const listGate = readGate('ai', 3);

// The contract's own field schemas, so ids and times are checked exactly as the device's
const idSchema = aiMemoryRowSchema.shape.id;
const isoSchema = aiMemoryRowSchema.shape.updatedAt;

/** Logged by code only: a database error's message can carry values from the statement. */
function logError(where: string, err: unknown): void {
  const e = err as { name?: string; code?: string; meta?: { code?: string } } | null;
  console.error(`AI store ${where} error:`, [e?.name, e?.code, e?.meta?.code].filter(Boolean).join(' ') || 'Unknown error');
}

/** An error answer: a table found missing means the store was turned off (maybe on another instance). */
function fail(res: Response, req: Request, where: string, err: unknown, message: string): void {
  if (isMissingAiTable(err)) {
    forgetAiStore(req.auth!.tenantSchemaName);
    res.status(404).json(NOT_ENABLED);
    return;
  }
  logError(where, err);
  res.status(500).json({ error: message });
}

/** base64 that decodes and encodes back to itself, so what is returned is exactly what was sent. */
function decodeSealed(value: string): Buffer | null {
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}

const iso = (d: unknown): string | null => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const b64 = (b: unknown): string | null => (b == null ? null : Buffer.from(b as Uint8Array).toString('base64'));

/** A stored record as the wire carries it (wire.ts row schemas). */
function serializeRow(row: StoredAiRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'ciphertext' || key === 'iv') out[key] = b64(value);
    else if (value instanceof Date) out[key] = value.toISOString();
    else out[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out;
}

function serializeTurn(row: StoredAiTurn) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: Number(row.seq),
    ciphertext: b64(row.ciphertext),
    iv: b64(row.iv),
    createdAt: iso(row.createdAt),
  };
}

function parseId(req: Request, res: Response, param = 'id'): string | null {
  const id = idSchema.safeParse(req.params[param]);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid id' });
    return null;
  }
  return id.data;
}

/** `?since=` (ISO time with offset), or null for everything. Undefined when malformed (answered 400). */
function parseSince(req: Request, res: Response): string | null | undefined {
  const raw = req.query.since;
  if (raw === undefined || raw === '') return null;
  const since = isoSchema.safeParse(raw);
  if (!since.success) {
    res.status(400).json({ error: 'Invalid since' });
    return undefined;
  }
  return since.data;
}

/** The sealed value of a PUT or POST body, decoded; null (answered 400) when it isn't exact base64. */
function sealedBytes(res: Response, ciphertext: string, iv: string): { ciphertext: Buffer; iv: Buffer } | null {
  const c = decodeSealed(ciphertext);
  const i = decodeSealed(iv);
  if (!c || !i) {
    res.status(400).json({ error: 'Invalid ciphertext' });
    return null;
  }
  return { ciphertext: c, iv: i };
}

/** Versions and seqs are int columns: past the largest, refused (400) rather than failing the cast. */
function tooBig(res: Response, ...numbers: number[]): boolean {
  if (numbers.every(n => n < MAX_SEQ)) return false;
  res.status(400).json({ error: 'Number too large' });
  return true;
}

function answerPut(res: Response, result: PutAiRecordResult): void {
  if (result === 'conflict') { res.status(409).json(VERSION_CONFLICT); return; }
  if (result === 'full') { res.status(413).json(STORE_FULL); return; }
  res.json({ row: serializeRow(result.row) });
}

// =============================================================================
// Turning the store on and off (the only routes for an account without one)
// =============================================================================

// GET /api/ai/enable — whether the account has its AI store (the server's only view of "Extended")
router.get('/enable', async (req, res) => {
  try {
    res.json({ enabled: await aiStoreTablesExist(req.auth!.tenantSchemaName) });
  } catch (err) {
    logError('status', err);
    res.status(500).json({ error: 'Failed to load the assistant’s storage' });
  }
});

// POST /api/ai/enable — make the AI store (idempotent: an existing one is kept as it is)
router.post('/enable', aiStoreSwitchLimiter, async (req, res) => {
  try {
    await ensureAiStoreTables(req.auth!.tenantSchemaName);
    res.json({ enabled: true });
  } catch (err) {
    logError('enable', err);
    res.status(500).json({ error: 'Failed to turn on the assistant’s storage' });
  }
});

// DELETE /api/ai/enable { keep } — turn Extended off. keep=true deletes nothing
// (the client stops using the store; it is there if Extended comes back);
// keep=false drops every AI table, and the data with them
router.delete('/enable', aiStoreSwitchLimiter, async (req, res) => {
  const parsed = disableAiStoreSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say whether to keep the assistant’s data (keep: true or false)' });
    return;
  }
  try {
    const schema = req.auth!.tenantSchemaName;
    if (parsed.data.keep) {
      res.json({ enabled: await aiStoreTablesExist(schema) });
      return;
    }
    await dropAiStoreTables(schema);
    res.json({ enabled: false });
  } catch (err) {
    logError('disable', err);
    res.status(500).json({ error: 'Failed to turn off the assistant’s storage' });
  }
});

// Everything below needs the store
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!(await aiStoreTablesExist(req.auth!.tenantSchemaName))) {
      res.status(404).json(NOT_ENABLED);
      return;
    }
    next();
  } catch (err) {
    logError('lookup', err);
    res.status(500).json({ error: 'Failed to load the assistant’s storage' });
  }
});

// =============================================================================
// Memories and letters (versioned; deleting keeps a tombstone)
// =============================================================================

function listRoute(table: AiListedTable) {
  return async (req: Request, res: Response) => {
    const since = parseSince(req, res);
    if (since === undefined) return;
    try {
      const page = await listAiRecords(req.auth!.tenantSchemaName, table, since, { maxBytes: AI_PAGE_BYTES, maxRows: AI_PAGE_ROWS });
      res.json({ rows: page.rows.map(serializeRow), more: page.more });
    } catch (err) {
      fail(res, req, `list ${table}`, err, 'Failed to load the assistant’s storage');
    }
  };
}

for (const [path, table, schema] of [
  ['memories', 'memories', putAiMemorySchema],
  ['letters', 'letters', putAiLetterSchema],
] as const) {
  // GET /api/ai/{memories,letters}?since=ISO — written since then (all without), tombstones included
  router.get(`/${path}`, listGate, listRoute(table));

  // PUT /api/ai/{memories,letters}/:id — create (version 1) or replace (stored version + 1)
  router.put(`/${path}/:id`, async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    const body = schema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues[0].message });
      return;
    }
    if (tooBig(res, body.data.version)) return;
    const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
    if (!sealed) return;
    try {
      answerPut(res, await putAiRecord(req.auth!.tenantSchemaName, table, { id, ...sealed, version: body.data.version }, AI_STORE_LIMIT_BYTES));
    } catch (err) {
      fail(res, req, `save ${table}`, err, 'Failed to save');
    }
  });

  // DELETE /api/ai/{memories,letters}/:id — tombstone: no ciphertext, deleted_at set, version + 1
  router.delete(`/${path}/:id`, async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    try {
      const row = await tombstoneAiRecord(req.auth!.tenantSchemaName, table, id);
      if (!row) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.json({ row: serializeRow(row) });
    } catch (err) {
      fail(res, req, `delete ${table}`, err, 'Failed to delete');
    }
  });
}

// =============================================================================
// Conversations and their turns
// =============================================================================

// GET /api/ai/conversations?since=ISO
router.get('/conversations', listGate, listRoute('conversations'));

// PUT /api/ai/conversations/:id — the sealed part (title, app, recap) and its readable fields; same version rule
router.put('/conversations/:id', async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  const body = putAiConversationSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (tooBig(res, body.data.version, body.data.summarizedThroughSeq)) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    answerPut(res, await putAiRecord(req.auth!.tenantSchemaName, 'conversations', {
      id, ...sealed, version: body.data.version,
      readable: [
        { column: 'started_at', value: body.data.startedAt, cast: 'timestamptz' },
        { column: 'ended_at', value: body.data.endedAt, cast: 'timestamptz' },
        { column: 'summarized_through_seq', value: body.data.summarizedThroughSeq, cast: 'int' },
        { column: 'summary_updated_at', value: body.data.summaryUpdatedAt, cast: 'timestamptz' },
      ],
    }, AI_STORE_LIMIT_BYTES));
  } catch (err) {
    fail(res, req, 'save conversation', err, 'Failed to save');
  }
});

// DELETE /api/ai/conversations/:id — the conversation and all its turns, for good
router.delete('/conversations/:id', async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  try {
    if (!(await deleteAiConversation(req.auth!.tenantSchemaName, id))) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ deleted: true });
  } catch (err) {
    fail(res, req, 'delete conversation', err, 'Failed to delete');
  }
});

// GET /api/ai/conversations/:id/turns?afterSeq=N&limit=M — in seq order; { rows, more }
router.get('/conversations/:id/turns', listGate, async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  const afterRaw = req.query.afterSeq;
  const limitRaw = req.query.limit;
  const afterSeq = afterRaw === undefined ? 0 : Number(afterRaw);
  const limit = limitRaw === undefined ? TURNS_DEFAULT : Number(limitRaw);
  if (!Number.isInteger(afterSeq) || afterSeq < 0 || afterSeq > MAX_SEQ || !Number.isInteger(limit) || limit < 1 || limit > TURNS_MAX) {
    res.status(400).json({ error: 'Invalid afterSeq or limit' });
    return;
  }
  try {
    const page = await listAiTurns(req.auth!.tenantSchemaName, id, afterSeq, { limit, maxBytes: AI_PAGE_BYTES });
    if (!page) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ rows: page.rows.map(serializeTurn), more: page.more });
  } catch (err) {
    fail(res, req, 'list turns', err, 'Failed to load the conversation');
  }
});

// POST /api/ai/conversations/:id/turns — append one turn: seq exactly one past
// the last. Turns are never changed (there is no route to)
router.post('/conversations/:id/turns', async (req, res) => {
  const conversationId = parseId(req, res);
  if (!conversationId) return;
  const body = postAiTurnSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (tooBig(res, body.data.seq)) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    const result = await appendAiTurn(req.auth!.tenantSchemaName,
      { conversationId, id: body.data.id, seq: body.data.seq, ...sealed }, AI_STORE_LIMIT_BYTES);
    if (result === 'no-conversation') { res.status(404).json({ error: 'Conversation not found' }); return; }
    if (result === 'out-of-order') { res.status(409).json({ error: AI_TURN_OUT_OF_ORDER }); return; }
    if (result === 'id-taken') { res.status(409).json({ error: 'That turn id is taken' }); return; }
    if (result === 'full') { res.status(413).json(STORE_FULL); return; }
    res.status(201).json({ row: serializeTurn(result.row) });
  } catch (err) {
    fail(res, req, 'append turn', err, 'Failed to save the turn');
  }
});

// =============================================================================
// The user summary (one per account)
// =============================================================================

// GET /api/ai/user-summary — { row } or { row: null }
router.get('/user-summary', async (req, res) => {
  try {
    const row = await getAiUserSummary(req.auth!.tenantSchemaName);
    res.json({ row: row ? serializeRow(row) : null });
  } catch (err) {
    fail(res, req, 'load user summary', err, 'Failed to load the summary');
  }
});

// PUT /api/ai/user-summary — same version rule; always under AI_USER_SUMMARY_ID
router.put('/user-summary', async (req, res) => {
  const body = putAiUserSummarySchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (tooBig(res, body.data.version)) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    answerPut(res, await putAiRecord(req.auth!.tenantSchemaName, 'userSummary', {
      id: AI_USER_SUMMARY_ID, ...sealed, version: body.data.version,
      readable: [{ column: 'compiled_at', value: body.data.compiledAt, cast: 'timestamptz' }],
    }, AI_STORE_LIMIT_BYTES));
  } catch (err) {
    fail(res, req, 'save user summary', err, 'Failed to save the summary');
  }
});

/** The largest body a route here takes: a turn at its sealed maximum, with room for the rest of the body. */
export const AI_BODY_LIMIT_BYTES = AI_SEALED_MAX.turns + 64 * 1024;

export default router;
