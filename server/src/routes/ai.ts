/**
 * The assistant's AI store (Extended only): memories, conversations and their
 * turns, letters and the user summary, all sealed on the device. The server
 * only stores and returns ciphertext (db/aiStoreQueries.ts); every body is
 * checked against the contract in shared/src/ai/wire.ts.
 *
 * An account has the store only once Extended is turned on (POST /enable).
 * Until then, while it is switched off (DELETE /enable with keep=true, the
 * data kept) and after DELETE /enable with keep=false (the data deleted),
 * every route here but /enable answers 404 { error: AI_STORE_NOT_ENABLED }.
 *
 * Nothing here logs a body or a ciphertext: errors are logged by their codes.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  AI_SEALED_MAX, AI_STORE_FULL, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_VERSION_CONFLICT,
  aiMemoryRowSchema, disableAiStoreSchema, postAiExchangeSchema, postAiTurnSchema, resealAiTurnSchema,
  putAiConversationSchema, putAiLetterSchema, putAiMemorySchema, putAiUserSummarySchema,
} from '@chronicles/shared';
import {
  AI_USER_SUMMARY_ID, aiStoreEnabled, aiStoreStatus, appendAiTurn, deleteAiConversation, dropAiStoreTables, ensureAiStoreTables,
  getAiUserSummary, isMissingAiTable, listAiRecords, listAiTurns, putAiRecord, resealAiTurn, switchOffAiStore, tombstoneAiRecord,
  type AiListedTable, type AppendAiTurnResult, type PutAiRecordResult, type StoredAiRow, type StoredAiTurn,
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
// Versions and seqs are INTEGER columns: past these, refused (400) rather than failing the cast
const MAX_VERSION = 2_147_483_647;
const MAX_SEQ = 2_147_483_647;
// Lists running at once per account, in this process (each holds a page in memory)
const listGate = readGate('ai', 3);

// The contract's own field schemas, so ids and times are checked exactly as the device's
const idSchema = aiMemoryRowSchema.shape.id;
const isoTimeSchema = aiMemoryRowSchema.shape.updatedAt;

/** Logged by code only: a database error's message can carry values from the statement. */
function logError(where: string, error: unknown): void {
  const failure = error as { name?: string; code?: string; meta?: { code?: string } } | null;
  console.error(`AI store ${where} error:`, [failure?.name, failure?.code, failure?.meta?.code].filter(Boolean).join(' ') || 'Unknown error');
}

/** An error answer: a table found missing means the store was dropped (maybe on another instance). */
function fail(res: Response, where: string, error: unknown, message: string): void {
  if (isMissingAiTable(error)) {
    res.status(404).json(NOT_ENABLED);
    return;
  }
  logError(where, error);
  res.status(500).json({ error: message });
}

/** base64 that decodes and encodes back to itself, so what is returned is exactly what was sent. */
function decodeSealed(value: string): Buffer | null {
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}

const toIsoTime = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : value == null ? null : String(value));
const toBase64 = (bytes: unknown): string | null => (bytes == null ? null : Buffer.from(bytes as Uint8Array).toString('base64'));

/** A stored record as the wire carries it (wire.ts row schemas). */
function serializeRow(row: StoredAiRow): Record<string, unknown> {
  const serialized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'ciphertext' || key === 'iv') serialized[key] = toBase64(value);
    else if (value instanceof Date) serialized[key] = value.toISOString();
    else serialized[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return serialized;
}

function serializeTurn(row: StoredAiTurn) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: Number(row.seq),
    ciphertext: toBase64(row.ciphertext),
    iv: toBase64(row.iv),
    createdAt: toIsoTime(row.createdAt),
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
  const since = isoTimeSchema.safeParse(raw);
  if (!since.success) {
    res.status(400).json({ error: 'Invalid since' });
    return undefined;
  }
  return since.data;
}

/** The sealed value of a PUT or POST body, decoded; null (answered 400) when it isn't exact base64. */
function sealedBytes(res: Response, ciphertext: string, iv: string): { ciphertext: Buffer; iv: Buffer } | null {
  const ciphertextBytes = decodeSealed(ciphertext);
  const ivBytes = decodeSealed(iv);
  if (!ciphertextBytes || !ivBytes) {
    res.status(400).json({ error: 'Invalid ciphertext' });
    return null;
  }
  return { ciphertext: ciphertextBytes, iv: ivBytes };
}

/** A version or seq past its column's largest value: refused (400). */
function refuseIfTooLarge(res: Response, numbers: { versions?: number[]; seqs?: number[] }): boolean {
  const versionsFit = (numbers.versions ?? []).every(version => version <= MAX_VERSION);
  const seqsFit = (numbers.seqs ?? []).every(seq => seq <= MAX_SEQ);
  if (versionsFit && seqsFit) return false;
  res.status(400).json({ error: 'Number too large' });
  return true;
}

function answerPut(res: Response, result: PutAiRecordResult): void {
  if (result === 'conflict') { res.status(409).json(VERSION_CONFLICT); return; }
  if (result === 'full') { res.status(413).json(STORE_FULL); return; }
  if (result === 'not-enabled') { res.status(404).json(NOT_ENABLED); return; }
  // Written now, or already stored exactly as sent (a retry whose answer was lost): the same answer
  res.json({ row: serializeRow(result.row) });
}

// =============================================================================
// Turning the store on and off (the only routes while it is off)
// =============================================================================

// GET /api/ai/enable — whether the account's store is there and switched on
// (the server's only view of "Extended"), and whether it exists at all (its
// tables there, on or off: data kept while Extended is off)
router.get('/enable', async (req, res) => {
  try {
    const { enabled, exists } = await aiStoreStatus(req.auth!.tenantSchemaName);
    res.json({ enabled, exists });
  } catch (error) {
    logError('status', error);
    res.status(500).json({ error: 'Failed to load the assistant’s storage' });
  }
});

// POST /api/ai/enable — make the AI store if it isn't there and switch it on
// (idempotent: records kept while it was off are there again as they were)
router.post('/enable', aiStoreSwitchLimiter, async (req, res) => {
  try {
    await ensureAiStoreTables(req.auth!.tenantSchemaName);
    res.json({ enabled: true });
  } catch (error) {
    logError('enable', error);
    res.status(500).json({ error: 'Failed to turn on the assistant’s storage' });
  }
});

// DELETE /api/ai/enable { keep } — turn Extended off. keep=true switches the
// store off and deletes nothing: every route but this one answers "not
// enabled" until POST /enable, which brings the data back as it was.
// keep=false drops every AI table, and the data with them
router.delete('/enable', aiStoreSwitchLimiter, async (req, res) => {
  const parsed = disableAiStoreSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say whether to keep the assistant’s data (keep: true or false)' });
    return;
  }
  try {
    const schemaName = req.auth!.tenantSchemaName;
    if (parsed.data.keep) await switchOffAiStore(schemaName);
    else await dropAiStoreTables(schemaName);
    res.json({ enabled: false });
  } catch (error) {
    logError('disable', error);
    res.status(500).json({ error: 'Failed to turn off the assistant’s storage' });
  }
});

// Everything below needs the store, switched on. Asked on every request: a
// switch made on another instance counts at once
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!(await aiStoreEnabled(req.auth!.tenantSchemaName))) {
      res.status(404).json(NOT_ENABLED);
      return;
    }
    next();
  } catch (error) {
    logError('lookup', error);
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
      res.json({
        rows: page.rows.map(serializeRow),
        more: page.more,
        // Memories and letters: when the newest tombstone removed for good was last changed (wire.ts AiRowsResponse)
        ...(page.prunedThrough !== undefined && { prunedThrough: toIsoTime(page.prunedThrough) }),
      });
    } catch (error) {
      fail(res, `list ${table}`, error, 'Failed to load the assistant’s storage');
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
    if (refuseIfTooLarge(res, { versions: [body.data.version] })) return;
    const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
    if (!sealed) return;
    try {
      answerPut(res, await putAiRecord(req.auth!.tenantSchemaName, table, { id, ...sealed, version: body.data.version }, AI_STORE_LIMIT_BYTES));
    } catch (error) {
      fail(res, `save ${table}`, error, 'Failed to save');
    }
  });

  // DELETE /api/ai/{memories,letters}/:id — tombstone: no ciphertext, deleted_at set, version + 1
  router.delete(`/${path}/:id`, async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    try {
      const row = await tombstoneAiRecord(req.auth!.tenantSchemaName, table, id);
      if (row === 'not-enabled') {
        res.status(404).json(NOT_ENABLED);
        return;
      }
      if (!row) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.json({ row: serializeRow(row) });
    } catch (error) {
      fail(res, `delete ${table}`, error, 'Failed to delete');
    }
  });
}

// =============================================================================
// Conversations and their turns
// =============================================================================

// GET /api/ai/conversations?since=ISO
router.get('/conversations', listGate, listRoute('conversations'));

/** A conversation saved: its sealed part and its readable fields, at its version. */
function putConversation(
  schemaName: string, id: string, data: { version: number; startedAt: string; endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null },
  sealed: { ciphertext: Buffer; iv: Buffer },
): Promise<PutAiRecordResult> {
  return putAiRecord(schemaName, 'conversations', {
    id, ...sealed, version: data.version,
    readable: [
      { column: 'started_at', value: data.startedAt, cast: 'timestamptz' },
      { column: 'ended_at', value: data.endedAt, cast: 'timestamptz' },
      { column: 'summarized_through_seq', value: data.summarizedThroughSeq, cast: 'int' },
      { column: 'summary_updated_at', value: data.summaryUpdatedAt, cast: 'timestamptz' },
    ],
  }, AI_STORE_LIMIT_BYTES);
}

/** A refused turn append as its route answers it (status and body), or null when the turn was saved. */
function turnRefusal(result: AppendAiTurnResult): { status: number; body: Record<string, unknown> } | null {
  if (result === 'not-enabled') return { status: 404, body: NOT_ENABLED };
  if (result === 'no-conversation') return { status: 404, body: { error: 'Conversation not found' } };
  if (result === 'out-of-order') return { status: 409, body: { error: AI_TURN_OUT_OF_ORDER } };
  if (result === 'id-taken') return { status: 409, body: { error: 'That turn id is taken' } };
  if (result === 'full') return { status: 413, body: STORE_FULL };
  return null;
}

// PUT /api/ai/conversations/:id — the sealed part (title, app, recap) and its readable fields; same version rule
router.put('/conversations/:id', async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  const body = putAiConversationSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (refuseIfTooLarge(res, { versions: [body.data.version], seqs: [body.data.summarizedThroughSeq] })) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    answerPut(res, await putConversation(req.auth!.tenantSchemaName, id, body.data, sealed));
  } catch (error) {
    fail(res, 'save conversation', error, 'Failed to save');
  }
});

// DELETE /api/ai/conversations/:id — the conversation and all its turns, for
// good: its id is retired, so it can't be created again
router.delete('/conversations/:id', async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  try {
    const outcome = await deleteAiConversation(req.auth!.tenantSchemaName, id);
    if (outcome === 'not-enabled') {
      res.status(404).json(NOT_ENABLED);
      return;
    }
    if (outcome === 'not-found') {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ deleted: true });
  } catch (error) {
    fail(res, 'delete conversation', error, 'Failed to delete');
  }
});

// GET /api/ai/conversations/:id/turns?afterSeq=N&limit=M — in seq order; { rows, more }
router.get('/conversations/:id/turns', listGate, async (req, res) => {
  const id = parseId(req, res);
  if (!id) return;
  const afterSeqParam = req.query.afterSeq;
  const limitParam = req.query.limit;
  const afterSeq = afterSeqParam === undefined ? 0 : Number(afterSeqParam);
  const limit = limitParam === undefined ? TURNS_DEFAULT : Number(limitParam);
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
  } catch (error) {
    fail(res, 'list turns', error, 'Failed to load the conversation');
  }
});

// POST /api/ai/conversations/:id/turns — append one turn: seq exactly one past
// the last (201). The same turn sent again, its first answer lost, is answered
// with the stored one (200). A turn is never changed afterwards, but for the
// one route below
router.post('/conversations/:id/turns', async (req, res) => {
  const conversationId = parseId(req, res);
  if (!conversationId) return;
  const body = postAiTurnSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (refuseIfTooLarge(res, { seqs: [body.data.seq] })) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    const result = await appendAiTurn(req.auth!.tenantSchemaName,
      { conversationId, id: body.data.id, seq: body.data.seq, ...sealed }, AI_STORE_LIMIT_BYTES);
    const refused = turnRefusal(result);
    if (refused) { res.status(refused.status).json(refused.body); return; }
    if (typeof result === 'string') return;
    res.status(result.repeated ? 200 : 201).json({ row: serializeTurn(result.row) });
  } catch (error) {
    fail(res, 'append turn', error, 'Failed to save the turn');
  }
});

// POST /api/ai/conversations/:id/exchange { turns, conversation } — a chat turn
// in one request (each request costs database operations: the session, the
// store's switch and the write): the person's message and the reply appended in
// order, then the conversation with its new head. Stops at the first turn
// refused, answered as POST …/turns would answer it (with `savedTurns`, the
// ones before it). A conversation refused once the turns are saved is answered
// 200 with `conversationError` ({ status, error }): the reply stands
router.post('/conversations/:id/exchange', async (req, res) => {
  const conversationId = parseId(req, res);
  if (!conversationId) return;
  const body = postAiExchangeSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  const { turns, conversation } = body.data;
  if (refuseIfTooLarge(res, { seqs: [...turns.map(turn => turn.seq), conversation.summarizedThroughSeq], versions: [conversation.version] })) return;
  const sealedTurns = turns.map(turn => ({ turn, bytes: decodeSealed(turn.ciphertext), iv: decodeSealed(turn.iv) }));
  const conversationBytes = { ciphertext: decodeSealed(conversation.ciphertext), iv: decodeSealed(conversation.iv) };
  if (sealedTurns.some(turn => !turn.bytes || !turn.iv) || !conversationBytes.ciphertext || !conversationBytes.iv) {
    res.status(400).json({ error: 'Invalid ciphertext' });
    return;
  }
  const schemaName = req.auth!.tenantSchemaName;
  const saved: ReturnType<typeof serializeTurn>[] = [];
  try {
    for (const { turn, bytes, iv } of sealedTurns) {
      const result = await appendAiTurn(schemaName, { conversationId, id: turn.id, seq: turn.seq, ciphertext: bytes!, iv: iv! }, AI_STORE_LIMIT_BYTES);
      const refused = turnRefusal(result);
      if (refused) { res.status(refused.status).json({ ...refused.body, ...(saved.length ? { savedTurns: saved } : {}) }); return; }
      if (typeof result === 'string') return;
      saved.push(serializeTurn(result.row));
    }
  } catch (error) {
    fail(res, 'append turn', error, 'Failed to save the turn');
    return;
  }
  try {
    const result = await putConversation(schemaName, conversationId, conversation, { ciphertext: conversationBytes.ciphertext, iv: conversationBytes.iv });
    if (result === 'conflict') { res.json({ turns: saved, conversationError: { status: 409, ...VERSION_CONFLICT } }); return; }
    if (result === 'full') { res.json({ turns: saved, conversationError: { status: 413, ...STORE_FULL } }); return; }
    if (result === 'not-enabled') { res.json({ turns: saved, conversationError: { status: 404, ...NOT_ENABLED } }); return; }
    res.json({ turns: saved, conversation: { row: serializeRow(result.row) } });
  } catch (error) {
    if (!isMissingAiTable(error)) logError('save conversation', error);
    res.json({ turns: saved, conversationError: { status: 500, error: 'Failed to save' } });
  }
});

// PUT /api/ai/conversations/:id/turns/:turnId { seq, ciphertext, iv } — the
// one change a turn ever has: its sealed value replaced in place when the store
// moves from the master key to the AI data key (Sam's moveToAiKey seals every
// turn again, in order, with each one's previous-turn hash worked out afresh).
// Only a turn already there at that id, conversation and seq: it never makes a
// turn, nor moves one (404). The person's own session only: the Chronicles AI
// app's session is refused here as well as by its allowlist (services/assistant.ts,
// which has no rule for it). Size-checked as a new turn is; under the store's cap
// unless no bigger than what it replaces
router.put('/conversations/:id/turns/:turnId', async (req, res) => {
  if (req.auth!.assistant) {
    res.status(403).json({ error: 'Not available to the Chronicles AI app' });
    return;
  }
  const conversationId = parseId(req, res);
  if (!conversationId) return;
  const turnId = parseId(req, res, 'turnId');
  if (!turnId) return;
  const body = resealAiTurnSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (refuseIfTooLarge(res, { seqs: [body.data.seq] })) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    const result = await resealAiTurn(req.auth!.tenantSchemaName,
      { conversationId, id: turnId, seq: body.data.seq, ...sealed }, AI_STORE_LIMIT_BYTES);
    if (result === 'not-enabled') { res.status(404).json(NOT_ENABLED); return; }
    if (result === 'not-found') { res.status(404).json({ error: 'Turn not found' }); return; }
    if (result === 'full') { res.status(413).json(STORE_FULL); return; }
    res.json({ row: serializeTurn(result.row) });
  } catch (error) {
    fail(res, 'reseal turn', error, 'Failed to save the turn');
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
  } catch (error) {
    fail(res, 'load user summary', error, 'Failed to load the summary');
  }
});

// PUT /api/ai/user-summary — same version rule; always under AI_USER_SUMMARY_ID
router.put('/user-summary', async (req, res) => {
  const body = putAiUserSummarySchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  if (refuseIfTooLarge(res, { versions: [body.data.version] })) return;
  const sealed = sealedBytes(res, body.data.ciphertext, body.data.iv);
  if (!sealed) return;
  try {
    answerPut(res, await putAiRecord(req.auth!.tenantSchemaName, 'userSummary', {
      id: AI_USER_SUMMARY_ID, ...sealed, version: body.data.version,
      readable: [{ column: 'compiled_at', value: body.data.compiledAt, cast: 'timestamptz' }],
    }, AI_STORE_LIMIT_BYTES));
  } catch (error) {
    fail(res, 'save user summary', error, 'Failed to save the summary');
  }
});

/** The largest body a route here takes: a turn at its sealed maximum, with room for the rest of the body. */
export const AI_BODY_LIMIT_BYTES = 2 * AI_SEALED_MAX.turns + AI_SEALED_MAX.conversations + 64 * 1024;

export default router;
