import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'crypto';
import { generateSecret, generateSync } from 'otplib';

// TOTP secrets are sealed with the server secrets key when one is configured
process.env.SECRETS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

vi.mock('../../db/prisma.js', () => ({
  prisma: {
    account: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    session: { updateMany: vi.fn() },
    $transaction: vi.fn(),
    $executeRaw: vi.fn().mockResolvedValue(1),
  },
}));

// Plain functions, not vi.fn: a test's resetAllMocks must not leave them returning undefined
vi.mock('../../db/trustedDeviceQueries.js', () => ({
  TRUST_DAYS: 30,
  trustDevice: async () => 't'.repeat(43),
  useTrustedDevice: async () => false,
  forgetTrustToken: async () => undefined,
  forgetAllTrustedDevices: async () => undefined,
  listTrustedDevices: async () => [],
  forgetTrustedDevice: async () => true,
}));
vi.mock('../../db/passkeyQueries.js', () => ({ removeAllPasskeys: async () => 0 }));
vi.mock('../../db/rekeyQueries.js', () => ({
  insertRekey: vi.fn(),
  claimRekey: vi.fn(),
  getRekey: vi.fn(),
  dropFinishedRekey: vi.fn(),
  finishRekey: vi.fn(),
}));

vi.mock('../../db/schemaManager.js', () => ({ registerTenant: vi.fn(), deleteAccountById: vi.fn() }));
vi.mock('../../services/googleRevoke.js', () => ({ revokeGoogleAccess: vi.fn().mockResolvedValue(true) }));

vi.mock('../../db/betaQueries.js', () => ({
  isApproved: vi.fn().mockResolvedValue(false),
  onBetaList: vi.fn().mockResolvedValue(false),
  spendInvite: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../middleware/auth.js', () => ({
  revokeBrowserSession: vi.fn().mockResolvedValue(undefined),
  authMiddleware: vi.fn((req: any, _res: any, next: any) => {
    req.auth = { accountId: 1, tenantSchemaName: 'usr_1_a1b2c3', sessionId: 42, selector: 'aabbccddee11' };
    next();
  }),
  createSession: vi.fn().mockResolvedValue('aabbccddee11' + 'verifier1234567890123456789012'),
  revokeSession: vi.fn().mockResolvedValue(undefined),
  revokeAllSessions: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../middleware/rateLimiter.js', () => ({
  authLimiter: (_req: any, _res: any, next: any) => next(),
  strictLimiter: (_req: any, _res: any, next: any) => next(),
  apiLimiter: (_req: any, _res: any, next: any) => next(),
  registerLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../utils/securityLogger.js', () => ({ logSecurityEvent: vi.fn() }));

vi.mock('../../services/passwordHasher.js', () => ({
  default: {
    hash: vi.fn().mockResolvedValue('$2a$12$hashedpassword'),
    compare: vi.fn().mockResolvedValue(true),
  },
  HasherBusyError: class HasherBusyError extends Error {},
}));

import authRouter, { resetAuthStateForTests, sealStoredTotpSecrets } from '../../routes/auth.js';
import * as authMw from '../../middleware/auth.js';
import bcryptMock from '../../services/passwordHasher.js';
import { prisma } from '../../db/prisma.js';
import { decryptToken, encryptToken } from '../../services/tokenCrypto.js';
import { deleteAccountById } from '../../db/schemaManager.js';
import { insertRekey, getRekey, dropFinishedRekey, finishRekey, claimRekey } from '../../db/rekeyQueries.js';
import { revokeGoogleAccess } from '../../services/googleRevoke.js';
import bcrypt from '../../services/passwordHasher.js';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRouter);
  return app;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

// Derived sign-in secret (the server never receives the password)
const SECRET = 'a'.repeat(64);
const AUTH_HASH = 'auth1$$2a$12$hashedpassword';

// Each test uses its own account id: replay and lockout state is per account, in memory
let nextAccountId = 100;

function twoFAAccount(secret: string, backupCodes: string[] = []) {
  return {
    id: nextAccountId++,
    userId: '5b0e6f0a-3c2d-4e1f-8a9b-1c2d3e4f5a6b',
    email: 'test@example.com',
    username: 'testuser',
    passwordHash: AUTH_HASH,
    tenantSchemaName: 'usr_1_a1b2c3',
    totpEnabled: true,
    totpSecret: secret,
    totpBackupCodes: backupCodes,
    encryptionEnabled: true,
    kekSalt: null, encryptedMasterKey: null, kekWrapIv: null, kekIterations: 600000,
    recoveryWrappedMK: null, recoveryWrapIv: null,
  };
}

/** Sign in with the derived secret to get a pending 2FA token for this account. */
async function pendingTokenFor(app: express.Express, account: ReturnType<typeof twoFAAccount>): Promise<string> {
  (prisma.account.findUnique as any).mockResolvedValue(account);
  const res = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
  expect(res.body.requires2FA).toBe(true);
  return res.body.pendingToken;
}


/** Every mock starts each test fresh: reset implementations too (clearAllMocks
 *  keeps the last test's results), then put back the defaults the file relies on. */
function applyMockDefaults() {
  vi.resetAllMocks();
  (authMw.authMiddleware as any).mockImplementation((req: any, _res: any, next: any) => {
    req.auth = { accountId: 1, tenantSchemaName: 'usr_1_a1b2c3', sessionId: 42, selector: 'aabbccddee11' };
    next();
  });
  (authMw.createSession as any).mockResolvedValue('aabbccddee11' + 'verifier1234567890123456789012');
  (authMw.revokeSession as any).mockResolvedValue(undefined);
  (authMw.revokeAllSessions as any).mockResolvedValue(undefined);
  (bcryptMock.hash as any).mockResolvedValue('$2a$12$hashedpassword');
  (bcryptMock.compare as any).mockResolvedValue(true);
  (prisma.$executeRaw as any).mockResolvedValue(1);
  (revokeGoogleAccess as any).mockResolvedValue(true);
}

describe('2FA hardening', () => {
  let app: express.Express;

  beforeEach(() => {
    applyMockDefaults();
    resetAuthStateForTests();
    // Freeze the clock (Date only — timers stay real) in the middle of a
    // 30-second authenticator window, so a code made here can never roll over
    // to the next window before the server checks it
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-18T12:00:15Z'));
    (bcrypt.compare as any).mockResolvedValue(true);
    app = buildApp();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('POST /api/auth/2fa/enable', () => {
    it('requires the current password — a stolen session cannot swap the authenticator', async () => {
      const secret = generateSecret();
      (prisma.account.findUnique as any).mockResolvedValue({ passwordHash: AUTH_HASH, totpEnabled: false });
      (bcrypt.compare as any).mockResolvedValue(false);

      const res = await request(app).post('/api/auth/2fa/enable')
        .send({ secret, code: generateSync({ secret }), currentAuthSecret: SECRET });

      expect(res.status).toBe(401);
      expect(prisma.account.update).not.toHaveBeenCalled();
    });

    it('rejects a request without a password', async () => {
      const secret = generateSecret();
      const res = await request(app).post('/api/auth/2fa/enable')
        .send({ secret, code: generateSync({ secret }) });

      expect(res.status).toBe(400);
      expect(prisma.account.update).not.toHaveBeenCalled();
    });

    it('refuses to replace an authenticator that is already on', async () => {
      const secret = generateSecret();
      (prisma.account.findUnique as any).mockResolvedValue({ passwordHash: AUTH_HASH, totpEnabled: true });

      const res = await request(app).post('/api/auth/2fa/enable')
        .send({ secret, code: generateSync({ secret }), currentAuthSecret: SECRET });

      expect(res.status).toBe(409);
      expect(prisma.account.update).not.toHaveBeenCalled();
    });

    it('stores the secret encrypted and the backup codes salted + scrypt-hashed', async () => {
      const secret = generateSecret();
      (prisma.account.findUnique as any).mockResolvedValue({ passwordHash: AUTH_HASH, totpEnabled: false });

      const res = await request(app).post('/api/auth/2fa/enable')
        .send({ secret, code: generateSync({ secret }), currentAuthSecret: SECRET });

      expect(res.status).toBe(200);
      expect(res.body.backupCodes).toHaveLength(8);
      const data = (prisma.account.update as any).mock.calls[0][0].data;
      expect(data.totpSecret).not.toBe(secret);
      // Bound to the account: it opens only as account 1's
      expect(decryptToken(data.totpSecret, 'totp:1')).toBe(secret);
      expect(() => decryptToken(data.totpSecret, 'totp:2')).toThrow();
      expect(data.totpBackupCodes).toHaveLength(8);
      for (const stored of data.totpBackupCodes) expect(stored).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    });

    it('signs out every other session and cancels pending sign-ins, keeping this one', async () => {
      const secret = generateSecret();
      // The pending sign-in is for the signed-in session's own account (id 1)
      const pending = { ...twoFAAccount(generateSecret()), id: 1 };
      const login = await pendingTokenFor(app, pending);
      (prisma.account.findUnique as any).mockResolvedValue({ id: pending.id, passwordHash: AUTH_HASH, totpEnabled: false });

      const res = await request(app).post('/api/auth/2fa/enable')
        .send({ secret, code: generateSync({ secret }), currentAuthSecret: SECRET });
      expect(res.status).toBe(200);
      // (the signed-in session's own account: one step of the transaction that saves the change)
      expect(authMw.revokeAllSessions).toHaveBeenCalledWith(expect.any(Number), 'aabbccddee11', '2fa_enabled');
      expect(prisma.$transaction).toHaveBeenCalled();

      (prisma.account.findUnique as any).mockResolvedValue(pending);
      const finish = await request(app).post('/api/auth/login/2fa').send({ pendingToken: login, code: generateSync({ secret: pending.totpSecret }) });
      expect(finish.status).toBe(401);
      expect(finish.body.error).toMatch(/expired/);
    });

    it('marks the enabling code used, so it cannot then finish a sign-in', async () => {
      const secret = generateSecret();
      // The signed-in account (req.auth): enable seals the secret to it
      const id = 1;
      (prisma.account.findUnique as any).mockResolvedValue({ id, passwordHash: AUTH_HASH, totpEnabled: false });
      const code = generateSync({ secret });

      const enabled = await request(app).post('/api/auth/2fa/enable').send({ secret, code, currentAuthSecret: SECRET });
      expect(enabled.status).toBe(200);
      const stored = (prisma.account.update as any).mock.calls[0][0].data.totpSecret;

      const account = { ...twoFAAccount(stored), id };
      const replay = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code });
      expect(replay.status).toBe(401);
    });
  });

  describe('POST /api/auth/login/2fa', () => {
    it('accepts a TOTP code once, then rejects the same code (replay)', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const code = generateSync({ secret });

      const first = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code });
      expect(first.status).toBe(200);
      // The same user as /me and every sign-in: the account's uuid included
      expect(first.body.user).toMatchObject({ userId: account.userId, email: account.email });

      const replay = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code });
      expect(replay.status).toBe(401);
    });

    it('accepts a code from one step either side (clock drift), but not two', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const now = Math.floor(Date.now() / 1000);
      const stale = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret, epoch: now - 90 }) });
      expect(stale.status).toBe(401);
      const previous = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret, epoch: now - 30 }) });
      expect(previous.status).toBe(200);
    });

    it('keeps the pending token through a wrong code, then spends it on the right one', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const pendingToken = await pendingTokenFor(app, account);
      const good = generateSync({ secret });

      const wrong = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken, code: good === '000000' ? '111111' : '000000' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toBe('Invalid code');

      const right = await request(app).post('/api/auth/login/2fa').send({ pendingToken, code: good });
      expect(right.status).toBe(200);

      const again = await request(app).post('/api/auth/login/2fa').send({ pendingToken, code: good });
      expect(again.status).toBe(401);
      expect(again.body.error).toMatch(/expired/);
    });

    it('reads a secret sealed at rest', async () => {
      const secret = generateSecret();
      const { encryptToken } = await import('../../services/tokenCrypto.js');
      const account = twoFAAccount(encryptToken(secret));

      const res = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(res.status).toBe(200);
    });

    it('locks the account after 10 wrong codes, even with fresh pending tokens', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);

      for (let i = 0; i < 10; i++) {
        const res = await request(app).post('/api/auth/login/2fa')
          .send({ pendingToken: await pendingTokenFor(app, account), code: '000000' === generateSync({ secret }) ? '111111' : '000000' });
        expect(res.status).toBe(401);
      }

      const locked = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(locked.status).toBe(429);
    });

    it('locks 2FA for a day after the third lock in 24 hours, and logs each lock', async () => {
      const { logSecurityEvent } = await import('../../utils/securityLogger.js');
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';
      const start = Date.now();

      for (let round = 0; round < 3; round++) {
        vi.setSystemTime(start + round * 16 * 60 * 1000); // each 15-minute lock has run out
        for (let i = 0; i < 10; i++) {
          const res = await request(app).post('/api/auth/login/2fa')
            .send({ pendingToken: await pendingTokenFor(app, account), code: wrong() });
          expect(res.status).toBe(401);
        }
      }
      const events = (logSecurityEvent as any).mock.calls.map((c: unknown[]) => c[0]);
      expect(events.filter((e: string) => e === '2fa_locked')).toHaveLength(2);
      expect(events).toContain('2fa_locked_long');

      // Long past the 15-minute lock, even the right code is refused
      vi.setSystemTime(start + 3 * 16 * 60 * 1000 + 60 * 60 * 1000);
      const locked = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(locked.status).toBe(429);
      expect(locked.body.error).toMatch(/24 hours/);

      // A day later it opens again
      vi.setSystemTime(start + 26 * 60 * 60 * 1000);
      const open = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(open.status).toBe(200);
    }, 30000);

    it('a stranger locking one network’s codes leaves the owner on another network free, until 5 networks have locked', async () => {
      const proxied = buildApp();
      proxied.set('trust proxy', true);
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';
      const pending = async (ip: string) => {
        (prisma.account.findUnique as any).mockResolvedValue(account);
        return (await request(proxied).post('/api/auth/login').set('X-Forwarded-For', ip).send({ email: account.email, authSecret: SECRET })).body.pendingToken;
      };
      const code = async (ip: string, c: string) => request(proxied).post('/api/auth/login/2fa').set('X-Forwarded-For', ip)
        .send({ pendingToken: await pending(ip), code: c });

      for (let i = 0; i < 10; i++) expect((await code('203.0.113.9', wrong())).status).toBe(401);
      expect((await code('203.0.113.77', generateSync({ secret }))).status).toBe(429);
      expect((await code('198.51.100.1', generateSync({ secret }))).status).toBe(200);

      // Four more networks each lock theirs: now every stranger waits
      for (let n = 1; n <= 4; n++) {
        for (let i = 0; i < 10; i++) await code(`10.${n}.0.1`, wrong());
      }
      vi.setSystemTime(Date.now() + 30_000);
      expect((await code('192.0.2.1', generateSync({ secret }))).status).toBe(429);
      // …but not the owner: 198.51.100.x signed in fully above, so it's a known network
      expect((await code('198.51.100.60', generateSync({ secret }))).status).toBe(200);
    }, 30000);

    it('a guesser who stops one short of the lock on every network is still stopped: strangers’ wrong codes add up for the account', async () => {
      const proxied = buildApp();
      proxied.set('trust proxy', true);
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';
      const pending = async (ip: string) => {
        (prisma.account.findUnique as any).mockResolvedValue(account);
        return (await request(proxied).post('/api/auth/login').set('X-Forwarded-For', ip).send({ email: account.email, authSecret: SECRET })).body.pendingToken;
      };
      const code = async (ip: string, c: string) => request(proxied).post('/api/auth/login/2fa').set('X-Forwarded-For', ip)
        .send({ pendingToken: await pending(ip), code: c });

      // The owner signed in from home once
      expect((await code('198.51.100.1', generateSync({ secret }))).status).toBe(200);
      // Nine wrong codes from each of six networks, six more from a seventh: no
      // network ever locks (the tenth would), so no locked network is counted
      for (let n = 1; n <= 6; n++) {
        for (let i = 0; i < 9; i++) expect((await code(`10.${n}.0.1`, wrong())).status).toBe(401);
      }
      for (let i = 0; i < 6; i++) expect((await code('10.7.0.1', wrong())).status).toBe(401);
      vi.setSystemTime(Date.now() + 30_000);
      // 60 wrong codes in all: the account's total, so a fresh network waits, right code or not
      expect((await code('192.0.2.1', generateSync({ secret }))).status).toBe(429);
      // …but not the owner, on a network they have signed in from
      expect((await code('198.51.100.60', generateSync({ secret }))).status).toBe(200);
    }, 30000);

    it("a stranger's wrong codes can't lock the owner's known browser out (it still has to change the password)", async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';
      const start = Date.now();

      // The owner signed in through 2FA from this browser before
      const first = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(first.status).toBe(200);
      const deviceCookie = (first.headers['set-cookie'] as unknown as string[]).find(c => /chronicle_device=/.test(c))!.split(';')[0];

      // Someone holding the phished password burns three locks: a day-long one
      for (let round = 0; round < 3; round++) {
        vi.setSystemTime(start + 60_000 + round * 16 * 60 * 1000);
        for (let i = 0; i < 10; i++) {
          await request(app).post('/api/auth/login/2fa').send({ pendingToken: await pendingTokenFor(app, account), code: wrong() });
        }
      }
      vi.setSystemTime(start + 3 * 16 * 60 * 1000 + 60 * 60 * 1000);
      const stranger = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(stranger.status).toBe(429);

      // The owner's browser counts on its own and gets in
      const owner = await request(app).post('/api/auth/login/2fa').set('Cookie', deviceCookie)
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(owner.status).toBe(200);
    }, 30000);

    it('a device cookie from before 2FA was turned on gets no bucket of its own', async () => {
      const secret = generateSecret();
      const on = twoFAAccount(secret);
      const off = { ...on, totpEnabled: false, totpSecret: null };
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';

      // Someone with the password signs in while 2FA is off: a password alone
      // earns the cookie, as many times as they like
      (prisma.account.findUnique as any).mockResolvedValue(off);
      const first = await request(app).post('/api/auth/login').send({ email: off.email, authSecret: SECRET });
      expect(first.status).toBe(200);
      const oldCookie = (first.headers['set-cookie'] as unknown as string[]).find(c => /chronicle_device=/.test(c))!.split(';')[0];

      // The owner turns 2FA on. Strangers' wrong codes fill the account's bucket…
      for (let i = 0; i < 10; i++) {
        await request(app).post('/api/auth/login/2fa').send({ pendingToken: await pendingTokenFor(app, on), code: wrong() });
      }
      // …and the old cookie is one of them: no fresh ten tries, even with a right code
      const withOldCookie = await request(app).post('/api/auth/login/2fa').set('Cookie', oldCookie)
        .send({ pendingToken: await pendingTokenFor(app, on), code: generateSync({ secret }) });
      expect(withOldCookie.status).toBe(429);
    }, 30000);

    it('refuses a sign-in whose credentials changed while its session was being made', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const pendingToken = await pendingTokenFor(app, account);
      // The row read for the check, then the look after the session exists: the password moved on
      (prisma.account.findUnique as any)
        .mockResolvedValueOnce(account)
        .mockResolvedValue({ ...account, passwordHash: 'auth1$$2a$12$otherhash' });
      const res = await request(app).post('/api/auth/login/2fa').send({ pendingToken, code: generateSync({ secret }) });
      expect(res.status).toBe(401);
      expect(authMw.revokeSession).toHaveBeenCalledWith('aabbccddee11', 'credentials_changed');
      expect((res.headers['set-cookie'] as unknown as string[] | undefined ?? []).some(c => /chronicle_session=/.test(c))).toBe(false);
    });

    it('refuses a sign-in that "Sign out everywhere" cancelled while its session was being made', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      const pendingToken = await pendingTokenFor(app, account);
      (authMw.createSession as any).mockImplementationOnce(async () => {
        await (await import('../../routes/authState.js')).cancelSignIns(account.id);
        return 'aabbccddee11' + 'verifier1234567890123456789012';
      });
      const res = await request(app).post('/api/auth/login/2fa').send({ pendingToken, code: generateSync({ secret }) });
      expect(res.status).toBe(401);
      expect(authMw.revokeSession).toHaveBeenCalledWith('aabbccddee11', 'credentials_changed');
      expect((res.headers['set-cookie'] as unknown as string[] | undefined ?? []).some(c => /chronicle_session=/.test(c))).toBe(false);
    });

    it('accepts and consumes a legacy SHA-256 backup code', async () => {
      const account = twoFAAccount(generateSecret(), [sha256('aaaaaa-bbbbbb'), sha256('cccccc-dddddd')]);

      const res = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: 'aaaaaa-bbbbbb' });

      expect(res.status).toBe(200);
      const [, used, id] = (prisma.$executeRaw as any).mock.calls[0];
      expect(used).toBe(sha256('aaaaaa-bbbbbb'));
      expect(id).toBe(account.id);
    });

    it('rejects a backup code a concurrent request already spent', async () => {
      const account = twoFAAccount(generateSecret(), [sha256('aaaaaa-bbbbbb')]);
      (prisma.$executeRaw as any).mockResolvedValueOnce(0);

      const res = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: 'aaaaaa-bbbbbb' });

      expect(res.status).toBe(401);
    });
  });

  describe('POST /api/auth/recover with 2FA on', () => {
    // The client sends PBKDF2(recoveryKey, salt); the server stores SHA-256 of it
    const recoveryProof = 'c'.repeat(64);
    const salt = crypto.randomBytes(16);
    const recoveryKeyHash = 'v2$' + sha256(recoveryProof);
    const body = {
      email: 'test@example.com',
      recoveryProof,
      newAuthSecret: 'b'.repeat(64),
      newEncryptedMasterKey: Buffer.alloc(48, 1).toString('base64'),
      newKekSalt: Buffer.from('newsalt123456789').toString('base64'),
      newKekWrapIv: Buffer.alloc(12, 3).toString('base64'),
      newRecoveryWrappedMK: Buffer.alloc(48, 1).toString('base64'),
      newRecoveryWrapIv: Buffer.alloc(12, 3).toString('base64'),
      newRecoveryKeyHash: 'e'.repeat(64),
      newRecoveryKeySalt: 'f'.repeat(32),
    };

    function recoverableAccount(secret: string) {
      return { ...twoFAAccount(secret), recoveryKeyHash, recoveryKeySalt: salt.toString('hex') };
    }

    function mockTransaction(lockedHash: string) {
      const tx = {
        $queryRawUnsafe: vi.fn().mockResolvedValue([{ id: 1, recovery_key_hash: lockedHash }]),
        account: { update: vi.fn().mockResolvedValue({}) },
        session: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      (prisma.$transaction as any).mockImplementation(async (fn: any) => fn(tx));
      return tx;
    }

    // The recovery key's wrap of the master key: only for a proof of the key, and a code
    describe('POST /api/auth/recovery-wrap', () => {
      const wrapped = (secret: string) => ({
        ...recoverableAccount(secret), recoveryWrappedMK: Buffer.alloc(48, 7), recoveryWrapIv: Buffer.alloc(12, 8),
      });
      const ask = { email: 'test@example.com', recoveryProof };

      it('refuses a wrong proof, an unknown email and a missing proof alike, with no wrap', async () => {
        (prisma.account.findUnique as any).mockResolvedValue(wrapped(generateSecret()));
        const wrong = await request(app).post('/api/auth/recovery-wrap').send({ ...ask, recoveryProof: 'd'.repeat(64) });
        (prisma.account.findUnique as any).mockResolvedValue(null);
        const unknown = await request(app).post('/api/auth/recovery-wrap').send(ask);
        const none = await request(app).post('/api/auth/recovery-wrap').send({ email: ask.email });

        expect(wrong.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect(unknown.body).toEqual(wrong.body);
        expect(none.status).toBe(400);
        for (const res of [wrong, unknown, none]) expect(JSON.stringify(res.body)).not.toMatch(/recoveryWrappedMK|recoveryToken/);
      });

      it('with 2FA on, a right proof alone gets no wrap: it asks for a code, and refuses a wrong one', async () => {
        (prisma.account.findUnique as any).mockResolvedValue(wrapped(generateSecret()));

        const missing = await request(app).post('/api/auth/recovery-wrap').send(ask);
        expect(missing.status).toBe(401);
        expect(missing.body.requires2FA).toBe(true);
        expect(missing.body.recoveryWrappedMK).toBeUndefined();

        const wrong = await request(app).post('/api/auth/recovery-wrap').send({ ...ask, code: 'zzzzzz-zzzzzz' });
        expect(wrong.status).toBe(401);
        expect(wrong.body.recoveryWrappedMK).toBeUndefined();
      }, 30000);

      it('hands over the wrap for the proof and a code, with a token that stands in for the code once', async () => {
        const secret = generateSecret();
        (prisma.account.findUnique as any).mockResolvedValue(wrapped(secret));

        const res = await request(app).post('/api/auth/recovery-wrap').send({ ...ask, code: generateSync({ secret }) });
        expect(res.status).toBe(200);
        expect(res.body.recoveryWrappedMK).toBe(Buffer.alloc(48, 7).toString('base64'));
        expect(res.body.recoveryWrapIv).toBe(Buffer.alloc(12, 8).toString('base64'));
        expect(res.body.recoveryToken).toMatch(/^[a-f0-9]{64}$/);

        // The code is spent, so the reset goes through on the token…
        const tx = mockTransaction(recoveryKeyHash);
        const reset = await request(app).post('/api/auth/recover').send({ ...body, recoveryToken: res.body.recoveryToken });
        expect(reset.status).toBe(200);
        expect(tx.account.update).toHaveBeenCalledTimes(1);

        // …and only once: used again, it is asked for a code like any other
        const again = await request(app).post('/api/auth/recover').send({ ...body, recoveryToken: res.body.recoveryToken });
        expect(again.status).toBe(401);
        expect(again.body.requires2FA).toBe(true);
      }, 30000);

      it('a made-up token, or another account\'s, is no second factor', async () => {
        const secret = generateSecret();
        (prisma.account.findUnique as any).mockResolvedValue({ ...wrapped(secret), id: 2 });
        const other = await request(app).post('/api/auth/recovery-wrap').send({ ...ask, code: generateSync({ secret }) });
        expect(other.status).toBe(200);

        (prisma.account.findUnique as any).mockResolvedValue(wrapped(generateSecret()));
        const tx = mockTransaction(recoveryKeyHash);
        for (const recoveryToken of ['a'.repeat(64), other.body.recoveryToken]) {
          const res = await request(app).post('/api/auth/recover').send({ ...body, recoveryToken });
          expect(res.status).toBe(401);
          expect(res.body.requires2FA).toBe(true);
        }
        expect(tx.account.update).not.toHaveBeenCalled();
      }, 30000);
    });

    it('asks for a second factor instead of resetting with the recovery key alone', async () => {
      (prisma.account.findUnique as any).mockResolvedValue(recoverableAccount(generateSecret()));
      const tx = mockTransaction(recoveryKeyHash);

      const res = await request(app).post('/api/auth/recover').send(body);

      expect(res.status).toBe(401);
      expect(res.body.requires2FA).toBe(true);
      expect(tx.account.update).not.toHaveBeenCalled();
    });

    it('rejects a wrong code', async () => {
      (prisma.account.findUnique as any).mockResolvedValue(recoverableAccount(generateSecret()));
      const tx = mockTransaction(recoveryKeyHash);

      const res = await request(app).post('/api/auth/recover').send({ ...body, code: 'zzzzzz-zzzzzz' });

      expect(res.status).toBe(401);
      expect(tx.account.update).not.toHaveBeenCalled();
    }, 30000);

    it('resets with the recovery key plus a valid authenticator code', async () => {
      const secret = generateSecret();
      (prisma.account.findUnique as any).mockResolvedValue(recoverableAccount(secret));
      const tx = mockTransaction(recoveryKeyHash);

      const res = await request(app).post('/api/auth/recover').send({ ...body, code: generateSync({ secret }) });

      expect(res.status).toBe(200);
      expect(tx.account.update).toHaveBeenCalled();
    }, 30000);

    it('has its own code bucket: strangers locking sign-in codes can’t block recovery', async () => {
      const secret = generateSecret();
      const account = recoverableAccount(secret);
      const wrong = () => generateSync({ secret }) === '000000' ? '111111' : '000000';
      // Someone with the phished password fills the strangers’ bucket at sign-in
      for (let i = 0; i < 10; i++) {
        await request(app).post('/api/auth/login/2fa').send({ pendingToken: await pendingTokenFor(app, account), code: wrong() });
      }
      (prisma.account.findUnique as any).mockResolvedValue(account);
      mockTransaction(recoveryKeyHash);
      const res = await request(app).post('/api/auth/recover').send({ ...body, code: generateSync({ secret }) });
      expect(res.status).toBe(200);
    }, 30000);

    it('loses a race to a concurrent recovery that already replaced the key', async () => {
      const secret = generateSecret();
      (prisma.account.findUnique as any).mockResolvedValue(recoverableAccount(secret));
      const tx = mockTransaction('hash-written-by-the-other-request');

      const res = await request(app).post('/api/auth/recover').send({ ...body, code: generateSync({ secret }) });

      expect(res.status).toBe(401);
      expect(tx.account.update).not.toHaveBeenCalled();
    }, 30000);
  });

  describe('DELETE /api/auth/2fa', () => {
    it('needs a valid authenticator or backup code as well as the password', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      (prisma.account.findUnique as any).mockResolvedValue(account);

      const noCode = await request(app).delete('/api/auth/2fa').send({ authSecret: SECRET });
      expect(noCode.status).toBe(400);

      const wrong = await request(app).delete('/api/auth/2fa').send({ authSecret: SECRET, code: '000000' });
      expect(wrong.status).toBe(401);
      expect(prisma.account.update).not.toHaveBeenCalled();

      const ok = await request(app).delete('/api/auth/2fa').send({ authSecret: SECRET, code: generateSync({ secret }) });
      expect(ok.status).toBe(200);
      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { totpSecret: null, totpEnabled: false, totpBackupCodes: [] },
      });
    });
  });

  describe('DELETE /api/auth/account', () => {
    it('refuses a wrong password', async () => {
      (prisma.account.findUnique as any).mockResolvedValue({ ...twoFAAccount(generateSecret()), totpEnabled: false, totpSecret: null });
      (bcrypt.compare as any).mockResolvedValue(false);

      const res = await request(app).delete('/api/auth/account').send({ authSecret: SECRET });
      expect(res.status).toBe(401);
      expect(deleteAccountById).not.toHaveBeenCalled();
    });

    it('asks for a 2FA code when 2FA is on, then deletes', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      (prisma.account.findUnique as any).mockResolvedValue(account);

      const noCode = await request(app).delete('/api/auth/account').send({ authSecret: SECRET });
      expect(noCode.status).toBe(401);
      expect(noCode.body.requires2FA).toBe(true);
      expect(deleteAccountById).not.toHaveBeenCalled();

      const ok = await request(app).delete('/api/auth/account').send({ authSecret: SECRET, code: generateSync({ secret }) });
      expect(ok.status).toBe(200);
      expect(deleteAccountById).toHaveBeenCalledWith(account.id);
      // Google access is revoked at Google before the token row is deleted
      expect(revokeGoogleAccess).toHaveBeenCalledWith(account.id);
      expect((revokeGoogleAccess as any).mock.invocationCallOrder[0]).toBeLessThan((deleteAccountById as any).mock.invocationCallOrder[0]);
    });
  });

  describe('per-email sign-in limit', () => {
    it('locks an email after 10 wrong passwords, whether or not the account exists', async () => {
      (prisma.account.findUnique as any).mockResolvedValue(null);
      const attempt = { email: 'ghost@example.com', authSecret: SECRET };
      for (let i = 0; i < 10; i++) {
        const r = await request(app).post('/api/auth/login').send(attempt);
        expect(r.status).toBe(401);
      }
      const locked = await request(app).post('/api/auth/login').send({ ...attempt, email: 'Ghost@example.com' });
      expect(locked.status).toBe(429);
      expect(prisma.account.findUnique).toHaveBeenCalledTimes(10);
    }, 30000);

    it('locks for a day after the third lock in 24 hours', async () => {
      (prisma.account.findUnique as any).mockResolvedValue(null);
      const attempt = { email: 'patient@example.com', authSecret: SECRET };
      const start = Date.now();
      for (let round = 0; round < 3; round++) {
        vi.setSystemTime(start + round * 16 * 60 * 1000);
        for (let i = 0; i < 10; i++) expect((await request(app).post('/api/auth/login').send(attempt)).status).toBe(401);
      }
      // Past the 15-minute lock, still locked
      vi.setSystemTime(start + 3 * 16 * 60 * 1000 + 60 * 60 * 1000);
      expect((await request(app).post('/api/auth/login').send(attempt)).status).toBe(429);
      vi.setSystemTime(start + 26 * 60 * 60 * 1000);
      expect((await request(app).post('/api/auth/login').send(attempt)).status).toBe(401);
    }, 60000);

    it("someone else's wrong guesses don't lock out the owner's known browser", async () => {
      const account = { ...twoFAAccount(generateSecret()), email: 'owner@example.com', totpEnabled: false, totpSecret: null };
      (prisma.account.findUnique as any).mockResolvedValue(account);

      // The owner signed in from this browser before
      const first = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      const deviceCookie = (first.headers['set-cookie'] as unknown as string[]).find(c => /chronicle_device=/.test(c))!.split(';')[0];
      expect(deviceCookie).toBeDefined();

      // An attacker elsewhere burns through the email's shared bucket
      (bcrypt.compare as any).mockResolvedValue(false);
      for (let i = 0; i < 10; i++) await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      const attacker = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      expect(attacker.status).toBe(429);

      // A forged device cookie is just another stranger
      const forged = await request(app).post('/api/auth/login').set('Cookie', deviceCookie.replace(/.$/, c => c === 'A' ? 'B' : 'A'))
        .send({ email: account.email, authSecret: SECRET });
      expect(forged.status).toBe(429);

      // The owner's browser still gets in — the password is still checked
      const wrongFromOwner = await request(app).post('/api/auth/login').set('Cookie', deviceCookie).send({ email: account.email, authSecret: SECRET });
      expect(wrongFromOwner.status).toBe(401);
      (bcrypt.compare as any).mockResolvedValue(true);
      const owner = await request(app).post('/api/auth/login').set('Cookie', deviceCookie).send({ email: account.email, authSecret: SECRET });
      expect(owner.status).toBe(200);
    }, 30000);

    it('a known-device cookie stops counting once the password (sign-in hash) changes', async () => {
      const account = { ...twoFAAccount(generateSecret()), email: 'owner2@example.com', totpEnabled: false, totpSecret: null };
      (prisma.account.findUnique as any).mockResolvedValue(account);
      const first = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      const deviceCookie = (first.headers['set-cookie'] as unknown as string[]).find(c => /chronicle_device=/.test(c))!.split(';')[0];

      // The password changed elsewhere (or a recovery, or an email change)
      (prisma.account.findUnique as any).mockResolvedValue({ ...account, passwordHash: 'auth1$$2a$12$otherhash' });
      (bcrypt.compare as any).mockResolvedValue(false);
      for (let i = 0; i < 10; i++) await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      const res = await request(app).post('/api/auth/login').set('Cookie', deviceCookie).send({ email: account.email, authSecret: SECRET });
      expect(res.status).toBe(429);
    }, 30000);

    it('a known-device cookie for another email does not help', async () => {
      const account = { ...twoFAAccount(generateSecret()), email: 'other@example.com', totpEnabled: false, totpSecret: null };
      (prisma.account.findUnique as any).mockResolvedValue(account);
      const first = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      const deviceCookie = (first.headers['set-cookie'] as unknown as string[]).find(c => /chronicle_device=/.test(c))!.split(';')[0];

      (prisma.account.findUnique as any).mockResolvedValue({ ...account, email: 'target@example.com' });
      (bcrypt.compare as any).mockResolvedValue(false);
      for (let i = 0; i < 10; i++) await request(app).post('/api/auth/login').send({ email: 'target@example.com', authSecret: SECRET });
      const res = await request(app).post('/api/auth/login').set('Cookie', deviceCookie).send({ email: 'target@example.com', authSecret: SECRET });
      expect(res.status).toBe(429);
    }, 30000);

  });

  describe('second-factor cap under parallel guesses', () => {
    it('lets at most 10 codes be checked even when they arrive at once', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      (prisma.account.findUnique as any).mockResolvedValue(account);
      const login = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      expect(login.body.requires2FA).toBe(true);

      const results = await Promise.all(Array.from({ length: 16 }, () =>
        request(app).post('/api/auth/login/2fa').send({ pendingToken: login.body.pendingToken, code: '000000' })));

      expect(results.filter(r => r.status === 401).length).toBeLessThanOrEqual(10);
      expect(results.filter(r => r.status === 429).length).toBeGreaterThanOrEqual(6);
      // Even the right code is refused now
      const right = await request(app).post('/api/auth/login/2fa').send({ pendingToken: login.body.pendingToken, code: generateSync({ secret }) });
      expect(right.status).not.toBe(200);
    }, 30000);
  });

  describe('pending sign-ins after a password change', () => {
    it('are cancelled, so the old password can no longer finish signing in', async () => {
      const secret = generateSecret();
      // A backup code for the password change, so the authenticator code below
      // is still unused and only the cancellation can refuse it
      const account = twoFAAccount(secret, [sha256('BACKUP-0001')]);
      (prisma.account.findUnique as any).mockResolvedValue(account);
      const login = await request(app).post('/api/auth/login').send({ email: account.email, authSecret: SECRET });
      expect(login.body.requires2FA).toBe(true);

      (prisma.$transaction as any).mockResolvedValue([]);
      const changed = await request(app).post('/api/auth/change-password').send({
        currentAuthSecret: SECRET, newAuthSecret: 'b'.repeat(64),
        newEncryptedMasterKey: Buffer.alloc(48, 1).toString('base64'),
        newKekSalt: Buffer.alloc(16, 2).toString('base64'), newKekWrapIv: Buffer.alloc(12, 3).toString('base64'),
        code: 'BACKUP-0001',
      });
      expect(changed.status).toBe(200);

      const finish = await request(app).post('/api/auth/login/2fa').send({ pendingToken: login.body.pendingToken, code: generateSync({ secret }) });
      expect(finish.status).toBe(401);
    }, 30000);
  });

  // A stolen session plus a phished password must not be enough to take the
  // account over: with 2FA on, these changes need a code too
  describe('account changes with 2FA on', () => {
    const passwordBody = {
      currentAuthSecret: SECRET, newAuthSecret: 'b'.repeat(64),
      newEncryptedMasterKey: Buffer.alloc(48, 1).toString('base64'),
      newKekSalt: Buffer.alloc(16, 2).toString('base64'), newKekWrapIv: Buffer.alloc(12, 3).toString('base64'),
    };
    const emailBody = { newEmail: 'new@example.com', currentAuthSecret: SECRET, newAuthSecret: 'c'.repeat(64) };
    const recoveryBody = {
      currentAuthSecret: SECRET,
      recoveryWrappedMK: Buffer.alloc(48, 1).toString('base64'),
      recoveryWrapIv: Buffer.alloc(12, 3).toString('base64'),
      recoveryKeyHash: 'd'.repeat(64),
      recoveryKeySalt: 'e'.repeat(32),
    };
    const routes: [string, Record<string, unknown>][] = [
      ['/api/auth/change-password', passwordBody],
      ['/api/auth/change-email', emailBody],
      ['/api/auth/recovery-key', recoveryBody],
    ];

    for (const [path, body] of routes) {
      it(`${path} asks for a code, and refuses a wrong one`, async () => {
        const account = twoFAAccount(generateSecret());
        (prisma.account.findUnique as any).mockImplementation(({ where }: { where: { id?: number } }) => (where.id ? account : null));

        const missing = await request(app).post(path).send(body);
        expect(missing.status).toBe(401);
        expect(missing.body.requires2FA).toBe(true);

        const wrong = await request(app).post(path).send({ ...body, code: '000000' });
        expect(wrong.status).toBe(401);
        expect(prisma.account.update).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }, 30000);

      it(`${path} goes ahead with a current authenticator code`, async () => {
        const secret = generateSecret();
        const account = twoFAAccount(secret);
        (prisma.account.findUnique as any).mockImplementation(({ where }: { where: { id?: number } }) => (where.id ? account : null));
        (prisma.$transaction as any).mockResolvedValue([]);
        const res = await request(app).post(path).send({ ...body, code: generateSync({ secret }) });
        expect(res.status).toBe(200);
      }, 30000);
    }

    it('replacing the recovery key signs every other session out', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      (prisma.account.findUnique as any).mockImplementation(({ where }: { where: { id?: number } }) => (where.id ? account : null));
      await request(app).post('/api/auth/recovery-key').send({ ...recoveryBody, code: generateSync({ secret }) });
      expect(authMw.revokeAllSessions).toHaveBeenCalledWith(expect.any(Number), expect.any(String), 'recovery_key_changed');
    }, 30000);

    it('turning 2FA off signs every other session out', async () => {
      const secret = generateSecret();
      const account = twoFAAccount(secret);
      (prisma.account.findUnique as any).mockResolvedValue(account);
      const res = await request(app).delete('/api/auth/2fa').send({ authSecret: SECRET, code: generateSync({ secret }) });
      expect(res.status).toBe(200);
      expect(authMw.revokeAllSessions).toHaveBeenCalledWith(expect.any(Number), expect.any(String), '2fa_disabled');
    }, 30000);
  });

  describe('a sealed secret on a server without the key', () => {
    it('answers a server error and counts nothing, so a misconfigured server can\'t lock the owner out', async () => {
      const secret = generateSecret();
      const account = { ...twoFAAccount(secret), totpSecret: encryptToken(secret) };
      const key = process.env.SECRETS_ENCRYPTION_KEY;
      delete process.env.SECRETS_ENCRYPTION_KEY;
      try {
        for (let i = 0; i < 12; i++) {
          const res = await request(app).post('/api/auth/login/2fa')
            .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
          expect(res.status).toBe(500);
        }
      } finally {
        process.env.SECRETS_ENCRYPTION_KEY = key;
      }
      // With the key back, the right code signs in: nothing was counted
      const ok = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(ok.status).toBe(200);
    }, 30000);
  });

  describe('a sealed secret on a server with a different key', () => {
    it('answers a server error and counts nothing, instead of "Invalid code"', async () => {
      const secret = generateSecret();
      const account = { ...twoFAAccount(secret), totpSecret: encryptToken(secret) };
      const key = process.env.SECRETS_ENCRYPTION_KEY;
      process.env.SECRETS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
      try {
        for (let i = 0; i < 12; i++) {
          const res = await request(app).post('/api/auth/login/2fa')
            .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
          expect(res.status).toBe(500);
        }
      } finally {
        process.env.SECRETS_ENCRYPTION_KEY = key;
      }
      const ok = await request(app).post('/api/auth/login/2fa')
        .send({ pendingToken: await pendingTokenFor(app, account), code: generateSync({ secret }) });
      expect(ok.status).toBe(200);
    }, 30000);
  });

  describe('sealStoredTotpSecrets (startup)', () => {
    it('seals authenticator secrets stored readable, conditionally', async () => {
      (prisma.account.findMany as any).mockResolvedValueOnce([{ id: 3, totpSecret: 'JBSWY3DPEHPK3PXP' }]).mockResolvedValueOnce([]);
      (prisma.account.updateMany as any).mockResolvedValue({ count: 1 });
      const r = await sealStoredTotpSecrets();
      expect(r).toEqual({ sealed: 1, readable: 0, unopenable: 0 });
      const call = (prisma.account.updateMany as any).mock.calls[0][0];
      expect(call.where).toEqual({ id: 3, totpSecret: 'JBSWY3DPEHPK3PXP' });
      expect(call.data.totpSecret).toContain(':');
      expect(call.data.totpSecret).not.toContain('JBSWY3DPEHPK3PXP');
      expect(decryptToken(call.data.totpSecret, 'totp:3')).toBe('JBSWY3DPEHPK3PXP');
    });

    it('binds secrets sealed before they were tied to their account', async () => {
      const old = encryptToken('JBSWY3DPEHPK3PXP');
      (prisma.account.findMany as any).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 5, totpSecret: old }]);
      (prisma.account.updateMany as any).mockResolvedValue({ count: 1 });
      const r = await sealStoredTotpSecrets();
      expect(r.sealed).toBe(1);
      const call = (prisma.account.updateMany as any).mock.calls[0][0];
      expect(call.where).toEqual({ id: 5, totpSecret: old });
      expect(call.data.totpSecret.startsWith('b1:')).toBe(true);
      expect(decryptToken(call.data.totpSecret, 'totp:5')).toBe('JBSWY3DPEHPK3PXP');
    });
  });

  describe('re-encrypting the journal with a password change', () => {
    const rekey = {
      rekeyId: 'f'.repeat(32),
      oldKey: Buffer.alloc(48, 4).toString('base64'),
      oldKeyIv: Buffer.alloc(12, 5).toString('base64'),
      recoveryWrappedMK: Buffer.alloc(48, 6).toString('base64'),
      recoveryWrapIv: Buffer.alloc(12, 7).toString('base64'),
      recoveryKeyHash: 'd'.repeat(64),
      recoveryKeySalt: 'e'.repeat(32),
    };
    const body = {
      currentAuthSecret: SECRET, newAuthSecret: 'b'.repeat(64),
      newEncryptedMasterKey: Buffer.alloc(48, 1).toString('base64'),
      newKekSalt: Buffer.alloc(16, 2).toString('base64'), newKekWrapIv: Buffer.alloc(12, 3).toString('base64'),
      code: 'BACKUP-0001', rekey,
    };

    it('refuses a re-key that keeps the same password: whoever holds the old wrap could still open it', async () => {
      const app = buildApp();
      const account = twoFAAccount(generateSecret(), [sha256('BACKUP-0001')]);
      (prisma.account.findUnique as any).mockResolvedValue(account);
      (getRekey as any).mockResolvedValue(null);
      (prisma.$transaction as any).mockClear();
      // Every secret "matches": the new one is the current one
      (bcrypt.compare as any).mockResolvedValue(true);
      const res = await request(app).post('/api/auth/change-password').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/new password/i);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('swaps the recovery wrap, keeps the old key sealed and removes the passkeys, all in one transaction', async () => {
      const app = buildApp();
      const account = twoFAAccount(generateSecret(), [sha256('BACKUP-0001')]);
      (prisma.account.findUnique as any).mockResolvedValue(account);
      (getRekey as any).mockResolvedValue(null);
      (insertRekey as any).mockReturnValue('UPSERT_REKEY');
      (dropFinishedRekey as any).mockReturnValue('DROP_FINISHED');
      (prisma.$transaction as any).mockResolvedValue([]);
      // The current password checks out; the new one is a different password
      (bcrypt.compare as any).mockImplementation(async (secret: string) => secret === SECRET);
      const res = await request(app).post('/api/auth/change-password').send(body);
      expect(res.status).toBe(200);
      const [steps] = (prisma.$transaction as any).mock.calls[0];
      expect(steps).toContain('UPSERT_REKEY');
      expect(steps).toHaveLength(5);
      // A leftover finished row makes way just before the insert
      expect(steps.indexOf('DROP_FINISHED')).toBe(steps.indexOf('UPSERT_REKEY') - 1);
      expect(dropFinishedRekey).toHaveBeenCalledWith(account.id);
      const [id, rekeyId, oldKey, oldKeyIv] = (insertRekey as any).mock.calls[0];
      expect(id).toBe(account.id);
      expect(rekeyId).toBe(rekey.rekeyId);
      expect(Buffer.from(oldKey).toString('base64')).toBe(rekey.oldKey);
      expect(Buffer.from(oldKeyIv).toString('base64')).toBe(rekey.oldKeyIv);
      const data = (prisma.account.update as any).mock.calls[0][0].data;
      expect(Buffer.from(data.recoveryWrappedMK).toString('base64')).toBe(rekey.recoveryWrappedMK);
      // The recovery proof is stored as a check, never as sent
      expect(data.recoveryKeyHash).not.toBe(rekey.recoveryKeyHash);
    }, 30000);

    it('refuses a second re-key while one is still under way', async () => {
      const app = buildApp();
      (prisma.account.findUnique as any).mockResolvedValue(twoFAAccount(generateSecret(), [sha256('BACKUP-0001')]));
      (getRekey as any).mockResolvedValue({ rekeyId: 'a'.repeat(32), oldKey: 'x', oldKeyIv: 'y', startedAt: '' });
      const res = await request(app).post('/api/auth/change-password').send(body);
      expect(res.status).toBe(409);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a plain password change keeps the recovery wrap and the passkeys', async () => {
      const app = buildApp();
      (prisma.account.findUnique as any).mockResolvedValue(twoFAAccount(generateSecret(), [sha256('BACKUP-0001')]));
      (prisma.$transaction as any).mockResolvedValue([]);
      const { rekey: _r, ...plain } = body;
      const res = await request(app).post('/api/auth/change-password').send(plain);
      expect(res.status).toBe(200);
      expect((prisma.$transaction as any).mock.calls[0][0]).toHaveLength(2);
      expect((prisma.account.update as any).mock.calls[0][0].data.recoveryWrappedMK).toBeUndefined();
      expect(getRekey).not.toHaveBeenCalled();
    }, 30000);

    it('GET /rekey answers the old key (sealed under the new one) only while one is under way', async () => {
      const app = buildApp();
      (getRekey as any).mockResolvedValue({ rekeyId: 'a'.repeat(32), oldKey: 'OLD', oldKeyIv: 'IV', startedAt: 'now' });
      expect((await request(app).get('/api/auth/rekey')).body).toEqual({ pending: true, rekeyId: 'a'.repeat(32), oldKey: 'OLD', oldKeyIv: 'IV' });
      (getRekey as any).mockResolvedValue(null);
      expect((await request(app).get('/api/auth/rekey')).body).toEqual({ pending: false });
    });

    it('POST /rekey/claim gives the job to one runner, and checks the ids', async () => {
      (claimRekey as any).mockResolvedValue({ pending: true, claimed: true });
      const ok = await request(app).post('/api/auth/rekey/claim').send({ rekeyId: 'a'.repeat(32), runner: 'b'.repeat(32) });
      expect(ok.body).toEqual({ pending: true, claimed: true });
      expect((claimRekey as any).mock.calls[0].slice(1)).toEqual(['a'.repeat(32), 'b'.repeat(32)]);
      const bad = await request(app).post('/api/auth/rekey/claim').send({ rekeyId: 'a'.repeat(32), runner: 'nope' });
      expect(bad.status).toBe(400);
    });

    it('POST /rekey/finish drops the old key for the re-key named, for the runner named, and checks the ids', async () => {
      const app = buildApp();
      (finishRekey as any).mockResolvedValue(true);
      const ok = await request(app).post('/api/auth/rekey/finish').send({ rekeyId: 'a'.repeat(32), runner: 'b'.repeat(32) });
      expect(ok.body).toEqual({ finished: true });
      expect(finishRekey).toHaveBeenCalledWith(1, 'a'.repeat(32), 'b'.repeat(32));
      const bad = await request(app).post('/api/auth/rekey/finish').send({ rekeyId: 'not-an-id', runner: 'b'.repeat(32) });
      expect(bad.status).toBe(400);
      // No runner named: nobody's word to take
      const none = await request(app).post('/api/auth/rekey/finish').send({ rekeyId: 'a'.repeat(32) });
      expect(none.status).toBe(400);
    });
  });
});

