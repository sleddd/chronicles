/**
 * The AI store's routes (routes/ai.ts) with the queries mocked: what each
 * answer is for each outcome, what is refused before the database, and that
 * nothing sent is ever logged. The SQL itself runs against a real Postgres in
 * db/aiStore.db.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { AI_SEALED_MAX, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_VERSION_CONFLICT } from '@chronicles/shared';
import express from 'express';
import { TEST_AUTH } from './testHelper.js';
import { errorHandler } from '../../middleware/errorHandler.js';

vi.mock('../../db/aiStoreQueries.js', () => ({
  AI_USER_SUMMARY_ID: '00000000-0000-0000-0000-000000000000',
  aiStoreEnabled: vi.fn(),
  aiStoreStatus: vi.fn(),
  ensureAiStoreTables: vi.fn().mockResolvedValue(undefined),
  switchOffAiStore: vi.fn().mockResolvedValue(undefined),
  dropAiStoreTables: vi.fn().mockResolvedValue(undefined),
  isMissingAiTable: vi.fn((err: { code?: string }) => err?.code === '42P01'),
  listAiRecords: vi.fn(),
  putAiRecord: vi.fn(),
  tombstoneAiRecord: vi.fn(),
  deleteAiConversation: vi.fn(),
  listAiTurns: vi.fn(),
  appendAiTurn: vi.fn(),
  resealAiTurn: vi.fn(),
  getAiUserSummary: vi.fn(),
}));
vi.mock('../../middleware/rateLimiter.js', () => ({
  aiStoreSwitchLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import aiRouter, { AI_BODY_LIMIT_BYTES } from '../../routes/ai.js';
import {
  aiStoreEnabled, aiStoreStatus, ensureAiStoreTables, switchOffAiStore, dropAiStoreTables, listAiRecords, putAiRecord,
  tombstoneAiRecord, deleteAiConversation, listAiTurns, appendAiTurn, resealAiTurn, getAiUserSummary,
} from '../../db/aiStoreQueries.js';
import { AI_STORE_LIMIT_BYTES } from '../../utils/storageLimits.js';

// Mounted as index.ts mounts it: its own body limit (a turn is ~1.5 MB), the app's error handler
const app = express();
app.use((req, _res, next) => { req.auth = { ...TEST_AUTH }; next(); });
app.use('/api/ai', express.json({ limit: AI_BODY_LIMIT_BYTES, inflate: false }), aiRouter);
app.use(errorHandler);
const SCHEMA = TEST_AUTH.tenantSchemaName;

const ID = '3f1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
const TURN_ID = '7a1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
const CIPHER_BYTES = Buffer.from('sealed memory bytes, tag and all!');
const CIPHER = CIPHER_BYTES.toString('base64');
const IV_BYTES = Buffer.from('twelve-bytes');
const IV = IV_BYTES.toString('base64');
const T0 = new Date('2026-12-19T10:00:00.123Z');

const storedMemory = (over: Record<string, unknown> = {}) => ({
  id: ID, ciphertext: CIPHER_BYTES, iv: IV_BYTES, version: 1, createdAt: T0, updatedAt: T0, deletedAt: null, ...over,
});
const putBody = (version = 1) => ({ ciphertext: CIPHER, iv: IV, version });

/** Every route but /enable, with a body that would pass validation. */
const STORE_ROUTES: [string, string, unknown?][] = [
  ['get', '/api/ai/memories'],
  ['put', `/api/ai/memories/${ID}`, putBody()],
  ['delete', `/api/ai/memories/${ID}`],
  ['get', '/api/ai/letters'],
  ['put', `/api/ai/letters/${ID}`, putBody()],
  ['delete', `/api/ai/letters/${ID}`],
  ['get', '/api/ai/conversations'],
  ['put', `/api/ai/conversations/${ID}`, { ...putBody(), startedAt: T0.toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null }],
  ['delete', `/api/ai/conversations/${ID}`],
  ['get', `/api/ai/conversations/${ID}/turns`],
  ['post', `/api/ai/conversations/${ID}/turns`, { id: TURN_ID, seq: 1, ciphertext: CIPHER, iv: IV }],
  ['put', `/api/ai/conversations/${ID}/turns/${TURN_ID}`, { seq: 1, ciphertext: CIPHER, iv: IV }],
  ['post', `/api/ai/conversations/${ID}/exchange`, {
    turns: [{ id: TURN_ID, seq: 1, ciphertext: CIPHER, iv: IV }],
    conversation: { ...putBody(2), startedAt: T0.toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null },
  }],
  ['get', '/api/ai/user-summary'],
  ['put', '/api/ai/user-summary', { ...putBody(), compiledAt: T0.toISOString() }],
];

const send = (method: string, path: string, body?: unknown) => {
  const r = (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path);
  return body === undefined ? r : r.send(body as object);
};

describe('AI store routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (aiStoreEnabled as any).mockResolvedValue(true);
  });

  describe('an account that never turned Extended on, or switched it off keeping the data', () => {
    beforeEach(() => { (aiStoreEnabled as any).mockResolvedValue(false); });

    it.each(STORE_ROUTES)('%s %s answers AI_STORE_NOT_ENABLED and touches nothing', async (method, path, body) => {
      const res = await send(method, path, body);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
      for (const query of [listAiRecords, putAiRecord, tombstoneAiRecord, deleteAiConversation, listAiTurns, appendAiTurn, resealAiTurn, getAiUserSummary, ensureAiStoreTables]) {
        expect(query).not.toHaveBeenCalled();
      }
    });

    it('GET /enable says it is off (and whether its data is kept), and makes nothing', async () => {
      (aiStoreStatus as any).mockResolvedValueOnce({ enabled: false, exists: false });
      const res = await request(app).get('/api/ai/enable');
      expect(res.body).toEqual({ enabled: false, exists: false });
      (aiStoreStatus as any).mockResolvedValueOnce({ enabled: false, exists: true });
      expect((await request(app).get('/api/ai/enable')).body).toEqual({ enabled: false, exists: true });
      expect(ensureAiStoreTables).not.toHaveBeenCalled();
    });

    it('an unknown path under /api/ai is answered the same way', async () => {
      const res = await request(app).get('/api/ai/anything');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
    });
  });

  describe('/enable', () => {
    it('POST makes the store for this account', async () => {
      const res = await request(app).post('/api/ai/enable');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: true });
      expect(ensureAiStoreTables).toHaveBeenCalledWith(SCHEMA);
    });

    it('DELETE needs to be told whether to keep the data', async () => {
      for (const body of [undefined, {}, { keep: 'no' }]) {
        const res = await send('delete', '/api/ai/enable', body);
        expect(res.status).toBe(400);
      }
      expect(dropAiStoreTables).not.toHaveBeenCalled();
    });

    it('DELETE keep=true switches the store off and deletes nothing', async () => {
      const res = await request(app).delete('/api/ai/enable').send({ keep: true });
      expect(res.body).toEqual({ enabled: false });
      expect(switchOffAiStore).toHaveBeenCalledWith(SCHEMA);
      expect(dropAiStoreTables).not.toHaveBeenCalled();
    });

    it('GET answers what the database says, every time (nothing remembered between requests)', async () => {
      (aiStoreStatus as any).mockResolvedValueOnce({ enabled: true, exists: true }).mockResolvedValueOnce({ enabled: false, exists: true });
      expect((await request(app).get('/api/ai/enable')).body).toEqual({ enabled: true, exists: true });
      expect((await request(app).get('/api/ai/enable')).body).toEqual({ enabled: false, exists: true });
      expect(aiStoreStatus).toHaveBeenCalledTimes(2);
    });

    it('a write that finds the store switched off under the lock answers AI_STORE_NOT_ENABLED', async () => {
      (putAiRecord as any).mockResolvedValue('not-enabled');
      (tombstoneAiRecord as any).mockResolvedValue('not-enabled');
      (deleteAiConversation as any).mockResolvedValue('not-enabled');
      (appendAiTurn as any).mockResolvedValue('not-enabled');
      (resealAiTurn as any).mockResolvedValue('not-enabled');
      for (const [method, path, body] of STORE_ROUTES.filter(([method]) => method !== 'get')) {
        const res = await send(method, path, body);
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
      }
      for (const query of [putAiRecord, tombstoneAiRecord, deleteAiConversation, appendAiTurn, resealAiTurn]) (query as any).mockReset();
    });

    it('DELETE keep=false drops the store', async () => {
      const res = await request(app).delete('/api/ai/enable').send({ keep: false });
      expect(res.body).toEqual({ enabled: false });
      expect(dropAiStoreTables).toHaveBeenCalledWith(SCHEMA);
    });
  });

  describe('memories and letters', () => {
    it('list: rows as sent (base64 exactly), times as ISO, tombstones with null ciphertext, and since passed on', async () => {
      (listAiRecords as any).mockResolvedValue({
        rows: [storedMemory(), storedMemory({ id: TURN_ID, ciphertext: null, iv: null, version: 3, deletedAt: T0 })], more: false, prunedThrough: null,
      });
      const res = await request(app).get(`/api/ai/memories?since=${encodeURIComponent('2026-12-01T00:00:00.000Z')}`);
      expect(res.status).toBe(200);
      expect(res.body.rows[0]).toEqual({ id: ID, ciphertext: CIPHER, iv: IV, version: 1, createdAt: T0.toISOString(), updatedAt: T0.toISOString(), deletedAt: null });
      expect(res.body.rows[1]).toMatchObject({ ciphertext: null, iv: null, version: 3, deletedAt: T0.toISOString() });
      expect(res.body.more).toBe(false);
      // No tombstone removed yet: said as null, so a device knows to check
      expect(res.body.prunedThrough).toBeNull();
      expect(listAiRecords).toHaveBeenCalledWith(SCHEMA, 'memories', '2026-12-01T00:00:00.000Z', expect.any(Object));
    });

    it('list without since asks for everything; a malformed since is refused', async () => {
      (listAiRecords as any).mockResolvedValue({ rows: [], more: false });
      await request(app).get('/api/ai/letters');
      expect((listAiRecords as any).mock.calls[0][1]).toBe('letters');
      expect((listAiRecords as any).mock.calls[0][2]).toBeNull();
      const bad = await request(app).get('/api/ai/letters?since=yesterday');
      expect(bad.status).toBe(400);
      expect(listAiRecords).toHaveBeenCalledTimes(1);
    });

    it('PUT stores the decoded bytes under the id, with the version and the store cap', async () => {
      (putAiRecord as any).mockResolvedValue({ row: storedMemory() });
      const res = await request(app).put(`/api/ai/memories/${ID}`).send(putBody());
      expect(res.status).toBe(200);
      expect(res.body.row.ciphertext).toBe(CIPHER);
      const [schema, table, input, cap] = (putAiRecord as any).mock.calls[0];
      expect([schema, table, cap]).toEqual([SCHEMA, 'memories', AI_STORE_LIMIT_BYTES]);
      expect(input).toMatchObject({ id: ID, version: 1 });
      expect(Buffer.compare(input.ciphertext, CIPHER_BYTES)).toBe(0);
      expect(Buffer.compare(input.iv, IV_BYTES)).toBe(0);
    });

    it('list says when tombstones were last removed for good; conversations don’t', async () => {
      (listAiRecords as any).mockResolvedValueOnce({ rows: [], more: false, prunedThrough: T0 });
      expect((await request(app).get('/api/ai/letters')).body).toEqual({ rows: [], more: false, prunedThrough: T0.toISOString() });
      (listAiRecords as any).mockResolvedValueOnce({ rows: [], more: false });
      expect((await request(app).get('/api/ai/conversations')).body).toEqual({ rows: [], more: false });
    });

    it('PUT sent again after its answer was lost is answered with the stored row', async () => {
      (putAiRecord as any).mockResolvedValue({ row: storedMemory(), repeated: true });
      const res = await request(app).put(`/api/ai/memories/${ID}`).send(putBody());
      expect(res.status).toBe(200);
      expect(res.body.row).toMatchObject({ id: ID, ciphertext: CIPHER, version: 1 });
    });

    it('PUT with a stale or replayed version is a version conflict', async () => {
      (putAiRecord as any).mockResolvedValue('conflict');
      const res = await request(app).put(`/api/ai/letters/${ID}`).send(putBody(2));
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: AI_VERSION_CONFLICT });
    });

    it('PUT past the store cap is 413', async () => {
      (putAiRecord as any).mockResolvedValue('full');
      const res = await request(app).put(`/api/ai/memories/${ID}`).send(putBody());
      expect(res.status).toBe(413);
    });

    it('PUT refuses before the database: a bad id, a missing field, oversized or non-exact base64 ciphertext, a bad IV, a huge version', async () => {
      const cases: [string, unknown][] = [
        ['/api/ai/memories/not-a-uuid', putBody()],
        [`/api/ai/memories/${ID}`, { ciphertext: CIPHER, iv: IV }],
        [`/api/ai/memories/${ID}`, { ...putBody(), ciphertext: 'A'.repeat(AI_SEALED_MAX.memories + 4) }],
        [`/api/ai/letters/${ID}`, { ...putBody(), ciphertext: 'A'.repeat(AI_SEALED_MAX.letters + 4) }],
        [`/api/ai/memories/${ID}`, { ...putBody(), ciphertext: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldY' + 'Q' }], // decodes to something else
        [`/api/ai/memories/${ID}`, { ...putBody(), ciphertext: 'not base64 at all!!!!!!!!!!' }],
        [`/api/ai/memories/${ID}`, { ...putBody(), iv: 'short' }],
        [`/api/ai/memories/${ID}`, { ...putBody(), version: 0 }],
        [`/api/ai/memories/${ID}`, { ...putBody(), version: 2 ** 31 }],
      [`/api/ai/conversations/${ID}`, { ...putBody(), startedAt: T0.toISOString(), endedAt: null, summarizedThroughSeq: 2 ** 31, summaryUpdatedAt: null }],
      ];
      for (const [path, body] of cases) {
        const res = await request(app).put(path).send(body as object);
        expect(res.status, `${path} ${JSON.stringify(body).slice(0, 80)}`).toBe(400);
      }
      expect(putAiRecord).not.toHaveBeenCalled();
    });

    it('DELETE answers the tombstone, or 404 for no such record', async () => {
      (tombstoneAiRecord as any).mockResolvedValueOnce(storedMemory({ ciphertext: null, iv: null, version: 2, deletedAt: T0 }));
      const res = await request(app).delete(`/api/ai/memories/${ID}`);
      expect(res.status).toBe(200);
      expect(res.body.row).toMatchObject({ id: ID, ciphertext: null, iv: null, version: 2, deletedAt: T0.toISOString() });
      expect(tombstoneAiRecord).toHaveBeenCalledWith(SCHEMA, 'memories', ID);
      (tombstoneAiRecord as any).mockResolvedValueOnce(null);
      expect((await request(app).delete(`/api/ai/letters/${ID}`)).status).toBe(404);
    });
  });

  describe('conversations and turns', () => {
    const convBody = { ...putBody(), startedAt: '2026-12-19T09:00:00.000Z', endedAt: null, summarizedThroughSeq: 4, summaryUpdatedAt: '2026-12-19T09:30:00.000Z' };

    it('PUT passes the readable fields as their columns', async () => {
      (putAiRecord as any).mockResolvedValue({ row: storedMemory() });
      const res = await request(app).put(`/api/ai/conversations/${ID}`).send(convBody);
      expect(res.status).toBe(200);
      const [, table, input] = (putAiRecord as any).mock.calls[0];
      expect(table).toBe('conversations');
      expect(input.readable).toEqual([
        { column: 'started_at', value: '2026-12-19T09:00:00.000Z', cast: 'timestamptz' },
        { column: 'ended_at', value: null, cast: 'timestamptz' },
        { column: 'summarized_through_seq', value: 4, cast: 'int' },
        { column: 'summary_updated_at', value: '2026-12-19T09:30:00.000Z', cast: 'timestamptz' },
      ]);
    });

    it('PUT refuses a conversation without its readable fields or with an oversized recap', async () => {
      expect((await request(app).put(`/api/ai/conversations/${ID}`).send(putBody())).status).toBe(400);
      expect((await request(app).put(`/api/ai/conversations/${ID}`).send({ ...convBody, ciphertext: 'A'.repeat(AI_SEALED_MAX.conversations + 4) })).status).toBe(400);
      expect(putAiRecord).not.toHaveBeenCalled();
    });

    it('DELETE removes it (and its turns, in the query), 404 when there is none', async () => {
      (deleteAiConversation as any).mockResolvedValueOnce('deleted').mockResolvedValueOnce('not-found');
      expect((await request(app).delete(`/api/ai/conversations/${ID}`)).body).toEqual({ deleted: true });
      expect((await request(app).delete(`/api/ai/conversations/${ID}`)).status).toBe(404);
    });

    it('GET turns: in order, with afterSeq and limit, 404 for no such conversation', async () => {
      (listAiTurns as any).mockResolvedValueOnce({
        rows: [{ id: TURN_ID, conversationId: ID, seq: 5, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 }], more: true,
      });
      const res = await request(app).get(`/api/ai/conversations/${ID}/turns?afterSeq=4&limit=1`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ rows: [{ id: TURN_ID, conversationId: ID, seq: 5, ciphertext: CIPHER, iv: IV, createdAt: T0.toISOString() }], more: true });
      expect(listAiTurns).toHaveBeenCalledWith(SCHEMA, ID, 4, { limit: 1, maxBytes: 16 * 1024 * 1024 });
      (listAiTurns as any).mockResolvedValueOnce(null);
      expect((await request(app).get(`/api/ai/conversations/${ID}/turns`)).status).toBe(404);
    });

    it('GET turns refuses a bad afterSeq or limit', async () => {
      for (const q of ['afterSeq=-1', 'afterSeq=1.5', 'afterSeq=x', 'limit=0', 'limit=1001', 'limit=abc']) {
        expect((await request(app).get(`/api/ai/conversations/${ID}/turns?${q}`)).status, q).toBe(400);
      }
      expect(listAiTurns).not.toHaveBeenCalled();
    });

    it('POST turn: 201 with the row; out of order, a taken id, no conversation and a full store each answered', async () => {
      const body = { id: TURN_ID, seq: 1, ciphertext: CIPHER, iv: IV };
      (appendAiTurn as any).mockResolvedValueOnce({ row: { id: TURN_ID, conversationId: ID, seq: 1, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 } });
      const ok = await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body);
      expect(ok.status).toBe(201);
      expect(ok.body.row).toMatchObject({ id: TURN_ID, seq: 1, ciphertext: CIPHER });
      const [schema, input, cap] = (appendAiTurn as any).mock.calls[0];
      expect([schema, cap]).toEqual([SCHEMA, AI_STORE_LIMIT_BYTES]);
      expect(input).toMatchObject({ conversationId: ID, id: TURN_ID, seq: 1 });

      (appendAiTurn as any).mockResolvedValueOnce('out-of-order');
      const order = await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body);
      expect(order.status).toBe(409);
      expect(order.body).toEqual({ error: AI_TURN_OUT_OF_ORDER });

      (appendAiTurn as any).mockResolvedValueOnce('id-taken');
      expect((await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body)).status).toBe(409);
      (appendAiTurn as any).mockResolvedValueOnce('no-conversation');
      expect((await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body)).status).toBe(404);
      (appendAiTurn as any).mockResolvedValueOnce('full');
      expect((await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body)).status).toBe(413);
    });

    it('POST turn sent again after its answer was lost: 200 with the stored turn', async () => {
      (appendAiTurn as any).mockResolvedValueOnce({ row: { id: TURN_ID, conversationId: ID, seq: 1, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 }, repeated: true });
      const res = await request(app).post(`/api/ai/conversations/${ID}/turns`).send({ id: TURN_ID, seq: 1, ciphertext: CIPHER, iv: IV });
      expect(res.status).toBe(200);
      expect(res.body.row).toEqual({ id: TURN_ID, conversationId: ID, seq: 1, ciphertext: CIPHER, iv: IV, createdAt: T0.toISOString() });
    });

    it('POST turn refuses an oversized turn, seq 0 and a missing id before the database', async () => {
      const base = { id: TURN_ID, seq: 1, ciphertext: CIPHER, iv: IV };
      for (const body of [{ ...base, ciphertext: 'A'.repeat(AI_SEALED_MAX.turns + 4) }, { ...base, seq: 0 }, { ...base, id: undefined }, { ...base, seq: 2 ** 31 }]) {
        expect((await request(app).post(`/api/ai/conversations/${ID}/turns`).send(body)).status).toBe(400);
      }
      expect(appendAiTurn).not.toHaveBeenCalled();
    });

    it('a body past the route limit is refused by the parser (413)', async () => {
      const res = await request(app).post(`/api/ai/conversations/${ID}/turns`)
        .set('Content-Type', 'application/json').send(JSON.stringify({ id: TURN_ID, seq: 1, ciphertext: 'A'.repeat(AI_BODY_LIMIT_BYTES), iv: IV }));
      expect(res.status).toBe(413);
      expect(appendAiTurn).not.toHaveBeenCalled();
    });

    it('a turn at its sealed maximum fits the body limit', async () => {
      (appendAiTurn as any).mockResolvedValueOnce({ row: { id: TURN_ID, conversationId: ID, seq: 1, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 } });
      const res = await request(app).post(`/api/ai/conversations/${ID}/turns`).send({ id: TURN_ID, seq: 1, ciphertext: 'A'.repeat(AI_SEALED_MAX.turns), iv: IV });
      expect(res.status).toBe(201);
    });

    describe('POST exchange (a chat turn in one request)', () => {
      const REPLY_ID = '8b1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
      const turnRow = (id: string, seq: number) => ({ id, conversationId: ID, seq, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 });
      const exchange = {
        turns: [{ id: TURN_ID, seq: 5, ciphertext: CIPHER, iv: IV }, { id: REPLY_ID, seq: 6, ciphertext: CIPHER, iv: IV }],
        conversation: { ...convBody, version: 3 },
      };
      const post = (body: unknown = exchange) => request(app).post(`/api/ai/conversations/${ID}/exchange`).send(body as object);

      it('appends the message and the reply in order, then saves the conversation', async () => {
        (appendAiTurn as any).mockResolvedValueOnce({ row: turnRow(TURN_ID, 5) }).mockResolvedValueOnce({ row: turnRow(REPLY_ID, 6) });
        (putAiRecord as any).mockResolvedValue({ row: storedMemory({ version: 3 }) });
        const res = await post();
        expect(res.status).toBe(200);
        expect(res.body.turns.map((t: { seq: number }) => t.seq)).toEqual([5, 6]);
        expect(res.body.conversation.row).toMatchObject({ id: ID, version: 3 });
        expect((appendAiTurn as any).mock.calls.map((c: any[]) => [c[1].id, c[1].seq])).toEqual([[TURN_ID, 5], [REPLY_ID, 6]]);
        expect((appendAiTurn as any).mock.calls[0][2]).toBe(AI_STORE_LIMIT_BYTES);
        const [, table, input] = (putAiRecord as any).mock.calls[0];
        expect([table, input.id, input.version]).toEqual(['conversations', ID, 3]);
        expect(input.readable).toContainEqual({ column: 'summarized_through_seq', value: 4, cast: 'int' });
        // The conversation is saved only after both turns
        expect((appendAiTurn as any).mock.invocationCallOrder[1]).toBeLessThan((putAiRecord as any).mock.invocationCallOrder[0]);
      });

      it('stops at the first turn refused, answered as the turn route would, with the turns saved before it', async () => {
        (appendAiTurn as any).mockResolvedValueOnce({ row: turnRow(TURN_ID, 5) }).mockResolvedValueOnce('out-of-order');
        const res = await post();
        expect(res.status).toBe(409);
        expect(res.body.error).toBe(AI_TURN_OUT_OF_ORDER);
        expect(res.body.savedTurns.map((t: { seq: number }) => t.seq)).toEqual([5]);
        expect(putAiRecord).not.toHaveBeenCalled();
        (appendAiTurn as any).mockResolvedValueOnce('full');
        expect((await post()).status).toBe(413);
      });

      it('a conversation refused after the turns: 200, the turns standing, with conversationError', async () => {
        (appendAiTurn as any).mockResolvedValueOnce({ row: turnRow(TURN_ID, 5) }).mockResolvedValueOnce({ row: turnRow(REPLY_ID, 6) });
        (putAiRecord as any).mockResolvedValue('conflict');
        const res = await post();
        expect(res.status).toBe(200);
        expect(res.body.turns).toHaveLength(2);
        expect(res.body.conversationError).toEqual({ status: 409, error: AI_VERSION_CONFLICT });
      });

      it('refuses before the database: no turns, three turns, a bad turn, a conversation without its fields', async () => {
        for (const body of [
          { ...exchange, turns: [] },
          { ...exchange, turns: [...exchange.turns, exchange.turns[0]] },
          { ...exchange, turns: [{ ...exchange.turns[0], seq: 0 }] },
          { ...exchange, conversation: putBody(3) },
        ]) expect((await post(body)).status).toBe(400);
        expect(appendAiTurn).not.toHaveBeenCalled();
        expect(putAiRecord).not.toHaveBeenCalled();
      });

      it('two turns at their sealed maximum and the conversation fit the body limit', async () => {
        (appendAiTurn as any).mockResolvedValue({ row: turnRow(TURN_ID, 5) });
        (putAiRecord as any).mockResolvedValue({ row: storedMemory() });
        const big = 'A'.repeat(AI_SEALED_MAX.turns);
        const res = await post({ ...exchange, turns: exchange.turns.map(t => ({ ...t, ciphertext: big })) });
        expect(res.status).toBe(200);
      });
    });

    it('a turn is never deleted or patched; the one change is its sealed value, replaced in place', async () => {
      for (const method of ['patch', 'delete'] as const) {
        const res = await request(app)[method](`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send({ seq: 1, ciphertext: CIPHER, iv: IV });
        expect(res.status).toBe(404);
      }
      expect(appendAiTurn).not.toHaveBeenCalled();
      expect(resealAiTurn).not.toHaveBeenCalled();
    });

    it('PUT turn (sealed again): the id and conversation from the path, the seq from the body, under the store cap', async () => {
      (resealAiTurn as any).mockResolvedValueOnce({ row: { id: TURN_ID, conversationId: ID, seq: 2, ciphertext: CIPHER_BYTES, iv: IV_BYTES, createdAt: T0 } });
      const ok = await request(app).put(`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send({ seq: 2, ciphertext: CIPHER, iv: IV });
      expect(ok.status).toBe(200);
      expect(ok.body.row).toEqual({ id: TURN_ID, conversationId: ID, seq: 2, ciphertext: CIPHER, iv: IV, createdAt: T0.toISOString() });
      const [schema, input, cap] = (resealAiTurn as any).mock.calls[0];
      expect([schema, cap]).toEqual([SCHEMA, AI_STORE_LIMIT_BYTES]);
      expect(input).toEqual({ conversationId: ID, id: TURN_ID, seq: 2, ciphertext: CIPHER_BYTES, iv: IV_BYTES });

      // No such turn at that id, conversation and seq: nothing is made (404); a full store is 413
      (resealAiTurn as any).mockResolvedValueOnce('not-found');
      const missing = await request(app).put(`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send({ seq: 2, ciphertext: CIPHER, iv: IV });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ error: 'Turn not found' });
      (resealAiTurn as any).mockResolvedValueOnce('full');
      expect((await request(app).put(`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send({ seq: 2, ciphertext: CIPHER, iv: IV })).status).toBe(413);
    });

    it('PUT turn refuses before the database: oversized, seq 0, a missing seq, bad ids', async () => {
      const base = { seq: 1, ciphertext: CIPHER, iv: IV };
      for (const body of [{ ...base, ciphertext: 'A'.repeat(AI_SEALED_MAX.turns + 4) }, { ...base, seq: 0 }, { ...base, seq: undefined }, { ...base, seq: 2 ** 31 }, { ...base, iv: 'short' }]) {
        expect((await request(app).put(`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send(body)).status).toBe(400);
      }
      expect((await request(app).put(`/api/ai/conversations/${ID}/turns/42`).send(base)).status).toBe(400);
      expect((await request(app).put(`/api/ai/conversations/42/turns/${TURN_ID}`).send(base)).status).toBe(400);
      expect(resealAiTurn).not.toHaveBeenCalled();
    });

    it('PUT turn is refused to the Chronicles AI app’s session, whatever its allowlist says', async () => {
      const assistantApp = express();
      assistantApp.use((req, _res, next) => { req.auth = { ...TEST_AUTH, assistant: true } as typeof req.auth; next(); });
      assistantApp.use('/api/ai', express.json({ limit: AI_BODY_LIMIT_BYTES, inflate: false }), aiRouter);
      const res = await request(assistantApp).put(`/api/ai/conversations/${ID}/turns/${TURN_ID}`).send({ seq: 1, ciphertext: CIPHER, iv: IV });
      expect(res.status).toBe(403);
      expect(resealAiTurn).not.toHaveBeenCalled();
    });
  });

  describe('the user summary', () => {
    it('GET answers { row: null } before the first one', async () => {
      (getAiUserSummary as any).mockResolvedValue(null);
      expect((await request(app).get('/api/ai/user-summary')).body).toEqual({ row: null });
    });

    it('PUT saves it under the fixed id with its compiled time', async () => {
      (putAiRecord as any).mockResolvedValue({ row: storedMemory({ id: '00000000-0000-0000-0000-000000000000', compiledAt: T0 }) });
      const res = await request(app).put('/api/ai/user-summary').send({ ...putBody(), compiledAt: T0.toISOString() });
      expect(res.status).toBe(200);
      expect(res.body.row.compiledAt).toBe(T0.toISOString());
      const [, table, input] = (putAiRecord as any).mock.calls[0];
      expect(table).toBe('userSummary');
      expect(input.id).toBe('00000000-0000-0000-0000-000000000000');
      expect(input.readable).toEqual([{ column: 'compiled_at', value: T0.toISOString(), cast: 'timestamptz' }]);
    });

    it('PUT without compiledAt, or past its sealed maximum, is refused', async () => {
      expect((await request(app).put('/api/ai/user-summary').send(putBody())).status).toBe(400);
      expect((await request(app).put('/api/ai/user-summary').send({ ...putBody(), compiledAt: T0.toISOString(), ciphertext: 'A'.repeat(AI_SEALED_MAX.userSummary + 4) })).status).toBe(400);
      expect(putAiRecord).not.toHaveBeenCalled();
    });
  });

  describe('errors', () => {
    let logged: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { logged.mockRestore(); });

    it('a table gone (the store dropped on another instance) answers AI_STORE_NOT_ENABLED', async () => {
      (putAiRecord as any).mockRejectedValue(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
      const res = await request(app).put(`/api/ai/memories/${ID}`).send(putBody());
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
      expect(logged).not.toHaveBeenCalled();
    });

    it('any other failure is a 500 that logs neither the body nor the error’s message', async () => {
      const secret = 'value-from-the-statement';
      (putAiRecord as any).mockRejectedValue(Object.assign(new Error(`failed near ${secret} ${CIPHER}`), { code: 'P2010', meta: { code: '23514' } }));
      const res = await request(app).put(`/api/ai/memories/${ID}`).send(putBody());
      expect(res.status).toBe(500);
      const text = JSON.stringify(logged.mock.calls);
      expect(text).toContain('P2010');
      expect(text).not.toContain(secret);
      expect(text).not.toContain(CIPHER);
      expect(JSON.stringify(res.body)).not.toContain(secret);
    });
  });
});
