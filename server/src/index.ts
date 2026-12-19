import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { securityHeaders, corsOriginFor, trustProxySetting, SERVICE_WORKER_PATH } from './middleware/security.js';
import { authMiddleware, quietAuthMiddleware, cleanupSessions } from './middleware/auth.js';
import compression from 'compression';
import { apiLimiter, writeGate, failedAuthLimiter, floodLimiter } from './middleware/rateLimiter.js';
import { errorHandler } from './middleware/errorHandler.js';
import authRoutes, { checkStoredCredentials, sealStoredTotpSecrets } from './routes/auth.js';
import passkeyRoutes from './routes/passkeys.js';
import entriesRoutes from './routes/entries.js';
import topicsRoutes from './routes/topics.js';
import settingsRoutes from './routes/settings.js';
import sessionsRoutes from './routes/sessions.js';
import sharesRoutes from './routes/shares.js';
import publicShelfRoutes from './routes/publicShelf.js';
import { initPublicShelvesTable } from './db/publicShelfQueries.js';
import dosesRoutes from './routes/doses.js';
import financeRoutes from './routes/finance.js';
import assistantHistoryRoutes from './routes/assistantHistory.js';
import aiStoreRoutes, { AI_BODY_LIMIT_BYTES } from './routes/ai.js';
import calendarRoutes from './routes/calendar.js';
import analyticsRoutes from './routes/analytics.js';
import aiChatRoutes from './routes/aiChat.js';
import consentRoutes from './routes/consent.js';
import noticeRoutes from './routes/notice.js';
import betaRoutes from './routes/beta.js';
import bugReportRoutes from './routes/bugReport.js';
import { initConsentTable } from './db/consentQueries.js';
import { initRekeyTable } from './db/rekeyQueries.js';
import { initBetaTable } from './db/betaQueries.js';
import { initAppNoticeTable } from './db/appNoticeQueries.js';
import { initAnalyticsTable } from './db/analyticsQueries.js';
import { initAiChatTable } from './db/aiChatQueries.js';
import { initSharesTable, purgeDeadShares } from './db/shareQueries.js';
import { checkBackupLockCapacity } from './db/backupCheck.js';
import { initShards, disconnectShards } from './db/shards.js';
import { initSharedState, sharedState, SHARED_STATE_IN_POSTGRES } from './services/sharedState.js';
import { webauthnConfig } from './services/webauthn.js';
import { initPasskeysTable } from './db/passkeyQueries.js';
import { initTrustedDevicesTable, purgeExpiredTrustedDevices } from './db/trustedDeviceQueries.js';
import { prisma as mainDb } from './db/prisma.js';

// Prisma raw queries return BigInt for integer columns — make JSON.stringify handle them
(BigInt.prototype as unknown as Record<string, unknown>).toJSON = function () {
  return Number(this);
};

const app = express();
app.disable('x-powered-by');
// Express would hash every JSON answer for an ETag (a page of entries is tens
// of megabytes, hashed on the event loop) that /api's no-store makes useless.
// Static files and the public shelf set their own
app.set('etag', false);
const PORT = process.env.PORT || 3001;
// Bind to loopback only outside production so the dev server is never reachable
// from the network. In production (Render etc.) the platform needs 0.0.0.0.
const HOST = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';

// CLIENT_URL is optional when serving client statically from the same server

// Validate CLIENT_URL format
if (process.env.CLIENT_URL) {
  try {
    const parsed = new URL(process.env.CLIENT_URL);
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new Error('CLIENT_URL must use HTTPS in production');
    }
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
      console.warn('WARNING: CLIENT_URL should be an origin (no path, query, or hash)');
    }
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(`CLIENT_URL is not a valid URL: ${process.env.CLIENT_URL}`);
    }
    throw err;
  }
}

// Sign-up is closed to everyone not approved on the beta list (or in
// REGISTRATION_WHITELIST) unless REGISTRATION_OPEN=true
if (process.env.NODE_ENV === 'production' && process.env.REGISTRATION_OPEN === 'true') {
  console.warn('WARNING: REGISTRATION_OPEN=true — anyone can create an account on this server');
}
if (process.env.NODE_ENV === 'production' && (process.env.REGISTRATION_WHITELIST ?? '').trim()) {
  console.warn('REGISTRATION_WHITELIST is ignored in production (a listed email needs no code, so anyone could claim it): approve people with `npm run beta -- --approve <email>` instead');
}

// Behind a hosting proxy (Render etc.) every request arrives from the proxy's
// address; without this, per-IP rate limits would see one shared IP — one
// visitor could exhaust the login limit for everyone. TRUST_PROXY sets the
// number of proxy hops to trust (default 1 everywhere but development — the
// same test as Secure cookies — and none in dev so a spoofed X-Forwarded-For
// header is ignored locally).
const trustProxy = trustProxySetting();
if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
// The default (1 hop) is only right behind exactly one proxy: with none, any
// client can set X-Forwarded-For and dodge every per-IP limit; with more, all
// clients share one bucket. Say so when it wasn't set on purpose.
if (process.env.NODE_ENV !== 'development' && process.env.TRUST_PROXY === undefined) {
  console.warn('TRUST_PROXY is not set: assuming exactly one proxy in front (Render). Set it to the real number of proxy hops (0 for none).');
}

// Security headers first, so every response — body-parser errors included —
// carries no-store and the CSP
app.use(securityHeaders);

// CLIENT_URL unset outside development: no cross-origin access (same-origin
// serving needs none), never a fallback to the localhost dev origin
const corsOrigin = corsOriginFor();
if (corsOrigin === false && process.env.NODE_ENV !== 'development') {
  console.warn('CLIENT_URL is not set: cross-origin requests are refused. Fine when the client is served by this server; set CLIENT_URL if it is hosted elsewhere.');
}
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(cookieParser());
// Before anything else is done for a request: a coarse cap per address
app.use('/api', floodLimiter);
// Before any session lookup: an address that keeps sending bad sessions is
// refused without one
app.use('/api', failedAuthLimiter);
// Entries carry two encrypted fields of up to 2M chars each (drawings make
// big ones), so they get a larger body limit — read only after the session
// (and the per-account limit) checks out, so no one signed out can make the
// server buffer 5 MB bodies. Everything else stays at 1mb.
app.use('/api/entries', authMiddleware, apiLimiter, writeGate, express.json({ limit: '5mb', inflate: false }), entriesRoutes);
// The assistant's AI store (Extended only, sealed on the device): a turn can
// carry ~1.5 MB of ciphertext, so its own parser, read only after the session
// and the per-account limit check out, like the entries'. ('/api/ai' never
// matches '/api/ai-chat': Express mounts on whole path segments.)
app.use('/api/ai', authMiddleware, apiLimiter, writeGate, express.json({ limit: AI_BODY_LIMIT_BYTES, inflate: false }), aiStoreRoutes);
// The public shelf's PUT carries up to 1,000 items with small JPEG covers:
// its own 8 MB parser, mounted inside the route after the session check
app.use('/api/public-shelf', publicShelfRoutes); // public GET by token; the rest use authMiddleware inline
// The public landing-page posts read their (small) bodies themselves, only
// after the X-Requested-With check and their per-IP limiter: mounted before
// the parser below, so a stranger can't make the server buffer a megabyte
app.use('/api/beta', betaRoutes); // public landing page: applications, waitlist (16 KB bodies)
app.use('/api/bug-report', bugReportRoutes); // public: sent on to support by email (Resend), never stored (64 KB bodies)
// Nothing else under them: answered before any body is read
app.use(['/api/beta', '/api/bug-report'], (_req, res) => { res.status(404).json({ error: 'Not found' }); });
// Health check: the process is up (answered before any body is read)
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// Readiness: the database answers too. Point the host's health check here, so
// an instance that can't reach its database stops being sent requests
app.get('/api/ready', async (_req, res) => {
  try {
    await Promise.race([
      mainDb.$queryRaw`SELECT 1`,
      new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 2000).unref(); }),
    ]);
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

// Bodies are only ever read on /api — never for the app's pages or files. A
// compressed body is refused (no client of ours sends one): inflating would
// let a 1 KB request cost a megabyte of parsing
app.use('/api', express.json({ limit: '1mb', inflate: false }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/auth', passkeyRoutes); // passkey sign-in (public), the account's passkeys and passkey confirmation
app.use('/api/topics', authMiddleware, apiLimiter, writeGate, topicsRoutes);
app.use('/api/settings', authMiddleware, apiLimiter, writeGate, settingsRoutes);
app.use('/api/sessions', authMiddleware, apiLimiter, sessionsRoutes);
app.use('/api/doses', authMiddleware, apiLimiter, writeGate, dosesRoutes);
app.use('/api/finance', authMiddleware, apiLimiter, writeGate, financeRoutes);
// What the Chronicles AI app overwrote, for the owner to put back (never for the AI app itself)
app.use('/api/assistant-changes', authMiddleware, apiLimiter, writeGate, assistantHistoryRoutes);
app.use('/api/ai-chat', authMiddleware, apiLimiter, aiChatRoutes);
app.use('/api/consent', authMiddleware, apiLimiter, consentRoutes);
app.use('/api/notice', authMiddleware, apiLimiter, noticeRoutes);
// Never tied to the account: the session check skips its lastActiveAt write
app.use('/api/analytics', quietAuthMiddleware, apiLimiter, analyticsRoutes);
app.use('/api/shares', sharesRoutes); // public GET by token; POST/DELETE use authMiddleware inline
app.use('/api/calendar', calendarRoutes); // public OAuth callback + ICS feed; rest use authMiddleware inline

// An unknown /api path is a 404, never the SPA's index.html
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

// Serve client static files in production
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../../client/dist');
// Pages, scripts and styles go out compressed (never /api: answered above).
// The host's edge may compress too; where it does, this costs nothing
app.use(compression());
// Build files carry a hash of their contents in their name, so a browser may
// keep one for good and never ask again
app.use('/assets', express.static(path.join(clientDist, 'assets'), { maxAge: '1y', immutable: true, fallthrough: true, etag: true }));
// Background photos keep their names, so a week, then they are checked again
app.use('/wallpapers', express.static(path.join(clientDist, 'wallpapers'), { maxAge: '7d', etag: true }));
// Everything else (index.html, the service worker, the manifest) is checked every time
app.use(express.static(clientDist, { etag: true }));

// SPA fallback — serve index.html for non-API routes
app.get('{/*path}', (req, res) => {
  // A missing service worker is a 404, never the app under the worker's CSP
  if (req.path.toLowerCase() === SERVICE_WORKER_PATH) { res.status(404).end(); return; }
  // A missing build file (an old chunk after a deploy) is a 404 too, never the
  // app's HTML — a browser refuses HTML as a script, and the app reloads instead
  if (req.path.startsWith('/assets/')) { res.status(404).end(); return; }
  res.sendFile(path.join(clientDist, 'index.html'));
});

// Last, so an error from the static files or the fallback above (a malformed
// address, a missing index.html) gets the same plain answer as an API error —
// never Express's own page, which shows a stack trace outside production
app.use(errorHandler);

// Init + periodic cleanup + listen. The shard column comes first: every
// account query reads it, so nothing may run before it exists
try {
  await initShards();
  // Sign-in state every instance shares
  await initSharedState();
} catch (err) {
  console.error('Database setup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}

initSharesTable()
  .then(() => purgeDeadShares())
  .then(count => { if (count > 0) console.log(`Deleted ${count} revoked/expired share(s)`); })
  .catch(err => console.error('Failed to init shares table:', err instanceof Error ? err.message : err));
initPasskeysTable().catch(err => console.error('Failed to init passkeys table:', err instanceof Error ? err.message : err));
// A passkey is tied for good to the domain it was made on: say so when that would be localhost in production
{
  const { rpID } = webauthnConfig();
  if (process.env.NODE_ENV !== 'development' && (rpID === 'localhost' || (!process.env.APP_URL && !process.env.CLIENT_URL && !process.env.WEBAUTHN_RP_ID))) {
    console.warn(`Passkeys: no site address is configured (APP_URL, CLIENT_URL or WEBAUTHN_RP_ID), so passkeys would be tied to "${rpID}" and fail to verify. Set APP_URL to the app's https address.`);
  }
}
initTrustedDevicesTable()
  .then(() => purgeExpiredTrustedDevices())
  .catch(err => console.error('Failed to init trusted browsers table:', err instanceof Error ? err.message : err));
// The stored-key Remember me is gone: its grants (device secrets, sealed) go too
mainDb.$executeRawUnsafe('DROP TABLE IF EXISTS public.remember_grants')
  .catch(err => console.error('Failed to drop remember_grants:', err instanceof Error ? err.message : err));
initPublicShelvesTable().catch(err => console.error('Failed to init public shelves table:', err instanceof Error ? err.message : err));
initAnalyticsTable().catch(err => console.error('Failed to init analytics table:', err instanceof Error ? err.message : err));
initAiChatTable().catch(err => console.error('Failed to init AI chat table:', err instanceof Error ? err.message : err));
// The anonymous AI user id is only as stable as its key: derived from another
// secret, rotating that secret (the database password, say) changes every id
if (process.env.NODE_ENV !== 'development' && !process.env.AI_USER_ID_SECRET?.trim()) {
  console.warn('AI_USER_ID_SECRET is not set: anonymous AI user ids are derived from another server secret and change if it does. Set it (the same on every instance)');
}
initConsentTable().catch(err => console.error('Failed to init consent table:', err instanceof Error ? err.message : err));
initRekeyTable().catch(err => console.error('Failed to init re-key table:', err instanceof Error ? err.message : err));
initAppNoticeTable().catch(err => console.error('Failed to init notice table:', err instanceof Error ? err.message : err));
initBetaTable().catch(err => console.error('Failed to init beta table:', err instanceof Error ? err.message : err));
checkStoredCredentials().then(({ recoverySealed, outdated, sessionsRevoked }) => {
  if (recoverySealed) console.log(`Credential check: ${recoverySealed} recovery check(s) sealed`);
  if (outdated.length) {
    console.warn(`Credential check: ${outdated.length} account(s) still on a pre-upgrade password hash can only sign in by recovery (npm run migrate:phase2-status shows how many per account); ${sessionsRevoked} session(s) signed out`);
  }
}).catch(err => console.error('Credential check failed:', err instanceof Error ? err.message : err));
sealStoredTotpSecrets().then(({ sealed, readable, unopenable }) => {
  if (sealed) console.log(`Credential check: ${sealed} authenticator secret(s) sealed`);
  if (unopenable) console.error(`SECRETS_ENCRYPTION_KEY is missing or invalid (it must be 32 bytes, base64): ${unopenable} account(s) have an authenticator secret sealed with it, so their codes can't be checked here (backup codes still work). Set the same key as the server that sealed them`);
  if (readable) console.warn(`SECRETS_ENCRYPTION_KEY is not set: ${readable} account(s) have their authenticator secret stored readable — set the key to seal them`);
}).catch(err => console.error('Authenticator secret check failed:', err instanceof Error ? err.message : err));
cleanupSessions().then(count => {
  if (count > 0) console.log(`Cleaned up ${count} expired/revoked sessions`);
}).catch(() => {});

checkBackupLockCapacity().catch(err => console.error('Backup lock check failed:', err instanceof Error ? err.message : err));

setInterval(() => {
  cleanupSessions().catch(() => {});
  purgeDeadShares().catch(() => {});
  purgeExpiredTrustedDevices().catch(() => {});
  checkBackupLockCapacity().catch(() => {});
  sharedState.sweep().catch(() => {});
}, 6 * 60 * 60 * 1000);

// Lockouts, single-use codes and pending sign-ins kept in this process only:
// right for one instance, wrong the moment there are two
if (process.env.NODE_ENV === 'production' && !SHARED_STATE_IN_POSTGRES) {
  console.warn('SHARED_STATE=memory in production: sign-in limits and single-use codes are kept per instance. Remove it unless this is the only instance.');
}

const server = app.listen(typeof PORT === 'string' ? parseInt(PORT, 10) : PORT, HOST, () => {
  console.log(`Chronicles running on ${HOST}:${PORT}`);
});
// A proxy keeps its connections to us open and reuses them. Node's default (5 s)
// closes them first, and a request sent into a closing socket is lost — a save
// the client can't tell landed or not. Stay open longer than the proxy does
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// A body that drips in must not hold a write slot for the default five minutes
server.requestTimeout = 120_000;

// A deploy or restart: stop taking requests, let the ones under way finish
// (a save, an import batch, a re-key batch), close the database, then leave
let stopping = false;
function shutDown(signal: string): void {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: finishing requests under way, then stopping`);
  const giveUp = setTimeout(() => process.exit(1), 25_000);
  giveUp.unref();
  server.close(() => {
    Promise.allSettled([disconnectShards(), mainDb.$disconnect()]).then(() => process.exit(0));
  });
  // Connections with nothing under way go now, so close() can finish
  server.closeIdleConnections();
}
process.on('SIGTERM', () => shutDown('SIGTERM'));
process.on('SIGINT', () => shutDown('SIGINT'));
// A promise nobody caught must not take the server down, nor pass unseen
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason instanceof Error ? reason.message : 'Unknown error');
});

export default app;
