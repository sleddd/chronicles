/**
 * The assistant's AI store end to end — routes/ai.ts on db/aiStoreQueries.ts —
 * against a real Postgres: the version rule, turn order, tombstones, the cap
 * and the tables made and dropped are SQL, which the route tests only see mocked.
 *
 * Skipped unless TEST_DATABASE_URL names a database on this machine (see
 * assistantHistory.db.test.ts). It makes three schemas of its own and drops them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { AI_SEALED_MAX, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_VERSION_CONFLICT } from '@chronicles/shared';

const url = process.env.TEST_DATABASE_URL ?? '';
const local = /^postgres(ql)?:\/\/[^@/]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);

vi.hoisted(() => {
  const test = process.env.TEST_DATABASE_URL ?? '';
  if (/^postgres(ql)?:\/\/[^@/]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(test)) {
    process.env.DATABASE_URL = test;
    delete process.env.SHARD_DATABASE_URLS;
  }
});
vi.mock('../../middleware/rateLimiter.js', () => ({
  aiStoreSwitchLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const suffix = () => Math.random().toString(16).slice(2, 8).padEnd(6, '0');
const A = `usr_7_${suffix()}`;
const B = `usr_7_${suffix()}`;
const C = `usr_7_${suffix()}`;
const ACCOUNT_IDS: Record<string, number> = { [A]: 9_100_001, [B]: 9_100_002, [C]: 9_100_003 };

const uuid = () => crypto.randomUUID();
/** A sealed value as the device sends it: random bytes, base64. */
const sealed = (bytes = 64) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');
const IV = () => Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64');

describe.skipIf(!local)('AI store (real Postgres)', () => {
  type Store = typeof import('../../db/aiStoreQueries.js');
  type Queries = typeof import('../../db/tenantQueries.js');
  let store: Store;
  let q: Queries;
  let db: { $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number>; $queryRawUnsafe: <T>(sql: string, ...v: unknown[]) => Promise<T>; $disconnect: () => Promise<void> };
  let app: express.Express;
  let journalEntryId: number;
  let journalBefore: { content: string; count: number; settings: number };

  const as = (schema: string) => ({
    get: (path: string) => request(app).get(path).set('x-test-schema', schema),
    put: (path: string, body: object) => request(app).put(path).set('x-test-schema', schema).send(body),
    post: (path: string, body?: object) => { const r = request(app).post(path).set('x-test-schema', schema); return body ? r.send(body) : r; },
    delete: (path: string, body?: object) => { const r = request(app).delete(path).set('x-test-schema', schema); return body ? r.send(body) : r; },
  });
  const aiTables = async (schema: string) => (await db.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind = 'r' AND c.relname = ANY($2::text[]) ORDER BY c.relname`, schema, [...store.AI_STORE_TABLES])).map(r => r.relname);
  const journal = async (schema: string) => {
    const [row] = await db.$queryRawUnsafe<{ content: Buffer }[]>(`SELECT content_encrypted AS content FROM ${schema}.posts WHERE id = $1`, journalEntryId);
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM ${schema}.posts`);
    const [{ s }] = await db.$queryRawUnsafe<{ s: bigint }[]>(`SELECT COUNT(*) AS s FROM ${schema}.settings`);
    return { content: Buffer.from(row.content).toString('base64'), count: Number(n), settings: Number(s) };
  };
  const conversationBody = (version = 1, over: Record<string, unknown> = {}) => ({
    ciphertext: sealed(), iv: IV(), version, startedAt: '2026-12-19T09:00:00.000Z', endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null, ...over,
  });
  const turnBody = (seq: number, id = uuid()) => ({ id, seq, ciphertext: sealed(200), iv: IV() });

  beforeAll(async () => {
    store = await import('../../db/aiStoreQueries.js');
    q = await import('../../db/tenantQueries.js');
    const { prisma } = await import('../../db/prisma.js');
    const { generateTenantSchemaStatements } = await import('../../db/schemaManager.js');
    const { default: aiRouter, AI_BODY_LIMIT_BYTES } = await import('../../routes/ai.js');
    db = prisma as unknown as typeof db;
    await q.ensurePostSyncFunction(db);
    for (const schema of [A, B, C]) {
      for (const sql of generateTenantSchemaStatements(schema)) await db.$executeRawUnsafe(sql);
    }
    // A journal entry and a setting in A, to show the AI store never touches them
    const [id] = await q.reservePostIds(A, 1);
    journalEntryId = id;
    await q.createPostCapped(A, { id, contentEncrypted: Buffer.from('journal-cipher'), contentIv: Buffer.alloc(12, 1), metadataEncrypted: Buffer.from('meta'), metadataIv: Buffer.alloc(12, 2) }, 100, 1e9);
    await q.upsertSetting(A, 'timezone', 'Europe/London');
    journalBefore = await journal(A);

    app = express();
    app.use((req, _res, next) => {
      const schema = String(req.headers['x-test-schema']);
      req.auth = { accountId: ACCOUNT_IDS[schema], tenantSchemaName: schema, sessionId: 1, selector: 'aabbccddee11' };
      next();
    });
    app.use('/api/ai', express.json({ limit: AI_BODY_LIMIT_BYTES, inflate: false }), aiRouter);
  });

  afterAll(async () => {
    if (!db) return;
    for (const schema of [A, B, C]) await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.$disconnect();
  });

  // State shared by the tests below, in order
  const memoryId = uuid();
  const letterId = uuid();
  const conversationId = uuid();
  let memoryCipher = '';

  it('an account that never turned Extended on has no AI tables, and every AI route answers AI_STORE_NOT_ENABLED', async () => {
    expect(await aiTables(A)).toEqual([]);
    expect((await as(A).get('/api/ai/enable')).body).toEqual({ enabled: false });
    const routes: [keyof ReturnType<typeof as>, string, object?][] = [
      ['get', '/api/ai/memories'], ['put', `/api/ai/memories/${memoryId}`, { ciphertext: sealed(), iv: IV(), version: 1 }], ['delete', `/api/ai/memories/${memoryId}`],
      ['get', '/api/ai/letters'], ['put', `/api/ai/letters/${letterId}`, { ciphertext: sealed(), iv: IV(), version: 1 }], ['delete', `/api/ai/letters/${letterId}`],
      ['get', '/api/ai/conversations'], ['put', `/api/ai/conversations/${conversationId}`, conversationBody()], ['delete', `/api/ai/conversations/${conversationId}`],
      ['get', `/api/ai/conversations/${conversationId}/turns`], ['post', `/api/ai/conversations/${conversationId}/turns`, turnBody(1)],
      ['get', '/api/ai/user-summary'], ['put', '/api/ai/user-summary', { ciphertext: sealed(), iv: IV(), version: 1, compiledAt: '2026-12-19T09:00:00.000Z' }],
    ];
    for (const [method, path, body] of routes) {
      const res = await (as(A)[method] as (p: string, b?: object) => request.Test)(path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
    }
    // Asking made nothing
    expect(await aiTables(A)).toEqual([]);
  });

  it('enable makes the five tables, idempotently, for that account only', async () => {
    expect((await as(A).post('/api/ai/enable')).body).toEqual({ enabled: true });
    expect((await as(A).post('/api/ai/enable')).body).toEqual({ enabled: true });
    expect(await aiTables(A)).toEqual(['ai_conversations', 'ai_letters', 'ai_memories', 'ai_turns', 'ai_user_summary']);
    expect((await as(A).get('/api/ai/enable')).body).toEqual({ enabled: true });
    expect(await aiTables(B)).toEqual([]);
    expect((await as(B).get('/api/ai/memories')).status).toBe(404);
  });

  it('a memory is stored and returned as ciphertext exactly as sent', async () => {
    memoryCipher = sealed(500);
    const iv = IV();
    const put = await as(A).put(`/api/ai/memories/${memoryId}`, { ciphertext: memoryCipher, iv, version: 1 });
    expect(put.status).toBe(200);
    expect(put.body.row).toMatchObject({ id: memoryId, ciphertext: memoryCipher, iv, version: 1, deletedAt: null });
    expect(put.body.row.createdAt).toBe(put.body.row.updatedAt);
    const list = await as(A).get('/api/ai/memories');
    expect(list.body.rows).toEqual([put.body.row]);
    expect(list.body.more).toBe(false);
    // In the table: the bytes the base64 stands for, nothing else readable
    const [raw] = await db.$queryRawUnsafe<{ ciphertext: Buffer }[]>(`SELECT ciphertext FROM ${A}.ai_memories WHERE id = $1`, memoryId);
    expect(Buffer.from(raw.ciphertext).toString('base64')).toBe(memoryCipher);
  });

  it('a stale or replayed PUT is a version conflict; only stored + 1 is taken', async () => {
    const conflict = async (version: number, id = memoryId) => {
      const res = await as(A).put(`/api/ai/memories/${id}`, { ciphertext: sealed(), iv: IV(), version });
      expect(res.status, `version ${version}`).toBe(409);
      expect(res.body).toEqual({ error: AI_VERSION_CONFLICT });
    };
    await conflict(1); // replaying the create
    await conflict(3); // skipping one
    const v2 = await as(A).put(`/api/ai/memories/${memoryId}`, { ciphertext: sealed(), iv: IV(), version: 2 });
    expect(v2.status).toBe(200);
    expect(v2.body.row.version).toBe(2);
    expect(new Date(v2.body.row.updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(v2.body.row.createdAt).getTime());
    await conflict(2); // replaying the update
    await conflict(2, uuid()); // a new record must start at 1
    // What a refused write sent is nowhere
    const list = await as(A).get('/api/ai/memories');
    expect(list.body.rows).toHaveLength(1);
    expect(list.body.rows[0].ciphertext).toBe(v2.body.row.ciphertext);
  });

  it('a deleted memory is a tombstone, listed to devices asking since before it', async () => {
    const before = (await as(A).get('/api/ai/memories')).body.rows[0];
    const del = await as(A).delete(`/api/ai/memories/${memoryId}`);
    expect(del.status).toBe(200);
    expect(del.body.row).toMatchObject({ id: memoryId, ciphertext: null, iv: null, version: 3 });
    expect(del.body.row.deletedAt).toBe(del.body.row.updatedAt);
    const since = await as(A).get(`/api/ai/memories?since=${encodeURIComponent(before.updatedAt)}`);
    expect(since.body.rows).toEqual([del.body.row]);
    const after = await as(A).get(`/api/ai/memories?since=${encodeURIComponent(del.body.row.updatedAt)}`);
    expect(after.body.rows).toEqual([]);
    // Deleting it again changes nothing
    const again = await as(A).delete(`/api/ai/memories/${memoryId}`);
    expect(again.body.row).toEqual(del.body.row);
    expect((await as(A).delete(`/api/ai/memories/${uuid()}`)).status).toBe(404);
    // A write with the next version brings it back
    const back = await as(A).put(`/api/ai/memories/${memoryId}`, { ciphertext: memoryCipher, iv: IV(), version: 4 });
    expect(back.body.row).toMatchObject({ version: 4, ciphertext: memoryCipher, deletedAt: null });
  });

  it('letters follow the same rules', async () => {
    const body = { ciphertext: sealed(2000), iv: IV(), version: 1 };
    const put = await as(A).put(`/api/ai/letters/${letterId}`, body);
    expect(put.body.row).toMatchObject({ id: letterId, ciphertext: body.ciphertext, version: 1 });
    expect((await as(A).put(`/api/ai/letters/${letterId}`, body)).status).toBe(409);
    const del = await as(A).delete(`/api/ai/letters/${letterId}`);
    expect(del.body.row).toMatchObject({ ciphertext: null, version: 2 });
    expect((await as(A).get('/api/ai/letters')).body.rows).toEqual([del.body.row]);
    // Letters and memories are apart
    expect((await as(A).get('/api/ai/memories')).body.rows.map((r: { id: string }) => r.id)).toEqual([memoryId]);
  });

  it('turns are append-only, each seq exactly one past the last, and set the conversation’s last turn time', async () => {
    const conv = await as(A).put(`/api/ai/conversations/${conversationId}`, conversationBody());
    expect(conv.status).toBe(200);
    expect(conv.body.row).toMatchObject({ id: conversationId, version: 1, startedAt: '2026-12-19T09:00:00.000Z', endedAt: null, lastTurnAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null });

    const skip = await as(A).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(2));
    expect(skip.status).toBe(409);
    expect(skip.body).toEqual({ error: AI_TURN_OUT_OF_ORDER });

    const first = turnBody(1);
    const t1 = await as(A).post(`/api/ai/conversations/${conversationId}/turns`, first);
    expect(t1.status).toBe(201);
    expect(t1.body.row).toEqual({ id: first.id, conversationId, seq: 1, ciphertext: first.ciphertext, iv: first.iv, createdAt: expect.any(String) });
    // The same seq again (a replay, under a new id) is out of order; the same id again is taken
    expect((await as(A).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(1))).body).toEqual({ error: AI_TURN_OUT_OF_ORDER });
    expect((await as(A).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(2, first.id))).status).toBe(409);

    const t2 = await as(A).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(2));
    expect(t2.status).toBe(201);
    const t3 = await as(A).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(3));
    const listed = (await as(A).get('/api/ai/conversations')).body.rows[0];
    expect(listed.lastTurnAt).toBe(t3.body.row.createdAt);
    expect(listed.version).toBe(1);

    const all = await as(A).get(`/api/ai/conversations/${conversationId}/turns`);
    expect(all.body.rows.map((r: { seq: number }) => r.seq)).toEqual([1, 2, 3]);
    expect(all.body.rows[0].ciphertext).toBe(first.ciphertext);
    expect(all.body.more).toBe(false);
    const page = await as(A).get(`/api/ai/conversations/${conversationId}/turns?afterSeq=1&limit=1`);
    expect(page.body.rows.map((r: { seq: number }) => r.seq)).toEqual([2]);
    expect(page.body.more).toBe(true);

    // Recap saved with the next version; the server keeps last_turn_at, not the device
    const recap = await as(A).put(`/api/ai/conversations/${conversationId}`, conversationBody(2, { summarizedThroughSeq: 3, summaryUpdatedAt: '2026-12-19T09:40:00.000Z' }));
    expect(recap.body.row).toMatchObject({ version: 2, summarizedThroughSeq: 3, summaryUpdatedAt: '2026-12-19T09:40:00.000Z', lastTurnAt: t3.body.row.createdAt });
    expect((await as(A).put(`/api/ai/conversations/${conversationId}`, conversationBody(2))).status).toBe(409);

    expect((await as(A).post(`/api/ai/conversations/${uuid()}/turns`, turnBody(1))).status).toBe(404);
    expect((await as(A).get(`/api/ai/conversations/${uuid()}/turns`)).status).toBe(404);
  });

  it('turns pages are held to a byte cap, never splitting the order', async () => {
    const page = await store.listAiTurns(A, conversationId, 0, { limit: 100, maxBytes: 250 });
    expect(page!.rows.map(r => r.seq)).toEqual([1]);
    expect(page!.more).toBe(true);
  });

  it('deleting a conversation deletes its turns', async () => {
    const other = uuid();
    await as(A).put(`/api/ai/conversations/${other}`, conversationBody());
    await as(A).post(`/api/ai/conversations/${other}/turns`, turnBody(1));
    const del = await as(A).delete(`/api/ai/conversations/${other}`);
    expect(del.body).toEqual({ deleted: true });
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM ${A}.ai_turns WHERE conversation_id = $1`, other);
    expect(Number(n)).toBe(0);
    expect((await as(A).get(`/api/ai/conversations/${other}/turns`)).status).toBe(404);
    expect((await as(A).delete(`/api/ai/conversations/${other}`)).status).toBe(404);
    // The other conversation keeps its turns
    expect((await as(A).get(`/api/ai/conversations/${conversationId}/turns`)).body.rows).toHaveLength(3);
  });

  it('the user summary: one row under the fixed id, same version rule', async () => {
    expect((await as(A).get('/api/ai/user-summary')).body).toEqual({ row: null });
    const body = { ciphertext: sealed(3000), iv: IV(), version: 1, compiledAt: '2026-12-19T06:00:00.000Z' };
    const put = await as(A).put('/api/ai/user-summary', body);
    expect(put.body.row).toMatchObject({ id: store.AI_USER_SUMMARY_ID, ciphertext: body.ciphertext, version: 1, compiledAt: body.compiledAt });
    expect((await as(A).put('/api/ai/user-summary', body)).status).toBe(409);
    const v2 = await as(A).put('/api/ai/user-summary', { ...body, version: 2, compiledAt: '2026-12-20T06:00:00.000Z' });
    expect(v2.body.row).toMatchObject({ version: 2, compiledAt: '2026-12-20T06:00:00.000Z' });
    expect((await as(A).get('/api/ai/user-summary')).body.row).toEqual(v2.body.row);
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM ${A}.ai_user_summary`);
    expect(Number(n)).toBe(1);
  });

  it('one account cannot read or change another’s rows', async () => {
    await as(B).post('/api/ai/enable');
    expect((await as(B).get('/api/ai/memories')).body.rows).toEqual([]);
    expect((await as(B).get('/api/ai/letters')).body.rows).toEqual([]);
    expect((await as(B).get('/api/ai/conversations')).body.rows).toEqual([]);
    expect((await as(B).get('/api/ai/user-summary')).body.row).toBeNull();
    expect((await as(B).get(`/api/ai/conversations/${conversationId}/turns`)).status).toBe(404);
    expect((await as(B).post(`/api/ai/conversations/${conversationId}/turns`, turnBody(4))).status).toBe(404);
    expect((await as(B).delete(`/api/ai/memories/${memoryId}`)).status).toBe(404);
    expect((await as(B).delete(`/api/ai/conversations/${conversationId}`)).status).toBe(404);
    // A's next version is a conflict in B (nothing there); B's own create under the same id stays in B
    expect((await as(B).put(`/api/ai/memories/${memoryId}`, { ciphertext: sealed(), iv: IV(), version: 5 })).status).toBe(409);
    const own = await as(B).put(`/api/ai/memories/${memoryId}`, { ciphertext: sealed(), iv: IV(), version: 1 });
    expect(own.status).toBe(200);
    const aMemory = (await as(A).get('/api/ai/memories')).body.rows[0];
    expect(aMemory).toMatchObject({ version: 4, ciphertext: memoryCipher });
    expect((await as(A).get(`/api/ai/conversations/${conversationId}/turns`)).body.rows).toHaveLength(3);
  });

  it('oversized ciphertext is refused and nothing is stored', async () => {
    const id = uuid();
    const big = await as(A).put(`/api/ai/memories/${id}`, { ciphertext: 'A'.repeat(AI_SEALED_MAX.memories + 4), iv: IV(), version: 1 });
    expect(big.status).toBe(400);
    const bigTurn = await as(A).post(`/api/ai/conversations/${conversationId}/turns`, { id: uuid(), seq: 4, ciphertext: 'A'.repeat(AI_SEALED_MAX.turns + 4), iv: IV() });
    expect(bigTurn.status).toBe(400);
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM ${A}.ai_memories WHERE id = $1`, id);
    expect(Number(n)).toBe(0);
  });

  it('the store’s storage cap: a write that would pass it is refused, counting every table and leaving out the row replaced', async () => {
    const used = await store.aiStoreBytes(A);
    const bytes = (n: number) => Buffer.alloc(n, 7);
    const id = uuid();
    // 1000 bytes + 512 overhead don't fit 1000 bytes of room
    expect(await store.putAiRecord(A, 'memories', { id, ciphertext: bytes(1000), iv: Buffer.alloc(12), version: 1 }, used + 1000)).toBe('full');
    const ok = await store.putAiRecord(A, 'memories', { id, ciphertext: bytes(1000), iv: Buffer.alloc(12), version: 1 }, used + 1512);
    expect(ok).toMatchObject({ row: { id, version: 1 } });
    // Replacing it with the same size fits the same cap: its old size isn't counted twice
    expect(await store.putAiRecord(A, 'memories', { id, ciphertext: bytes(1000), iv: Buffer.alloc(12), version: 2 }, used + 1512)).toMatchObject({ row: { version: 2 } });
    // A version conflict is still a conflict when the store is full
    expect(await store.putAiRecord(A, 'memories', { id, ciphertext: bytes(1000), iv: Buffer.alloc(12), version: 9 }, used + 1512)).toBe('conflict');
    // Turns count too
    const full = await store.appendAiTurn(A, { conversationId, id: uuid(), seq: 4, ciphertext: bytes(100), iv: Buffer.alloc(12) }, used + 1512);
    expect(full).toBe('full');
    expect(await store.aiStoreBytes(A)).toBe(used + 1512);
  });

  it('lists page by bytes and never skip a row asking again with the last updatedAt', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = uuid();
      ids.push(id);
      await as(A).put(`/api/ai/letters/${id}`, { ciphertext: sealed(300), iv: IV(), version: 1 });
    }
    const everything = (await as(A).get('/api/ai/letters')).body.rows.map((r: { id: string }) => r.id);
    const seen: string[] = [];
    let since: string | null = null;
    for (let pages = 0; pages < 20; pages++) {
      const page = await store.listAiRecords(A, 'letters', since, { maxBytes: 700, maxRows: 5000 });
      seen.push(...page.rows.map(r => r.id));
      if (!page.more) break;
      since = (page.rows[page.rows.length - 1].updatedAt as Date).toISOString();
    }
    expect(seen).toEqual(everything);
    expect(seen).toEqual(expect.arrayContaining(ids));
  });

  it('a store dropped elsewhere (another instance) is found missing and answered as not enabled', async () => {
    expect(await store.aiStoreTablesExist(B)).toBe(true); // remembered
    await db.$executeRawUnsafe(`DROP TABLE ${store.AI_STORE_TABLES.map(t => `${B}.${t}`).join(', ')}`);
    const res = await as(B).get('/api/ai/memories');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: AI_STORE_NOT_ENABLED });
    expect((await as(B).get('/api/ai/enable')).body).toEqual({ enabled: false });
    expect((await as(B).put(`/api/ai/memories/${uuid()}`, { ciphertext: sealed(), iv: IV(), version: 1 })).status).toBe(404);
  });

  it('turning Extended off: keep=true keeps everything, keep=false drops every AI table', async () => {
    const keep = await as(A).delete('/api/ai/enable', { keep: true });
    expect(keep.body).toEqual({ enabled: true });
    expect(await aiTables(A)).toHaveLength(5);
    expect((await as(A).get('/api/ai/memories')).body.rows.length).toBeGreaterThan(0);

    const drop = await as(A).delete('/api/ai/enable', { keep: false });
    expect(drop.body).toEqual({ enabled: false });
    expect(await aiTables(A)).toEqual([]);
    expect((await as(A).get('/api/ai/memories')).body).toEqual({ error: AI_STORE_NOT_ENABLED });
    expect((await as(A).get('/api/ai/enable')).body).toEqual({ enabled: false });
    // Dropping again is fine; turning it back on starts empty
    expect((await as(A).delete('/api/ai/enable', { keep: false })).body).toEqual({ enabled: false });
    await as(A).post('/api/ai/enable');
    expect((await as(A).get('/api/ai/memories')).body.rows).toEqual([]);
  });

  it('the journal is untouched by all of it', async () => {
    expect(await journal(A)).toEqual(journalBefore);
    const post = await q.getPost(A, journalEntryId);
    expect(Buffer.from(post!.contentEncrypted as Buffer).toString()).toBe('journal-cipher');
  });

  it('deleting the account’s schema removes its AI store', async () => {
    const { dropTenantSchema } = await import('../../db/schemaManager.js');
    await as(C).post('/api/ai/enable');
    await as(C).put(`/api/ai/memories/${uuid()}`, { ciphertext: sealed(), iv: IV(), version: 1 });
    expect(await aiTables(C)).toHaveLength(5);
    await dropTenantSchema(C, 1);
    expect(await aiTables(C)).toEqual([]);
    const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM pg_namespace WHERE nspname = $1`, C);
    expect(Number(n)).toBe(0);
    expect(await store.aiStoreTablesExist(C)).toBe(false);
  });
});
