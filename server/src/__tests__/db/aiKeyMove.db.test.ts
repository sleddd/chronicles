/**
 * What the move to the AI data key needs from the server, against a real
 * Postgres: a turn sealed again in place (PUT /api/ai/conversations/:id/turns/:turnId)
 * and the key's setting stored only once (PUT /api/settings with onlyIfAbsent).
 * Both are SQL under the account's lock, which the route tests only see mocked.
 *
 * Skipped unless TEST_DATABASE_URL names a database on this machine (see
 * assistantHistory.db.test.ts). It makes two schemas of its own and drops them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { AI_SEALED_MAX, AI_STORE_NOT_ENABLED, SETTING_EXISTS } from '@chronicles/shared';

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
const OWNER = `usr_8_${suffix()}`;
const NO_STORE = `usr_8_${suffix()}`;
const ACCOUNT_IDS: Record<string, number> = { [OWNER]: 9_200_001, [NO_STORE]: 9_200_002 };

const uuid = () => crypto.randomUUID();
const sealed = (bytes = 64) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');
const IV = () => Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64');
const sealedSetting = () => ({ ciphertext: sealed(80), iv: IV(), v: 2 });

describe.skipIf(!local)('The move to the AI data key (real Postgres)', () => {
  type Store = typeof import('../../db/aiStoreQueries.js');
  let store: Store;
  let db: { $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number>; $queryRawUnsafe: <T>(sql: string, ...v: unknown[]) => Promise<T>; $disconnect: () => Promise<void> };
  let app: express.Express;

  /** The person's own session, or (assistant) the Chronicles AI app's */
  const as = (schema: string, assistant = false) => {
    const headers = (r: request.Test) => r.set('x-test-schema', schema).set('x-test-assistant', assistant ? '1' : '0');
    return {
      get: (path: string) => headers(request(app).get(path)),
      put: (path: string, body: object) => headers(request(app).put(path)).send(body),
      post: (path: string, body?: object) => { const r = headers(request(app).post(path)); return body ? r.send(body) : r; },
      delete: (path: string, body?: object) => { const r = headers(request(app).delete(path)); return body ? r.send(body) : r; },
    };
  };
  const conversationBody = () => ({
    ciphertext: sealed(), iv: IV(), version: 1, startedAt: '2026-12-19T09:00:00.000Z', endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null,
  });
  const turnsOf = async (conversationId: string) => (await as(OWNER).get(`/api/ai/conversations/${conversationId}/turns`)).body.rows as
    { id: string; conversationId: string; seq: number; ciphertext: string; iv: string; createdAt: string }[];

  beforeAll(async () => {
    store = await import('../../db/aiStoreQueries.js');
    const q = await import('../../db/tenantQueries.js');
    const { prisma } = await import('../../db/prisma.js');
    const { generateTenantSchemaStatements } = await import('../../db/schemaManager.js');
    const { default: aiRouter, AI_BODY_LIMIT_BYTES } = await import('../../routes/ai.js');
    const { default: settingsRouter } = await import('../../routes/settings.js');
    db = prisma as unknown as typeof db;
    await q.ensurePostSyncFunction(db);
    for (const schema of [OWNER, NO_STORE]) {
      for (const sql of generateTenantSchemaStatements(schema)) await db.$executeRawUnsafe(sql);
    }
    app = express();
    app.use((req, _res, next) => {
      const schema = String(req.headers['x-test-schema']);
      req.auth = {
        accountId: ACCOUNT_IDS[schema], tenantSchemaName: schema, sessionId: 1, selector: 'aabbccddee11',
        ...(req.headers['x-test-assistant'] === '1' ? { assistant: true } : {}),
      };
      next();
    });
    app.use('/api/ai', express.json({ limit: AI_BODY_LIMIT_BYTES, inflate: false }), aiRouter);
    app.use('/api/settings', express.json(), settingsRouter);
  });

  afterAll(async () => {
    if (!db) return;
    for (const schema of [OWNER, NO_STORE]) await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.$disconnect();
  });

  const conversationId = uuid();
  const otherConversationId = uuid();
  const turnIds = [uuid(), uuid(), uuid()];

  it('GET /enable says whether the store exists, switched on or off', async () => {
    expect((await as(NO_STORE).get('/api/ai/enable')).body).toEqual({ enabled: false, exists: false });
    await as(OWNER).post('/api/ai/enable');
    expect((await as(OWNER).get('/api/ai/enable')).body).toEqual({ enabled: true, exists: true });
    await as(OWNER).put(`/api/ai/conversations/${conversationId}`, conversationBody());
    await as(OWNER).put(`/api/ai/conversations/${otherConversationId}`, conversationBody());
    for (const [index, id] of turnIds.entries()) {
      expect((await as(OWNER).post(`/api/ai/conversations/${conversationId}/turns`, { id, seq: index + 1, ciphertext: sealed(200), iv: IV() })).status).toBe(201);
    }
    await as(OWNER).post(`/api/ai/conversations/${otherConversationId}/turns`, { id: uuid(), seq: 1, ciphertext: sealed(200), iv: IV() });
  });

  it('the person’s session replaces an existing turn’s sealed value in place: same id, conversation, seq and time', async () => {
    const before = await turnsOf(conversationId);
    const [conversationBefore] = (await as(OWNER).get('/api/ai/conversations')).body.rows.filter((row: { id: string }) => row.id === conversationId);
    const body = { seq: 2, ciphertext: sealed(210), iv: IV() };
    const res = await as(OWNER).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[1]}`, body);
    expect(res.status).toBe(200);
    expect(res.body.row).toEqual({ id: turnIds[1], conversationId, seq: 2, ciphertext: body.ciphertext, iv: body.iv, createdAt: before[1].createdAt });
    const after = await turnsOf(conversationId);
    expect(after.map(turn => turn.seq)).toEqual([1, 2, 3]);
    expect(after[1]).toEqual(res.body.row);
    // Every other turn, and the conversation's own row, as they were
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
    const [conversationAfter] = (await as(OWNER).get('/api/ai/conversations')).body.rows.filter((row: { id: string }) => row.id === conversationId);
    expect(conversationAfter).toEqual(conversationBefore);
  });

  it('it never makes a turn: an id that isn’t there, or the next seq, is 404 and nothing is stored', async () => {
    const unknownId = await as(OWNER).put(`/api/ai/conversations/${conversationId}/turns/${uuid()}`, { seq: 4, ciphertext: sealed(), iv: IV() });
    expect(unknownId.status).toBe(404);
    expect(unknownId.body).toEqual({ error: 'Turn not found' });
    expect((await as(OWNER).put(`/api/ai/conversations/${uuid()}/turns/${uuid()}`, { seq: 1, ciphertext: sealed(), iv: IV() })).status).toBe(404);
    expect((await turnsOf(conversationId)).map(turn => turn.seq)).toEqual([1, 2, 3]);
    const [{ count }] = await db.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM ${OWNER}.ai_turns`);
    expect(Number(count)).toBe(4);
  });

  it('it can’t move a turn: another seq, or another conversation, is 404 and the turn stays as it was', async () => {
    const before = await turnsOf(conversationId);
    const otherSeq = await as(OWNER).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[0]}`, { seq: 3, ciphertext: sealed(), iv: IV() });
    expect(otherSeq.status).toBe(404);
    const otherConversation = await as(OWNER).put(`/api/ai/conversations/${otherConversationId}/turns/${turnIds[0]}`, { seq: 1, ciphertext: sealed(), iv: IV() });
    expect(otherConversation.status).toBe(404);
    expect(await turnsOf(conversationId)).toEqual(before);
    expect((await turnsOf(otherConversationId)).map(turn => turn.seq)).toEqual([1]);
  });

  it('the Chronicles AI app’s session is refused, and nothing changes', async () => {
    const before = await turnsOf(conversationId);
    const res = await as(OWNER, true).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[0]}`, { seq: 1, ciphertext: sealed(), iv: IV() });
    expect(res.status).toBe(403);
    expect(await turnsOf(conversationId)).toEqual(before);
    // (It may still append turns as before)
    expect((await as(OWNER, true).get(`/api/ai/conversations/${conversationId}/turns`)).status).toBe(200);
  });

  it('size: a sealed value past a turn’s maximum is refused; past the store’s cap only when it grows the store', async () => {
    const before = await turnsOf(conversationId);
    const big = await as(OWNER).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[0]}`, { seq: 1, ciphertext: 'A'.repeat(AI_SEALED_MAX.turns + 4), iv: IV() });
    expect(big.status).toBe(400);
    expect(await turnsOf(conversationId)).toEqual(before);

    const used = await store.aiStoreBytes(OWNER);
    const storedLength = Buffer.from(before[0].ciphertext, 'base64').length;
    // A store already at its cap: a bigger value is refused…
    const grows = await store.resealAiTurn(OWNER, { conversationId, id: turnIds[0], seq: 1, ciphertext: Buffer.alloc(storedLength + 100, 3), iv: Buffer.alloc(12, 1) }, used);
    expect(grows).toBe('full');
    // …and one no bigger is taken, so the move never stops on a full store
    const same = await store.resealAiTurn(OWNER, { conversationId, id: turnIds[0], seq: 1, ciphertext: Buffer.alloc(storedLength, 4), iv: Buffer.alloc(12, 2) }, used);
    expect(same).toMatchObject({ row: { id: turnIds[0], seq: 1 } });
    expect(await store.aiStoreBytes(OWNER)).toBe(used);
  });

  it('a store switched off (data kept) or never made is refused: AI_STORE_NOT_ENABLED', async () => {
    expect((await as(NO_STORE).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[0]}`, { seq: 1, ciphertext: sealed(), iv: IV() })).body)
      .toEqual({ error: AI_STORE_NOT_ENABLED });
    await as(OWNER).delete('/api/ai/enable', { keep: true });
    expect((await as(OWNER).get('/api/ai/enable')).body).toEqual({ enabled: false, exists: true });
    const off = await as(OWNER).put(`/api/ai/conversations/${conversationId}/turns/${turnIds[0]}`, { seq: 1, ciphertext: sealed(), iv: IV() });
    expect(off.status).toBe(404);
    expect(off.body).toEqual({ error: AI_STORE_NOT_ENABLED });
    // The query itself checks the switch under the lock too
    expect(await store.resealAiTurn(OWNER, { conversationId, id: turnIds[0], seq: 1, ciphertext: Buffer.alloc(40, 5), iv: Buffer.alloc(12, 5) }, 1e9)).toBe('not-enabled');
    await as(OWNER).post('/api/ai/enable');
  });

  it('the AI data key’s setting is stored once: of two saves at once, one is kept and the other is told which', async () => {
    const first = sealedSetting();
    const second = sealedSetting();
    const [one, two] = await Promise.all([
      as(OWNER).put('/api/settings', { key: 'aiStoreKey', value: first, onlyIfAbsent: true }),
      as(OWNER).put('/api/settings', { key: 'aiStoreKey', value: second, onlyIfAbsent: true }),
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses).toEqual([200, 409]);
    const kept = one.status === 200 ? first : second;
    const refused = one.status === 409 ? one : two;
    expect(refused.body).toMatchObject({ error: SETTING_EXISTS, setting: { key: 'aiStoreKey', value: kept } });
    const [row] = await db.$queryRawUnsafe<{ value: unknown }[]>(`SELECT value FROM ${OWNER}.settings WHERE key = 'aiStoreKey'`);
    expect(row.value).toEqual(kept);
    // A third, later, is told the same
    const later = await as(OWNER).put('/api/settings', { key: 'aiStoreKey', value: sealedSetting(), onlyIfAbsent: true });
    expect(later.status).toBe(409);
    expect(later.body.setting.value).toEqual(kept);
    // A plain save still replaces it (a re-encryption seals it again with the new master key)
    const resealed = sealedSetting();
    expect((await as(OWNER).put('/api/settings', { key: 'aiStoreKey', value: resealed })).status).toBe(200);
    const [after] = await db.$queryRawUnsafe<{ value: unknown }[]>(`SELECT value FROM ${OWNER}.settings WHERE key = 'aiStoreKey'`);
    expect(after.value).toEqual(resealed);
  });

  it('the key’s setting is never taken readable, and never from the AI app’s session', async () => {
    const readable = await as(NO_STORE).put('/api/settings', { key: 'aiStoreKey', value: { v: 1, key: 'x', moved: false }, onlyIfAbsent: true });
    expect(readable.status).toBe(409);
    expect(readable.body.error).not.toBe(SETTING_EXISTS);
    expect((await as(NO_STORE, true).put('/api/settings', { key: 'aiStoreKey', value: sealedSetting(), onlyIfAbsent: true })).status).toBe(403);
    const [{ count }] = await db.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM ${NO_STORE}.settings WHERE key = 'aiStoreKey'`);
    expect(Number(count)).toBe(0);
  });
});
