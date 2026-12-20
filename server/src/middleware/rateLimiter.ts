import crypto from 'crypto';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, Response, NextFunction } from 'express';
import { sharedRateLimitStore } from '../services/sharedState.js';
import { releaseWhenSettled } from './slot.js';

/**
 * General auth rate limiter — login, register, salt lookups
 * 20 requests per 15-minute window per IP
 */
export const authLimiter = rateLimit({
  store: sharedRateLimitStore('auth'),
  windowMs: 15 * 60 * 1000,
  // A sign-in with 2FA takes two (password, then code)
  max: 36,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Strict rate limiter — password recovery, password change, 2FA, delete…
 * 5 requests per 15-minute window per IP **per route**: one shared count meant
 * a couple of typos changing the password also blocked turning on 2FA
 */
export const strictLimiter = rateLimit({
  store: sharedRateLimitStore('strict'),
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  // Keyed by the matched route, not the raw path: Express matches routes
  // case-insensitively and ignores a trailing slash, so /Change-Password/
  // must share /change-password's bucket
  keyGenerator: (req) => `${ipKeyGenerator(req.ip || 'unknown')}:${req.method} ${(req.baseUrl + (req.route?.path ?? req.path)).toLowerCase().replace(/\/+$/, '')}`,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Sign-up limiter — 10 attempts per hour per IP.
 * Sign-up has to say when an email is already registered (there's no email
 * verification step that could hide it), so this keeps anyone from using it
 * to check lots of addresses. A real person signs up once.
 */
export const registerLimiter = rateLimit({
  store: sharedRateLimitStore('register'),
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-up attempts, please try again later' },
});

/**
 * Authenticated API rate limiter — per-user throttling for data endpoints.
 * Unlike the limits above it stays in each instance's memory: it runs on
 * every request, and it's a coarse abuse cap rather than a security control,
 * so with N instances an account can make up to N × max.
 * 1500 requests per 15-minute window per user (falls back to IP if unauthenticated).
 * Normal use of the SPA plus bulk actions (imports, bulk edits, dose → Meals
 * sync) must stay well under this; 300 was low enough to lock real users out.
 * Apply AFTER authMiddleware so req.auth is populated
 */
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const auth = (req as Request).auth;
    // The Chronicles AI app counts apart from the account's browsers, so a
    // busy app can never use up the requests the owner's own pages need
    if (auth) return auth.assistant ? `${auth.accountId}:assistant` : String(auth.accountId);
    return ipKeyGenerator(req.ip || 'unknown');
  },
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Requests answered 401, per IP, in this process. Checking a session is a
 * database lookup that ran before any limit (the per-account limit above only
 * starts once a session checks out), so a flood of made-up tokens could keep
 * the small connection pool busy. Only refused requests count: someone signed
 * in never adds to it, and an expired session or a few mistyped passwords stay
 * far below it. Past it, the address is answered 429 before any lookup.
 */
export const failedAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * A coarse cap per address on everything under /api, in this instance's memory,
 * before any body is read: the 1 MB JSON parser runs for requests no other
 * limiter counts (an unknown path, the health check — answered 404 or 200,
 * never the 401 failedAuthLimiter counts), so without it a stranger could keep
 * the event loop busy parsing. Far above what a page does (a full load is a
 * few dozen requests) or an office behind one address.
 */
export const floodLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * ICS feed rate limiter — public calendar feed fetches. Apple fetches every
 * subscriber's feed from a few shared servers, so a per-IP limit meant one busy
 * fetcher locked everyone's feed out. The real limit is per feed: 60 fetches /
 * 15 min per token (a calendar polls every few minutes), keyed by the token's
 * SHA-256 so the shared store never holds the token itself. A generous per-IP
 * backstop (3000 / 15 min) still stops one address hammering many tokens — a
 * token is 256 random bits, so guessing one isn't the concern.
 */
const icsFeedIpLimiter = rateLimit({
  store: sharedRateLimitStore('ics-ip'),
  windowMs: 15 * 60 * 1000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});
const icsFeedTokenLimiter = rateLimit({
  store: sharedRateLimitStore('ics'),
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => crypto.createHash('sha256')
    .update(String(req.params.token ?? '').replace(/\.ics$/i, '').toLowerCase()).digest('hex'),
  message: { error: 'Too many requests, please try again later' },
});
/** Per-IP backstop, then per feed token. Mount on a route with a `:token` param. */
export function icsFeedLimiter(req: Request, res: Response, next: NextFunction): void {
  icsFeedIpLimiter(req, res, (err?: unknown) => {
    if (err) { next(err); return; }
    void icsFeedTokenLimiter(req, res, next);
  });
}

/**
 * Public shelf page lookups — a shelf is meant to be opened by many people
 * and each page of it is one request, so this is far roomier than the share
 * limiter (a token is 192 random bits; guessing one isn't the concern). The
 * route answers a repeat visit with a 304 when nothing changed (private, no-cache + ETag).
 */
export const publicShelfLimiter = rateLimit({
  store: sharedRateLimitStore('public-shelf'),
  windowMs: 15 * 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Share lookup rate limiter — public share token lookups
 * 30 requests per 15-minute window per IP to prevent brute-force
 */
export const shareLimiter = rateLimit({
  store: sharedRateLimitStore('share'),
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Landing page limiter — beta applications and waitlist sign-ups.
 * 10 per hour per IP: a person submits once or twice; this stops list stuffing.
 */
export const betaLimiter = rateLimit({
  store: sharedRateLimitStore('beta'),
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-ups from here, please try again later' },
});

/**
 * Declined AI requests reported by the apps (POST /api/ai-chat/refusal): a
 * minute apart on average is far more than real use, where one message counts
 * once. Per account and app, in this instance's memory — a coarse cap.
 */
export const aiRefusalLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const auth = (req as Request).auth;
    if (auth) return `${auth.accountId}${auth.assistant ? ':assistant' : ''}:ai-refusal`;
    return ipKeyGenerator(req.ip || 'unknown');
  },
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Turning the assistant's AI store on or off (POST / DELETE /api/ai/enable):
 * each one may create or drop its tables, so an account can't churn the
 * database's catalog with it. A person flips Extended a few times at most.
 * Per account, in this instance's memory (only the person's own sessions may
 * call these: the AI app can't, services/assistant.ts).
 */
export const aiStoreSwitchLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const auth = (req as Request).auth;
    if (auth) return `${auth.accountId}:ai-store-switch`;
    return ipKeyGenerator(req.ip || 'unknown');
  },
  message: { error: 'Too many requests, please try again later' },
});

/**
 * Ids the Chronicles AI app reserves for new entries and topics. An account
 * holds only so many reservations (the oldest dropped first), so without a cap
 * the app could push out the ones the owner's browser is holding. Browser
 * sessions are never counted. Per account, in this instance's memory.
 */
export function assistantIdLimiter(name: string, perHour: number) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    max: perHour,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => !(req as Request).auth?.assistant,
    keyGenerator: (req) => `${(req as Request).auth?.accountId}:assistant:${name}`,
    message: { error: 'Too many requests, please try again later' },
  });
}

/** Public bug reports (sent on to support by email): a handful an hour per IP */
export const bugReportLimiter = rateLimit({
  store: sharedRateLimitStore('bug-report'),
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reports from here. Please try again in an hour.' },
});

/**
 * Writes (anything but GET / HEAD) running or queued at once per account, in
 * this process. One account's writes wait in `withTenantLock`'s queue each
 * holding its parsed body (up to 5 MB on entries), so without a cap a burst of
 * concurrent saves well under `apiLimiter` could hold gigabytes. Normal use
 * (autosave, dose ticks, an import's 50-entry batches) stays far below it.
 */
export const MAX_WRITES_IN_FLIGHT = 16;
const writesInFlight = new Map<string, number>();

export function writeGate(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth || req.method === 'GET' || req.method === 'HEAD') return next();
  // The Chronicles AI app has slots of its own (see apiLimiter): its saves never hold up the owner's
  const accountId = req.auth.assistant ? `${req.auth.accountId}:assistant` : String(req.auth.accountId);
  const n = writesInFlight.get(accountId) ?? 0;
  if (n >= MAX_WRITES_IN_FLIGHT) {
    res.set('Retry-After', '2');
    res.status(429).json({ error: 'Too many saves at once. Try again in a moment.' });
    return;
  }
  writesInFlight.set(accountId, n + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const left = (writesInFlight.get(accountId) ?? 1) - 1;
    if (left <= 0) writesInFlight.delete(accountId);
    else writesInFlight.set(accountId, left);
  };
  releaseWhenSettled(res, release);
  next();
}
