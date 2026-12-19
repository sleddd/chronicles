import type { Prisma } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import { ASSISTANT_DEVICE, assistantAllowedForEmail, loadAiPrivacy } from '../services/assistant.js';
import { PENDING_2FA, beginSignIn, cancelSignIns, forgetPendingAssistant, forgetPendingPasskey, pendingIsAssistant, pendingPasskeyOf, rememberPendingAssistant, rememberPendingPasskey, signInStillWanted } from './authState.js';
import bcrypt, { HasherBusyError } from '../services/passwordHasher.js';
import crypto from 'crypto';
import { promisify } from 'util';
import { generateSecret, generateSync, verifySync, generateURI } from 'otplib';
import QRCode from 'qrcode';
import { prisma } from '../db/prisma.js';
import { isApproved, onBetaList, spendInvite } from '../db/betaQueries.js';
import { registerTenant, deleteAccountById } from '../db/schemaManager.js';
import { revokeGoogleAccess } from '../services/googleRevoke.js';
import { createSession, revokeSession, revokeAllSessions, authMiddleware, revokeBrowserSession } from '../middleware/auth.js';
import { issueConfirmToken, takeConfirmToken } from '../services/confirmTokens.js';
import { trustDevice, useTrustedDevice, forgetTrustToken, forgetAllTrustedDevices, listTrustedDevices, forgetTrustedDevice, TRUST_DAYS } from '../db/trustedDeviceQueries.js';
import { parseId } from '../middleware/parseId.js';
import { sharedState, resetSharedStateForTests } from '../services/sharedState.js';
import { encryptToken, decryptToken, isTokenCryptoConfigured } from '../services/tokenCrypto.js';
import { apiLimiter, authLimiter, strictLimiter, registerLimiter } from '../middleware/rateLimiter.js';
import { registerSchema, loginSchema, changePasswordSchema, rekeyFinishSchema, rekeyClaimSchema, changeEmailSchema, saveRecoveryKeySchema, recoverSchema, recoveryWrapSchema, emailSchema, twoFALoginSchema, enable2FASchema, disable2FASchema, deleteAccountSchema, keyWrapSchema, normalizeEmail, type ConfirmAction } from '@chronicles/shared';
import { logSecurityEvent } from '../utils/securityLogger.js';
import { previewField } from '../services/previews.js';
import { networkKey } from '../services/networkKey.js';
import { findAccountPasskey } from '../db/passkeyQueries.js';
import { clearAssistantChanges } from '../db/assistantHistory.js';
import { insertRekey, getRekey, dropFinishedRekey, finishRekey, claimRekey } from '../db/rekeyQueries.js';

// Sign-in state every instance shares (services/sharedState.ts: Postgres by
// default): pending 2FA sign-ins (kept by the token's hash), the last TOTP
// step each account used, and the lockout counters below
const PENDING_2FA_TTL_MS = 5 * 60 * 1000;
const TOTP_STEP = 'totp_step';
const TWO_FA_FAILURES = 'fail_2fa';
const TWO_FA_STRIKES = 'strike_2fa';
const TWO_FA_LONG_LOCK = 'lock_2fa';
const TWO_FA_DAILY = 'day_2fa';
const LOGIN_FAILURES = 'fail_login';
const CONFIRM_FAILURES = 'fail_confirm';
const PASSWORD_STRIKES = 'strike_pw';
const PASSWORD_LONG_LOCK = 'lock_pw';
const PASSWORD_DAILY = 'day_pw';
const EMAIL_CHANGES = 'email_change';
// The brake behind the per-network buckets: how many distinct networks locked
// an email's (or an account's 2FA) strangers' buckets today, and which
const LOGIN_NET_LOCKS = 'netlock_pw';
const LOGIN_NET_SEEN = 'netseen_pw';
const TWO_FA_NET_LOCKS = 'netlock_2fa';
const TWO_FA_NET_SEEN = 'netseen_2fa';
// …and every stranger's wrong password / code today, whichever network it came from
const LOGIN_STRANGER_FAILS = 'strangerfail_pw';
const TWO_FA_STRANGER_FAILS = 'strangerfail_2fa';
// Networks the account has fully signed in from: they still get past the brake
const KNOWN_NETWORKS = 'known_net';

const scrypt = promisify(crypto.scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

// Backup codes are salted + scrypt-hashed (48 bits of entropy is too little for
// a bare SHA-256 to survive a database leak). Older codes stored as plain
// SHA-256 hex still verify until they're used or replaced — they can't be
// re-hashed without the codes themselves.
async function hashBackupCode(code: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(code, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function findBackupCode(code: string, stored: string[]): Promise<number> {
  const legacy = crypto.createHash('sha256').update(code).digest();
  for (let i = 0; i < stored.length; i++) {
    const entry = stored[i];
    if (entry.startsWith('scrypt$')) {
      const [, saltHex, hashHex] = entry.split('$');
      const expected = Buffer.from(hashHex ?? '', 'hex');
      const actual = await scrypt(code, Buffer.from(saltHex ?? '', 'hex'), 32);
      if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) return i;
    } else {
      const expected = Buffer.from(entry, 'hex');
      if (expected.length === legacy.length && crypto.timingSafeEqual(expected, legacy)) return i;
    }
  }
  return -1;
}

// The TOTP secret is encrypted at rest with the server secrets key when one is
// configured. Base32 secrets never contain ':', which marks the encrypted form.
// Bound to the account, so a sealed secret copied onto another account's row
// doesn't open there; older unbound ones are re-sealed at startup.
const totpAad = (accountId: number) => `totp:${accountId}`;

function sealTotpSecret(secret: string, accountId: number): string {
  return isTokenCryptoConfigured() ? encryptToken(secret, totpAad(accountId)) : secret;
}

function openTotpSecret(stored: string, accountId: number): string {
  return stored.includes(':') ? decryptToken(stored, totpAad(accountId)) : stored;
}

/** Whether this server's key opens a sealed authenticator secret */
function canOpenTotpSecret(stored: string, accountId: number): boolean {
  if (!isTokenCryptoConfigured()) return false;
  try { openTotpSecret(stored, accountId); return true; } catch { return false; }
}

// Replay protection: a TOTP code is accepted at most once (its time step must
// be newer than the last one used — raised atomically, so two instances can't
// both accept it). A day is far longer than any code's window.
const TOTP_STEP_TTL_MS = 24 * 60 * 60 * 1000;

// Accept the code one 30-second step either side of now (RFC 6238's
// recommended allowance), for a phone clock a little off or a code typed as
// it rolled over. otplib's default is 0 — only the exact step — which refused
// good codes. The step that matched is still the one replay protection raises.
const TOTP_TOLERANCE_SECONDS = 30;

// Per-account cap on wrong second-factor codes, on top of the per-IP limits,
// so guesses spread across many IPs still run out
const TWO_FA_MAX_FAILURES = 10;
const TWO_FA_LOCK_MS = 15 * 60 * 1000;
// Repeat offenders: the third 15-minute lock within a day locks 2FA for a day,
// so a patient guesser gets ~15 codes a day per account instead of ~480
const TWO_FA_MAX_STRIKES = 3;
const TWO_FA_STRIKE_WINDOW_MS = 24 * 60 * 60 * 1000;
const TWO_FA_LONG_LOCK_MS = 24 * 60 * 60 * 1000;
// …and every wrong code counts toward the day's total too. Strikes alone are
// earned only by the attempt that fills a window: stopping one short of the
// cap and waiting for the window to lapse never struck, which left ~860 codes
// a day. As many wrong codes in a day as three locks' worth lock it for a day.
const TWO_FA_MAX_DAILY_FAILURES = TWO_FA_MAX_FAILURES * TWO_FA_MAX_STRIKES;

/** A wrong code: count it toward the day's total, and lock for a day once that's reached (true). */
async function countTwoFAFailure(accountId: number, bucket: string): Promise<boolean> {
  const { count } = await sharedState.hit(TWO_FA_DAILY, bucket, TWO_FA_STRIKE_WINDOW_MS);
  if (count >= TWO_FA_MAX_DAILY_FAILURES) {
    await sharedState.hit(TWO_FA_LONG_LOCK, bucket, TWO_FA_LONG_LOCK_MS);
    logSecurityEvent('2fa_locked_long', { accountId, details: { failuresToday: count } });
    return true;
  }
  return false;
}

/*
 * The brake behind per-network buckets. Strangers' wrong passwords (per email)
 * and wrong codes (per account) count per network (`networkKey`: an IPv4 /24,
 * an IPv6 /48), so one IP or one network can only lock itself out — never the
 * owner signing in from elsewhere. Guesses spread over many networks are still
 * bounded: once `networks` distinct networks have each locked their bucket
 * within a day, strangers are refused for that email / account until the day
 * that started with the first of those locks is over. The window is fixed from
 * that first lock (`hit` never extends it) and nothing is counted while the
 * brake holds, so it can't be renewed forever.
 *
 * Locks alone can be dodged: a guesser who stops one short of the cap on each
 * network (9 in a window, 29 in a day) never locks a bucket, and so never
 * counted toward the brake at all — 29 guesses a day from each of thousands
 * of networks. So every stranger's wrong guess also counts toward one total
 * for the email / account (`fails`, the same day's window), and the brake
 * engages at `maxFails` whether or not any network ever locked: a little more
 * than the networks it takes would have spent locking (so a guesser who does
 * lock is stopped by the locks, as before, and logged once).
 *
 * The brake never stops the owner: known devices and signed-in sessions keep
 * their own buckets, and a network the account has fully signed in from in the
 * last 90 days (`knownNetwork`) is let through to its usual per-network limit —
 * so a pool of proxies can't lock the owner out of a new browser at home.
 */
const BRAKE_WINDOW_MS = 24 * 60 * 60 * 1000;

interface Brake {
  /** Distinct networks that have locked a bucket today, per scope */
  locks: string;
  /** Which networks have been counted today (`<scope>:<net>`) */
  seen: string;
  /** How many networks engage it */
  networks: number;
  /** Every stranger's wrong guess today, per scope */
  fails: string;
  /** How many of those engage it, however they are spread */
  maxFails: number;
  /** For the security log */
  name: string;
}
const LOGIN_BRAKE: Brake = { locks: LOGIN_NET_LOCKS, seen: LOGIN_NET_SEEN, networks: 20, fails: LOGIN_STRANGER_FAILS, maxFails: 240, name: 'password' };
// Lower for codes: a stranger at the code screen already has the password
const TWO_FA_BRAKE: Brake = { locks: TWO_FA_NET_LOCKS, seen: TWO_FA_NET_SEEN, networks: 5, fails: TWO_FA_STRANGER_FAILS, maxFails: 60, name: '2fa' };

/** The brake is engaged for this scope (an email, or an account id for 2FA). */
async function brakeEngaged(brake: Brake, scope: string): Promise<boolean> {
  return (await sharedState.locked(brake.locks, scope, brake.networks))
    || sharedState.locked(brake.fails, scope, brake.maxFails);
}

/** A stranger's wrong guess: counted toward the scope's total for the day, whichever network it came from. */
async function noteStrangerFailure(brake: Brake, scope: string, accountId: number | null): Promise<void> {
  const { count } = await sharedState.hit(brake.fails, scope, BRAKE_WINDOW_MS);
  if (count === brake.maxFails) {
    logSecurityEvent('signin_brake_engaged', { ...(accountId !== null && { accountId }), details: { brake: brake.name, failures: count } });
  }
}

/** A stranger's network bucket just locked: count the network (once a day) toward the brake. */
async function noteNetworkLock(brake: Brake, scope: string, net: string, accountId: number | null): Promise<void> {
  const first = await sharedState.hit(brake.seen, `${scope}:${net}`, BRAKE_WINDOW_MS);
  if (first.count !== 1) return;
  const { count } = await sharedState.hit(brake.locks, scope, BRAKE_WINDOW_MS);
  // Logged once, as it engages: a targeted attack shows in the security log
  if (count === brake.networks) {
    logSecurityEvent('signin_brake_engaged', { ...(accountId !== null && { accountId }), details: { brake: brake.name, networks: count } });
  }
}

// Known networks are kept by an HMAC of account and network under a server
// key, never the address: there are only ~16 million IPv4 /24s, so a plain
// hash in a copy of the database could be reversed by trying them all
const KNOWN_NETWORK_KEY = serverKey('chronicles:known-network');
const KNOWN_NETWORK_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const knownNetworkToken = (accountId: number, net: string) =>
  crypto.createHmac('sha256', KNOWN_NETWORK_KEY).update(`${accountId}|${net}`).digest('hex');

/** A sign-in fully succeeded from here: this network gets past the brake for 90 days. Never fails the sign-in. */
export function rememberSignInNetwork(req: Request, accountId: number): void {
  const net = networkKey(req.ip);
  if (net === '?') return;
  sharedState.putToken(KNOWN_NETWORKS, knownNetworkToken(accountId, net), accountId, KNOWN_NETWORK_TTL_MS)
    .catch(err => console.error('Remember sign-in network error:', err instanceof Error ? err.message : 'Unknown error'));
}

/** Whether the account has fully signed in from this network in the last 90 days. */
async function knownNetwork(accountId: number, net: string): Promise<boolean> {
  if (net === '?') return false;
  return (await sharedState.getToken(KNOWN_NETWORKS, knownNetworkToken(accountId, net))) === accountId;
}

/** After a password change or recovery: only the network it was done from stays known. */
async function resetKnownNetworks(req: Request, accountId: number): Promise<void> {
  await sharedState.deleteTokensForAccount(KNOWN_NETWORKS, accountId);
  rememberSignInNetwork(req, accountId);
}

/** The account id of a strangers' per-network 2FA bucket (`<id>:n:<net>`), else null. */
function strangerTwoFAScope(bucket: string): { accountId: number; net: string } | null {
  const m = /^(\d+):n:(.+)$/.exec(bucket);
  return m ? { accountId: Number(m[1]), net: m[2] } : null;
}

/** A stranger at the code screen, refused by the account's brake (never one on a known network). */
async function twoFABrakeHolds(bucket: string): Promise<boolean> {
  const stranger = strangerTwoFAScope(bucket);
  if (!stranger || !(await brakeEngaged(TWO_FA_BRAKE, String(stranger.accountId)))) return false;
  return !(await knownNetwork(stranger.accountId, stranger.net));
}

/**
 * Wrong codes count per bucket, like wrong passwords at sign-in: a signed-in
 * session (a password-confirmed action) and a known device (the code screen
 * after signing in on a browser that signed in before) each get their own, and
 * everyone else shares the account's. Someone holding a phished password can
 * then lock only the strangers' bucket — not the owner's own browsers, where
 * they still need to change the password and recover. A session or a known
 * device can only be had by passing 2FA once, so the extra buckets don't give
 * a guesser more tries: the device cookie is signed over the account's 2FA
 * state (`deviceMac`), so one handed out before 2FA was turned on — when a
 * password alone earned it, as many times as wanted — stops verifying the
 * moment it is.
 */
function twoFABucket(req: Request, account: DeviceAccount): string {
  if (req.auth?.accountId === account.id) return `${account.id}:s:${req.auth.selector}`;
  const nonce = knownDeviceNonce(req, account);
  // Strangers count per network, behind the account's brake (noteNetworkLock)
  return nonce ? `${account.id}:d:${nonce}` : `${account.id}:n:${networkKey(req.ip)}`;
}

/**
 * Recovery's own bucket: reaching its code step needs the recovery key, so
 * someone who only phished the password (and filled the strangers' buckets at
 * sign-in) can't use that to block recovery with a backup code.
 */
const recoveryTwoFABucket = (accountId: number) => `${accountId}:r`;

/** Which 2FA lock the bucket is under, if any. */
async function twoFALock(bucket: string): Promise<'long' | 'short' | null> {
  if (await sharedState.locked(TWO_FA_LONG_LOCK, bucket, 1)) return 'long';
  if (await twoFABrakeHolds(bucket)) return 'long';
  if (await sharedState.locked(TWO_FA_FAILURES, bucket, TWO_FA_MAX_FAILURES)) return 'short';
  return null;
}

const twoFALockMessage = (lock: 'long' | 'short') => lock === 'long'
  ? 'Too many incorrect codes. Two-factor sign-in is locked for 24 hours.'
  : 'Too many incorrect codes. Try again in 15 minutes.';

/** A wrong code just locked the account: count the strike, and lock for a day on the third. */
async function strikeTwoFALock(accountId: number, bucket: string): Promise<void> {
  const { count } = await sharedState.hit(TWO_FA_STRIKES, bucket, TWO_FA_STRIKE_WINDOW_MS);
  if (count >= TWO_FA_MAX_STRIKES) {
    await sharedState.hit(TWO_FA_LONG_LOCK, bucket, TWO_FA_LONG_LOCK_MS);
    logSecurityEvent('2fa_locked_long', { accountId, details: { strikes: count } });
  } else {
    logSecurityEvent('2fa_locked', { accountId, details: { strikes: count } });
  }
}

/**
 * When 2FA is turned on or off, or the account is deleted: a fresh count,
 * replay guard and locks — in every bucket the account has (its own, and each
 * session's and known device's, `<id>:s:…` / `<id>:d:…`), so a lock earned
 * against the old authenticator doesn't outlive it.
 */
async function clearTwoFAState(accountId: number): Promise<void> {
  await Promise.all([
    sharedState.clearForAccount(TWO_FA_FAILURES, accountId),
    sharedState.clear(TOTP_STEP, String(accountId)),
    sharedState.clearForAccount(TWO_FA_STRIKES, accountId),
    sharedState.clearForAccount(TWO_FA_LONG_LOCK, accountId),
    sharedState.clearForAccount(TWO_FA_DAILY, accountId),
    sharedState.clear(TWO_FA_NET_LOCKS, String(accountId)),
    sharedState.clear(TWO_FA_STRANGER_FAILS, String(accountId)),
    sharedState.clearForAccount(TWO_FA_NET_SEEN, accountId),
  ]);
}

// Per-email cap on wrong passwords, on top of the per-IP limit, so guesses
// spread across many IPs still run out. Keyed by the normalized email whether
// or not an account exists, so a lockout never reveals which emails are real.
const LOGIN_MAX_FAILURES = 10;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

/** Tests only: clear every sign-in record (pending 2FA sign-ins, used
 *  authenticator steps, 2FA and password failure counters) so one test's state
 *  can never leak into the next. Never called by the app. */
export function resetAuthStateForTests(): void {
  resetSharedStateForTests();
}

/**
 * Count a sign-in attempt before the password is checked (bcrypt takes a
 * while, and parallel requests mustn't all pass the lock in that time).
 * Returns false when this bucket is locked. A correct password clears it.
 */
// Repeat offenders, as for 2FA codes: the third 15-minute password lock within
// a day locks that bucket for a day, so guessing from rotating IPs gets ~30
// passwords a day per bucket instead of ~960, for as long as it keeps going
const PASSWORD_MAX_STRIKES = 3;
const PASSWORD_STRIKE_WINDOW_MS = 24 * 60 * 60 * 1000;
const PASSWORD_LONG_LOCK_MS = 24 * 60 * 60 * 1000;

/** The attempt number (1-based) when the bucket has room, else null (locked). */
async function claimPasswordAttempt(failures: string, key: string, max: number, lockMs: number): Promise<number | null> {
  if (await sharedState.locked(PASSWORD_LONG_LOCK, `${failures}:${key}`, 1)) return null;
  const n = await sharedState.attempt(failures, key, max, lockMs);
  return n <= max ? n : null;
}

/**
 * A wrong password on attempt `n`: when it was the one that locked the bucket,
 * count a strike. True when the bucket is locked now (for 15 minutes or a day).
 */
async function passwordFailed(failures: string, key: string, n: number, max: number): Promise<boolean> {
  const id = `${failures}:${key}`;
  let locked = false;
  // Every wrong password counts toward the day's total: strikes alone are
  // earned only by the attempt that fills a window, so stopping one short of
  // the cap and waiting for the window to lapse never struck. The long lock's
  // window is fixed from this hit and nothing is counted while it holds, so
  // it ends a day later however long the guessing goes on
  const today = await sharedState.hit(PASSWORD_DAILY, id, PASSWORD_STRIKE_WINDOW_MS);
  if (today.count >= max * PASSWORD_MAX_STRIKES) {
    await sharedState.hit(PASSWORD_LONG_LOCK, id, PASSWORD_LONG_LOCK_MS);
    locked = true;
  }
  if (n !== max) return locked;
  const { count } = await sharedState.hit(PASSWORD_STRIKES, id, PASSWORD_STRIKE_WINDOW_MS);
  if (count >= PASSWORD_MAX_STRIKES) await sharedState.hit(PASSWORD_LONG_LOCK, id, PASSWORD_LONG_LOCK_MS);
  return true;
}

/** Where a sign-in attempt's wrong password counts (`loginFailureKey`). */
interface LoginBucket {
  /** The bucket: `<email>#<device nonce>` for a known device, else `<email>@<network>` */
  key: string;
  email: string;
  /** The stranger's network; null for a known device (no brake) */
  net: string | null;
}

async function claimLoginAttempt(bucket: LoginBucket): Promise<number | null> {
  // Many networks have each locked this email's strangers' buckets today:
  // strangers wait, unless the account has signed in from this network before
  if (bucket.net && await brakeEngaged(LOGIN_BRAKE, bucket.email)) {
    const account = await prisma.account.findUnique({ where: { email: bucket.email }, select: { id: true } });
    if (!account || !(await knownNetwork(account.id, bucket.net))) return null;
  }
  return claimPasswordAttempt(LOGIN_FAILURES, bucket.key, LOGIN_MAX_FAILURES, LOGIN_LOCK_MS);
}

async function loginFailed(bucket: LoginBucket, n: number, accountId: number | null): Promise<void> {
  const locked = await passwordFailed(LOGIN_FAILURES, bucket.key, n, LOGIN_MAX_FAILURES);
  if (bucket.net) await noteStrangerFailure(LOGIN_BRAKE, bucket.email, accountId);
  if (locked && bucket.net) await noteNetworkLock(LOGIN_BRAKE, bucket.email, bucket.net, accountId);
}

// Cap on wrong passwords at the password-confirmed actions (change password or
// email, recovery key, key wrap, 2FA, delete account), on top of the per-IP
// limit, so a stolen session can't be used to guess the password from many
// IPs. Counted before the check, like sign-in — and per session, like wrong
// 2FA codes: counted per account, someone holding a stolen session could lock
// the owner out of changing the password (the way to end that session's use)
// with 30 wrong guesses a day. A session can only be had with the password, so
// separate buckets don't give a guesser more tries.
const CONFIRM_MAX_FAILURES = 10;
const CONFIRM_LOCK_MS = 15 * 60 * 1000;

/** The password-confirm bucket of the session making this request. */
export const confirmKey = (req: Request): string => `${req.auth!.accountId}:s:${req.auth!.selector}`;

// Per-account cap on email changes, counting every try
const EMAIL_CHANGE_MAX = 5;
const EMAIL_CHANGE_WINDOW_MS = 60 * 60 * 1000;

function claimConfirmAttempt(key: string): Promise<number | null> {
  return claimPasswordAttempt(CONFIRM_FAILURES, key, CONFIRM_MAX_FAILURES, CONFIRM_LOCK_MS);
}

/**
 * Check an authenticator code or a backup code. A used backup code is removed.
 * Returns which factor matched, or null.
 */
async function verifySecondFactor(
  account: { id: number; totpSecret: string; totpBackupCodes: string[] },
  code: string,
  bucket: string,
): Promise<'totp' | 'backup' | null> {
  // Counted (atomically, across instances) before the check, so concurrent
  // guesses can't slip past the cap. Exactly one attempt sees the count reach
  // the cap: if its code is wrong, that's the moment the lock triggered
  if (await sharedState.locked(TWO_FA_LONG_LOCK, bucket, 1)) return null;
  if (await twoFABrakeHolds(bucket)) return null;
  // A sealed secret this server can't open (SECRETS_ENCRYPTION_KEY missing, e.g. a
  // dev server on the live database): every authenticator code would fail, and
  // counting them would lock the owner out everywhere. Refuse as a server error
  // instead, uncounted. Backup codes don't need the key, so they still work.
  // The same goes for a key that isn't the one that sealed it (a different
  // SECRETS_ENCRYPTION_KEY): opening fails, and that is no wrong code either.
  if (/^\d{6}$/.test(code) && account.totpSecret.includes(':') && !canOpenTotpSecret(account.totpSecret, account.id)) {
    throw new Error('SECRETS_ENCRYPTION_KEY is missing or is not the key that sealed this authenticator secret');
  }
  const attempt = await sharedState.attempt(TWO_FA_FAILURES, bucket, TWO_FA_MAX_FAILURES, TWO_FA_LOCK_MS);
  if (attempt > TWO_FA_MAX_FAILURES) return null;
  const factor = await checkSecondFactor(account, code);
  if (factor) await sharedState.clear(TWO_FA_FAILURES, bucket);
  else {
    let locked = await countTwoFAFailure(account.id, bucket);
    if (attempt === TWO_FA_MAX_FAILURES) {
      await strikeTwoFALock(account.id, bucket);
      locked = true;
    }
    const stranger = strangerTwoFAScope(bucket);
    if (stranger) await noteStrangerFailure(TWO_FA_BRAKE, String(stranger.accountId), stranger.accountId);
    if (locked && stranger) await noteNetworkLock(TWO_FA_BRAKE, String(stranger.accountId), stranger.net, stranger.accountId);
  }
  return factor;
}

/**
 * With 2FA on, an account change that could lock the owner out (password,
 * email, recovery key, deleting the account) also needs an authenticator or
 * backup code, so a stolen session plus a phished password isn't enough.
 * Sends the refusal itself; true means go ahead.
 */
export async function secondFactorGate(
  account: { id: number; totpEnabled: boolean; totpSecret: string | null; totpBackupCodes: string[] },
  code: string | undefined,
  req: Request,
  res: Response,
  failedEvent: string,
): Promise<boolean> {
  if (!account.totpEnabled || !account.totpSecret) return true;
  const ip = req.ip;
  const bucket = `${account.id}:s:${req.auth!.selector}`;
  const lock = await twoFALock(bucket);
  if (lock) {
    res.status(429).json({ error: twoFALockMessage(lock) });
    return false;
  }
  if (!code) {
    res.status(401).json({ error: 'Enter the code from your authenticator app or a backup code', requires2FA: true });
    return false;
  }
  const factor = await verifySecondFactor({ id: account.id, totpSecret: account.totpSecret, totpBackupCodes: account.totpBackupCodes }, code, bucket);
  if (!factor) {
    logSecurityEvent(failedEvent, { accountId: account.id, ip, details: { reason: 'bad_code' } });
    res.status(401).json({ error: 'Invalid code', requires2FA: true });
    return false;
  }
  return true;
}

async function checkSecondFactor(
  account: { id: number; totpSecret: string; totpBackupCodes: string[] },
  code: string,
): Promise<'totp' | 'backup' | null> {
  if (/^\d{6}$/.test(code)) {
    let step: number | null = null;
    try {
      const result = verifySync({ token: code, secret: openTotpSecret(account.totpSecret, account.id), epochTolerance: TOTP_TOLERANCE_SECONDS });
      // TOTP results carry timeStep (HOTP's don't — the union covers both)
      if (result.valid && 'timeStep' in result) step = result.timeStep;
    } catch {
      // malformed secret/token — fall through to backup codes
    }
    if (step !== null) {
      // Only the first use of a step (or a later one) wins: a replayed code fails
      if (!(await sharedState.advance(TOTP_STEP, String(account.id), step, TOTP_STEP_TTL_MS))) return null;
      return 'totp';
    }
  }

  const matchIndex = await findBackupCode(code.trim(), account.totpBackupCodes);
  if (matchIndex === -1) return null;
  // Consume atomically: only the request that actually removes the code wins,
  // so two concurrent requests can't both spend the same backup code
  const used = account.totpBackupCodes[matchIndex];
  const consumed = await prisma.$executeRaw`
    UPDATE "accounts" SET totp_backup_codes = array_remove(totp_backup_codes, ${used})
    WHERE id = ${account.id} AND ${used} = ANY(totp_backup_codes)`;
  if (consumed === 0) return null;
  return 'backup';
}

export function buildEncryptionResponse(account: {
  encryptionEnabled: boolean;
  kekSalt: Uint8Array | null;
  encryptedMasterKey: Uint8Array | null;
  kekWrapIv: Uint8Array | null;
  kekIterations: number;
}) {
  // The password wrap only. The recovery wrap leaves the server solely from
  // /recovery-wrap, for a checked proof of the recovery key (and the 2FA code)
  return {
    encryptionEnabled: account.encryptionEnabled,
    kekSalt: account.kekSalt ? Buffer.from(account.kekSalt).toString('base64') : null,
    encryptedMasterKey: account.encryptedMasterKey ? Buffer.from(account.encryptedMasterKey).toString('base64') : null,
    kekWrapIv: account.kekWrapIv ? Buffer.from(account.kekWrapIv).toString('base64') : null,
    kekIterations: account.kekIterations,
  };
}

const router = Router();

const BCRYPT_ROUNDS = 12;
const IS_PRODUCTION = process.env.NODE_ENV !== 'development';
const COOKIE_NAME = IS_PRODUCTION ? '__Host-chronicle_session' : 'chronicle_session';
const SESSION_MAX_AGE_DAYS = 7;
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: IS_PRODUCTION,
  sameSite: 'strict' as const,
  maxAge: SESSION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000,
  path: '/',
};

// The other name's cookie, in development only: one left by a run on localhost
// in the other mode would shadow or outlive the one this server sets
const OTHER_COOKIE_NAME = IS_PRODUCTION ? null : '__Host-chronicle_session';
function clearOtherSessionCookie(res: Response): void {
  if (OTHER_COOKIE_NAME) res.clearCookie(OTHER_COOKIE_NAME, { path: '/', httpOnly: true, secure: true, sameSite: 'strict' as const });
}
export function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE_NAME, token, COOKIE_OPTIONS);
  clearOtherSessionCookie(res);
}

// A server key for one purpose, from the server secret when configured.
// Without one it's derived from DATABASE_URL (it holds the DB password) so it
// stays the same across restarts; random only when neither is set (dev/tests).
function serverKey(label: string): Buffer {
  const configured = process.env.SECRETS_ENCRYPTION_KEY || process.env.CALENDAR_TOKEN_KEY;
  if (configured) return crypto.createHmac('sha256', Buffer.from(configured, 'base64')).update(label).digest();
  if (process.env.DATABASE_URL) return crypto.createHmac('sha256', process.env.DATABASE_URL).update(label).digest();
  return crypto.randomBytes(32);
}

// Decoy recovery params for emails with no account must look exactly like a
// real account's: the same bytes every time for the same email (random-per-
// request decoys gave the game away — real params never change).
const DECOY_KEY = serverKey('chronicles:recovery-decoy');

// Known devices: a browser that has signed in to an email gets a signed,
// HttpOnly cookie, and its wrong passwords count in their own bucket. Someone
// guessing an email's password from elsewhere can then lock out only
// themselves, not the owner's own browser (the per-email cap was a lockout
// anyone could trigger). The cookie only skips that shared bucket — the
// password and 2FA are still checked as always. The MAC covers the account and
// a hash of its current sign-in hash, which changes with the password, a
// recovery and the email (the sign-in secret is email-salted) — so a cookie
// stops counting as known after any of those.
const DEVICE_KEY = serverKey('chronicles:known-device');
const DEVICE_COOKIE = IS_PRODUCTION ? '__Host-chronicle_device' : 'chronicle_device';
const DEVICE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: IS_PRODUCTION,
  sameSite: 'strict' as const,
  maxAge: 90 * 24 * 60 * 60 * 1000,
  path: '/',
};
export interface DeviceAccount {
  id: number; email: string; passwordHash: string;
  totpEnabled: boolean | null; totpSecret: string | null;
}

/**
 * Signed over the credential AND the second factor as stored: a cookie is
 * good only for the password and the 2FA setup it was earned under. Turning
 * 2FA on (or replacing it) therefore ends every cookie from before, which
 * had only ever needed the password.
 */
const deviceMac = (account: DeviceAccount, nonce: string) => {
  const credential = crypto.createHash('sha256').update(account.passwordHash).digest('hex');
  const secondFactor = account.totpEnabled && account.totpSecret
    ? crypto.createHash('sha256').update(account.totpSecret).digest('hex')
    : 'off';
  return crypto.createHmac('sha256', DEVICE_KEY)
    .update(`${account.id}\n${credential}\n${account.email}\n${nonce}\n${secondFactor}`).digest('base64url');
};

export function rememberKnownDevice(res: Response, account: DeviceAccount): void {
  const nonce = crypto.randomBytes(16).toString('base64url');
  res.cookie(DEVICE_COOKIE, `${nonce}.${deviceMac(account, nonce)}`, DEVICE_COOKIE_OPTIONS);
}

/** This browser's known-device nonce for the account, when its cookie verifies. */
function knownDeviceNonce(req: Request, account: DeviceAccount): string | null {
  const raw = req.cookies?.[DEVICE_COOKIE];
  if (typeof raw !== 'string' || raw.length > 128) return null;
  const [nonce, mac] = raw.split('.');
  if (!nonce || !mac) return null;
  const a = Buffer.from(mac);
  const b = Buffer.from(deviceMac(account, nonce));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? nonce : null;
}

/**
 * A sign-in checks the credentials it read, then makes its session a moment
 * later (the hash alone takes ~0.4 s). A password change, recovery or 2FA
 * change landing in between revokes the sessions that exist — not the one
 * about to be made, which would outlive "sign out everywhere". So once the
 * session exists, look again: if the credentials it was earned with are no
 * longer the stored ones, it is revoked and the sign-in refused. Either the
 * change committed before the session did (seen here) or after (its own
 * revocation covers the session), so none slips through.
 */
async function sessionStillEarned(token: string, account: { id: number; passwordHash: string; totpEnabled: boolean | null; totpSecret: string | null }): Promise<boolean> {
  const now = await prisma.account.findUnique({
    where: { id: account.id },
    select: { passwordHash: true, totpEnabled: true, totpSecret: true },
  });
  if (now && now.passwordHash === account.passwordHash
    && !!now.totpEnabled === !!account.totpEnabled && now.totpSecret === account.totpSecret) return true;
  try { await revokeSession(token.slice(0, 12), 'credentials_changed'); } catch { /* already gone */ }
  logSecurityEvent('login_superseded', { accountId: account.id });
  return false;
}

/**
 * The failure bucket for this attempt: the device's own when it's known for
 * this account, else the stranger's network's (`networkKey`) — one shared
 * per-email bucket let any one IP lock the owner out of password sign-in on
 * every new browser, day after day. Strangers' networks sit behind the
 * email's brake (noteNetworkLock). Keyed the same whether or not an account
 * exists, so a lockout reveals nothing.
 */
async function loginFailureKey(req: Request, email: string): Promise<LoginBucket> {
  const stranger: LoginBucket = { key: `${email}@${networkKey(req.ip)}`, email, net: networkKey(req.ip) };
  const raw = req.cookies?.[DEVICE_COOKIE];
  if (typeof raw !== 'string' || raw.length > 128) return stranger;
  // Only browsers carrying a cookie pay for this lookup; without an account
  // there's nothing to be known for
  const account = await prisma.account.findUnique({ where: { email }, select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true } });
  if (!account) return stranger;
  const nonce = knownDeviceNonce(req, account);
  return nonce ? { key: `${email}#${nonce}`, email, net: null } : stranger;
}

function decoyBytes(email: string, label: string, length: number): string {
  return crypto.createHmac('sha256', DECOY_KEY).update(`${label}:${email}`).digest()
    .subarray(0, length).toString('base64');
}

// =============================================================================
// Credentials the server can check but can't use to decrypt
// =============================================================================
//
// The client sends authSecret = PBKDF2(password, email salt), never the
// password: the master key is wrapped under PBKDF2(password, kekSalt), so a
// server that saw the password could unwrap it (shared/src/crypto/authSecret.ts).
// Sign-in hashes are bcrypt(authSecret) marked with AUTH_PREFIX. Hashes of
// the password itself (from before derived secrets) are no longer accepted:
// accepting them meant asking the client for the password, which any server
// reply could trigger.
export const AUTH_PREFIX = 'auth1$';

async function hashAuthSecret(authSecret: string): Promise<string> {
  return AUTH_PREFIX + await bcrypt.hash(authSecret, BCRYPT_ROUNDS);
}

/** A sign-in burst filled the hashing queue: say "try again" (503) rather than fail. */
export function sendIfHasherBusy(err: unknown, res: Response): boolean {
  if (!(err instanceof HasherBusyError)) return false;
  res.set('Retry-After', '5').status(503).json({ error: 'Lots of people are signing in right now. Please try again in a few seconds.' });
  return true;
}

// A 12-round bcrypt hash of nothing in use, compared against when the stored
// hash can't match, so that answer takes as long as a real check
const DUMMY_BCRYPT_HASH = '$2b$12$DWfEthtYC3Z4n.Oyg7YQXOXt7PGJvzZ4zeHYQ5qQQaxfiJHVjJK6a';

/** Check a derived sign-in secret. Anything but an auth1$ hash never matches. */
async function checkAuthSecret(stored: string, authSecret: string): Promise<boolean> {
  const current = stored.startsWith(AUTH_PREFIX);
  const matched = await bcrypt.compare(authSecret, current ? stored.slice(AUTH_PREFIX.length) : DUMMY_BCRYPT_HASH);
  return current && matched;
}

async function confirmLocked(key: string): Promise<boolean> {
  return (await sharedState.locked(PASSWORD_LONG_LOCK, `${CONFIRM_FAILURES}:${key}`, 1))
    || sharedState.locked(CONFIRM_FAILURES, key, CONFIRM_MAX_FAILURES);
}

/** Route guard for the password-confirmed actions: 429 once this session is locked. */
export async function confirmGate(req: Request, res: Response, next: (err?: unknown) => void): Promise<void> {
  try {
    if (req.auth && (await confirmLocked(confirmKey(req)))) {
      res.status(429).json({ error: 'Too many incorrect passwords. Try again later.' });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * A passkey touch that didn't verify at a confirmation: counted in the same
 * per-session bucket as a wrong password, so a session can't be used to try
 * confirmations without end either.
 */
export async function countConfirmFailure(req: Request): Promise<void> {
  const key = confirmKey(req);
  const n = await claimConfirmAttempt(key);
  if (n !== null) await passwordFailed(CONFIRM_FAILURES, key, n, CONFIRM_MAX_FAILURES);
}

/** Check the current password at a password-confirmed action (counted per session). */
async function checkConfirmSecret(account: { id: number; passwordHash: string }, authSecret: string, key: string): Promise<boolean> {
  const n = await claimConfirmAttempt(key);
  if (n === null) return false;
  const ok = await checkAuthSecret(account.passwordHash, authSecret);
  if (ok) await sharedState.clear(CONFIRM_FAILURES, key);
  else await passwordFailed(CONFIRM_FAILURES, key, n, CONFIRM_MAX_FAILURES);
  return ok;
}

/**
 * Who is asking, at a sensitive action: the current password (and, with 2FA
 * on, an authenticator or backup code) — or a single-use token for this
 * action in this session (services/confirmTokens.ts), issued only once the
 * same was checked: a passkey touch (user verified) standing in for the
 * password and, with 2FA on, the code as well (/confirm/verify), or the
 * password and code (/password-wrap).
 * Sends the refusal itself; true means go ahead.
 */
export async function confirmIdentity(
  req: Request,
  res: Response,
  account: { id: number; passwordHash: string; totpEnabled: boolean; totpSecret: string | null; totpBackupCodes: string[] },
  given: { authSecret?: string; code?: string; confirmToken?: string },
  action: ConfirmAction,
  failedEvent: string,
  { wrongPassword = 'Current password incorrect', secondFactor = true } = {},
): Promise<boolean> {
  if (given.confirmToken !== undefined) {
    if (await takeConfirmToken(action, req.auth!.selector, account.id, given.confirmToken)) return true;
    logSecurityEvent(failedEvent, { accountId: account.id, ip: req.ip, details: { reason: 'bad_confirmation' } });
    res.status(401).json({ error: 'That confirmation has expired. Try again.' });
    return false;
  }
  if (!given.authSecret || !(await checkConfirmSecret(account, given.authSecret, confirmKey(req)))) {
    logSecurityEvent(failedEvent, { accountId: account.id, ip: req.ip });
    res.status(401).json({ error: wrongPassword });
    return false;
  }
  return secondFactor ? secondFactorGate(account, given.code, req, res, failedEvent) : true;
}

// ---------------------------------------------------------------------------
// Trusted browsers: "don't ask for a code on this browser for 30 days"
// (db/trustedDeviceQueries.ts). The cookie holds a random token; it is looked
// at only after the password has checked out, and it skips the authenticator
// code at sign-in — never the password, never the code at a sensitive action.
// ---------------------------------------------------------------------------
const TRUST_COOKIE = IS_PRODUCTION ? '__Host-chronicle_trust' : 'chronicle_trust';
const TRUST_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: IS_PRODUCTION,
  sameSite: 'strict' as const,
  maxAge: TRUST_DAYS * 24 * 60 * 60 * 1000,
  path: '/',
};
const trustToken = (req: Request): string | undefined => {
  const raw = req.cookies?.[TRUST_COOKIE];
  return typeof raw === 'string' ? raw : undefined;
};
function clearTrustCookie(res: Response): void {
  res.clearCookie(TRUST_COOKIE, { path: '/', httpOnly: true, secure: IS_PRODUCTION, sameSite: 'strict' as const });
}
/**
 * Whether this browser is trusted to skip the account's 2FA code at sign-in.
 * Looked at only once the password or passkey has checked out.
 */
export async function trustedForSignIn(req: Request, accountId: number): Promise<boolean> {
  return useTrustedDevice(accountId, trustToken(req)).catch(() => false);
}

/**
 * A sign-in whose first factor checked out waits for its 2FA code: the pending
 * token /login/2fa takes. A passkey sign-in records which passkey, so the
 * session made after the code hands back that passkey's wrap.
 */
export async function beginPending2FA(accountId: number, passkeyId?: number, assistant = false): Promise<string> {
  const pendingToken = crypto.randomBytes(32).toString('hex');
  if (passkeyId !== undefined) await rememberPendingPasskey(pendingToken, passkeyId, PENDING_2FA_TTL_MS);
  if (assistant) await rememberPendingAssistant(pendingToken, accountId, PENDING_2FA_TTL_MS);
  await sharedState.putToken(PENDING_2FA, pendingToken, accountId, PENDING_2FA_TTL_MS);
  return pendingToken;
}

/** "Chrome on macOS", for the list in Settings — never the full user agent */
export function browserLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const system = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

// The recovery check stores SHA-256 of the client's proof (PBKDF2 of the
// recovery key), so a leaked row can't be replayed as the proof.
const RECOVERY_PREFIX = 'v2$';
const sha256Hex = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const sealRecoveryProof = (proof: string) => RECOVERY_PREFIX + sha256Hex(proof);

function recoveryProofMatches(stored: string, proof: string): boolean {
  if (!stored.startsWith(RECOVERY_PREFIX)) return false;
  const a = Buffer.from(sha256Hex(proof));
  const b = Buffer.from(stored.slice(RECOVERY_PREFIX.length));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Startup: seal any recovery check still holding the bare proof (sealing needs
 * nothing from the user), and sign out every account whose password hash is
 * from before derived secrets. Those can no longer sign in with a password —
 * they recover with their recovery key — so their ids are returned for the log.
 */
export async function checkStoredCredentials(): Promise<{ recoverySealed: number; outdated: number[]; sessionsRevoked: number }> {
  const unsealed = await prisma.account.findMany({
    where: { recoveryKeyHash: { not: null }, NOT: { recoveryKeyHash: { startsWith: RECOVERY_PREFIX } } },
    select: { id: true, recoveryKeyHash: true },
  });
  for (const a of unsealed) {
    // Conditional, so a recovery racing this can't be overwritten
    await prisma.account.updateMany({
      where: { id: a.id, recoveryKeyHash: a.recoveryKeyHash },
      data: { recoveryKeyHash: sealRecoveryProof(a.recoveryKeyHash!) },
    });
  }
  const outdated = (await prisma.account.findMany({
    where: { NOT: { passwordHash: { startsWith: AUTH_PREFIX } } },
    select: { id: true },
  })).map(a => a.id);
  const revoked = outdated.length
    ? await prisma.session.updateMany({
      where: { revokedAt: null, accountId: { in: outdated } },
      data: { revokedAt: new Date(), revokedReason: 'auth_upgrade' },
    })
    : { count: 0 };
  return { recoverySealed: unsealed.length, outdated, sessionsRevoked: revoked.count };
}

/**
 * Startup: authenticator secrets stored readable (saved before
 * SECRETS_ENCRYPTION_KEY was set) are sealed with it. Without the key they
 * stay readable — a database copy would hold every account's second factor —
 * so the count is returned for a warning.
 */
export async function sealStoredTotpSecrets(): Promise<{ sealed: number; readable: number; unopenable: number }> {
  const plain = await prisma.account.findMany({
    where: { totpSecret: { not: null }, NOT: { totpSecret: { contains: ':' } } },
    select: { id: true, totpSecret: true },
  });
  if (!isTokenCryptoConfigured()) {
    // Sealed by a server that has the key: this one can't check their codes
    const unopenable = await prisma.account.count({ where: { totpSecret: { contains: ':' } } });
    return { sealed: 0, readable: plain.length, unopenable };
  }
  for (const a of plain) {
    // Conditional, so a 2FA change racing this can't be overwritten
    await prisma.account.updateMany({
      where: { id: a.id, totpSecret: a.totpSecret },
      data: { totpSecret: sealTotpSecret(a.totpSecret!, a.id) },
    });
  }
  // Sealed before secrets were bound to their account: bind them
  const unbound = await prisma.account.findMany({
    where: { totpSecret: { contains: ':' }, NOT: { totpSecret: { startsWith: 'b1:' } } },
    select: { id: true, totpSecret: true },
  });
  let rebound = 0;
  for (const a of unbound) {
    let secret: string;
    try { secret = decryptToken(a.totpSecret!); } catch { continue; }
    await prisma.account.updateMany({
      where: { id: a.id, totpSecret: a.totpSecret },
      data: { totpSecret: sealTotpSecret(secret, a.id) },
    });
    rebound++;
  }
  return { sealed: plain.length + rebound, readable: 0, unopenable: 0 };
}

export function registrationWhitelist(): string[] {
  return (process.env.REGISTRATION_WHITELIST ?? '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
}

/** Enforce a constant-time floor on endpoint response time to prevent timing-based enumeration */
async function constantTimeDelay(startTime: number, minMs = 200): Promise<void> {
  const elapsed = Date.now() - startTime;
  if (elapsed < minMs) {
    await new Promise(resolve => setTimeout(resolve, minMs - elapsed));
  }
}

// =============================================================================
// POST /api/auth/register
// =============================================================================
router.post('/register', registerLimiter, authLimiter, async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid registration details' });
      return;
    }

    const { email: rawEmail, username, authSecret, encryptedMasterKey, kekSalt, kekWrapIv, recoveryWrappedMK, recoveryWrapIv, recoveryKeyHash, recoveryKeySalt, inviteCode } = parsed.data;
    const email = normalizeEmail(rawEmail);

    // Order matters. The username is checked first and answered the same for
    // everyone: checked after approval, "username taken" (409) vs "restricted"
    // (403) told anyone whether an email was approved. Then approval, then the
    // email — "email taken" only reaches an approved (or listed) email, and
    // with no email verification sign-up has to say so. Every refusal pays
    // for a hash, like a sign-up does.
    //
    // Squatting: an approved email also needs the invite code issued with the
    // approval (sent by the owner with the link), so knowing an approved email
    // isn't enough to claim it — and without the code it's refused like any
    // other, so approval can't be told from the answer.
    const existingUsername = await prisma.account.findUnique({ where: { username } });
    if (existingUsername) {
      logSecurityEvent('register_duplicate', { ip: req.ip });
      await bcrypt.hash('dummy', BCRYPT_ROUNDS);
      res.status(409).json({ error: 'This username is already taken.', field: 'username' });
      return;
    }

    // Who may sign up: closed unless REGISTRATION_OPEN=true. Emails approved on
    // the beta list (`npm run beta -- --approve`, no restart) with their invite
    // code, or (in development only) listed in the optional
    // REGISTRATION_WHITELIST, may; anyone else is refused
    let invited = false;
    if (process.env.REGISTRATION_OPEN !== 'true') {
      // The whitelist needs no code, so anyone who learns a listed email can
      // claim it first: only approvals (with their code) count anywhere but
      // development — the same test that marks cookies Secure, so a host with
      // NODE_ENV unset or "staging" never honours the list
      const listed = process.env.NODE_ENV !== 'development' ? [] : registrationWhitelist();
      invited = !listed.includes(email) && await isApproved(email, inviteCode).catch(() => false);
      if (!listed.includes(email) && !invited) {
        logSecurityEvent('register_not_whitelisted', { ip: req.ip });
        await bcrypt.hash('dummy', BCRYPT_ROUNDS);
        res.status(403).json({ error: 'Registration is currently restricted. If you joined the waitlist, check your email for your sign-up instructions. Please allow one day for processing.' });
        return;
      }
    }

    const existingEmail = await prisma.account.findUnique({ where: { email } });
    if (existingEmail) {
      logSecurityEvent('register_duplicate', { ip: req.ip });
      await bcrypt.hash('dummy', BCRYPT_ROUNDS);
      res.status(409).json({ error: 'An account with this email already exists.', field: 'email' });
      return;
    }

    const passwordHash = await hashAuthSecret(authSecret);

    const { account, schemaName } = await registerTenant(email, username, passwordHash, {
      kekSalt: new Uint8Array(Buffer.from(kekSalt, 'base64')),
      encryptedMasterKey: new Uint8Array(Buffer.from(encryptedMasterKey, 'base64')),
      kekWrapIv: new Uint8Array(Buffer.from(kekWrapIv, 'base64')),
      recoveryWrappedMK: new Uint8Array(Buffer.from(recoveryWrappedMK, 'base64')),
      recoveryWrapIv: new Uint8Array(Buffer.from(recoveryWrapIv, 'base64')),
      recoveryKeyHash: sealRecoveryProof(recoveryKeyHash),
      recoveryKeySalt,
    });

    // Create session
    const token = await createSession(account.id, schemaName, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    if (invited) {
      try { await spendInvite(email); } catch { /* the account exists; a code left unspent is refused by the 409 anyway */ }
    }
    logSecurityEvent('register_success', { accountId: account.id, ip: req.ip });
    rememberKnownDevice(res, { id: account.id, email, passwordHash, totpEnabled: false, totpSecret: null });
    setSessionCookie(res, token);
    res.status(201).json({
      user: { ...previewField(account.id), email: account.email, username: account.username },
    });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Registration error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Registration failed' });
  }
});

// =============================================================================
// GET /api/auth/me — Validate current session and return user info
// =============================================================================
// Who is signed in — and nothing that opens the journal. The wrapped master key
// used to come back here, to any live session: a stolen session cookie was then
// enough to guess the password offline, with no lockout. The wrap now leaves
// the server only in the answer to a checked password or passkey (/login,
// /login/2fa, /recover, /passkey/verify, /password-wrap, /confirm/verify).
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { userId: true, email: true, username: true, totpEnabled: true },
    });

    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    res.json({ user: signedInUser({ id: req.auth!.accountId, ...account }) });
  } catch (err) {
    console.error('Me error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed to fetch user' });
  }
});

/**
 * A change to how the account is signed in to (email, 2FA, recovery key), with
 * what must go with it: every trusted browser forgotten, then every other
 * session signed out in one transaction with the change. Done one after another, a
 * failure after the account row was saved answered 500 with the change made
 * and the other sessions still alive. Sign-ins under way are cancelled first,
 * so none finishes afterwards (routes/authState.ts).
 */
async function changeSignInAndSignOutOthers(
  accountId: number, keepSelector: string, reason: string, data: Prisma.AccountUpdateInput,
): Promise<void> {
  await cancelSignIns(accountId);
  // Trusts go first: if what follows fails, the account is unchanged and a
  // browser is merely asked for its code again — never the other way round
  await forgetAllTrustedDevices(accountId);
  await prisma.$transaction([
    prisma.account.update({ where: { id: accountId }, data }),
    revokeAllSessions(accountId, keepSelector, reason),
  ]);
}

/** The signed-in user as /me and the sign-in answers give it. */
function signedInUser(account: { id: number; userId: string; email: string; username: string; totpEnabled: boolean }) {
  return {
    ...previewField(account.id), email: account.email, username: account.username, totpEnabled: account.totpEnabled,
    // The account's own uuid: the assistant binds each sealed AI-store record to it (aiRecordAad)
    userId: account.userId,
    // Whether Settings → In-App AI offers the Chronicles AI app switch
    ...(assistantAllowedForEmail(account.email) && { assistantAvailable: true }),
  };
}

/**
 * May this account sign in to the Chronicles AI app? Only accounts on the
 * ASSISTANT_CLIENT_EMAILS list (while it's being tried), and only while the
 * account has the app switched on (Settings → In-App AI). Asked after the
 * password checked out, so it tells a stranger nothing.
 */
async function assistantSignInRefusal(account: { email: string; tenantSchemaName: string }): Promise<string | null> {
  if (!assistantAllowedForEmail(account.email)) return 'The Chronicles AI app isn’t available for this account';
  const privacy = await loadAiPrivacy(account.tenantSchemaName);
  if (!privacy.appEnabled) return 'Turn on the Chronicles AI app in Chronicles: Settings → In-App AI';
  return null;
}

// =============================================================================
// POST /api/auth/login
// =============================================================================
router.post('/login', authLimiter, async (req, res) => {
  const startTime = Date.now();
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid credentials' });
      return;
    }

    const { email, authSecret, client } = parsed.data;
    const assistant = client === 'smith';

    const normalizedEmail = normalizeEmail(email);
    const failureKey = await loginFailureKey(req, normalizedEmail);
    // Counted (atomically, across instances) before the password check:
    // parallel guesses can't all pass the lock
    const attemptNo = await claimLoginAttempt(failureKey);
    if (attemptNo === null) {
      logSecurityEvent('login_locked', { ip: req.ip });
      await constantTimeDelay(startTime);
      res.status(429).json({ error: 'Too many failed sign-in attempts. Try again later.' });
      return;
    }
    const account = await prisma.account.findUnique({ where: { email: normalizedEmail } });
    if (!account) {
      logSecurityEvent('login_failed_no_account', { ip: req.ip });
      // Strikes too, so a lockout looks the same whether or not the account exists
      await loginFailed(failureKey, attemptNo, null);
      // Constant-time delay to prevent timing-based email enumeration
      await bcrypt.hash('dummy', BCRYPT_ROUNDS);
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    // Held from before the check until the session exists: "Sign out
    // everywhere" landing in between cancels this sign-in (routes/authState.ts)
    const flight = await beginSignIn(account.id);
    if (!(await checkAuthSecret(account.passwordHash, authSecret))) {
      logSecurityEvent('login_failed_bad_password', { accountId: account.id, ip: req.ip });
      await loginFailed(failureKey, attemptNo, account.id);
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    await sharedState.clear(LOGIN_FAILURES, failureKey.key);

    // The AI app, where it isn't available or isn't switched on. With 2FA on
    // this is said only after the code (in /login/2fa): a password alone
    // doesn't learn whether the account uses the app
    if (assistant && !account.totpEnabled) {
      const refusal = await assistantSignInRefusal(account);
      if (refusal) {
        logSecurityEvent('assistant_login_refused', { accountId: account.id, ip: req.ip });
        res.status(403).json({ error: refusal });
        return;
      }
    }

    // 2FA check — if enabled, return a pending token instead of a session.
    // Unless this browser is trusted for this account: looked at only now,
    // after the password checked out, so a wrong password learns nothing of it.
    // The AI app always gives the code (it has no browser to trust)
    const trusted = !assistant && account.totpEnabled && await trustedForSignIn(req, account.id);
    if (trusted) logSecurityEvent('login_trusted_browser', { accountId: account.id, ip: req.ip });
    if (account.totpEnabled && !trusted) {
      const pendingToken = await beginPending2FA(account.id, undefined, assistant);
      logSecurityEvent('login_2fa_required', { accountId: account.id, ip: req.ip });
      res.json({ requires2FA: true, pendingToken });
      return;
    }

    const token = await createSession(account.id, account.tenantSchemaName, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      deviceInfo: assistant ? ASSISTANT_DEVICE : trusted ? 'trusted' : 'password',
    });
    // A trust ended while the password was being checked (a password or 2FA
    // change, Sign out everywhere) must not leave this session behind either
    if (!(await sessionStillEarned(token, account)) || !(await signInStillWanted(account.id, flight))
      || (trusted && !(await trustedForSignIn(req, account.id)))) {
      try { await revokeSession(token.slice(0, 12), 'credentials_changed'); } catch { /* already gone */ }
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    logSecurityEvent(assistant ? 'assistant_login_success' : 'login_success', { accountId: account.id, ip: req.ip });
    rememberSignInNetwork(req, account.id);
    const user = signedInUser(account);
    if (assistant) {
      // An app can't read an HttpOnly cookie: it gets its (assistant) session
      // token in the answer and sends it as a Bearer token. No cookies are set
      res.json({ user, encryption: buildEncryptionResponse(account), token });
      return;
    }
    try { await revokeBrowserSession(req); } catch { /* best effort: the new session works either way */ }
    rememberKnownDevice(res, account);
    setSessionCookie(res, token);
    res.json({ user, encryption: buildEncryptionResponse(account) });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Login error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Login failed' });
  }
});

// =============================================================================
// POST /api/auth/logout
// =============================================================================
// Signing out always works and always clears the cookies — even when the
// session is already expired, idle or revoked (it once needed a live session,
// so a stale cookie stayed in the browser). Browser calls still need the CSRF
// header; Bearer clients go through the usual check.
export const clearSessionCookies = (res: Response) => {
  res.clearCookie(COOKIE_NAME, { path: '/', httpOnly: true, secure: IS_PRODUCTION, sameSite: 'strict' as const });
  clearOtherSessionCookie(res);
  // The unlock cookie of the old stored-key Remember me, should a browser still hold one
  res.clearCookie(IS_PRODUCTION ? '__Host-chronicle_unlock' : 'chronicle_unlock', { path: '/', httpOnly: true, secure: IS_PRODUCTION, sameSite: 'strict' as const });
};

// Pressing Sign out also ends this browser's trust (`forgetBrowser: true`).
// A session that ends by itself — idle, a reload, the app closed — sends no
// such thing and keeps it, or the trust would never get to skip anything.
async function endBrowserTrust(req: Request, res: Response): Promise<void> {
  if (req.body?.forgetBrowser !== true) return;
  try { await forgetTrustToken(trustToken(req)); } catch { /* the cookie goes either way */ }
  clearTrustCookie(res);
}

router.post('/logout', async (req, res, next) => {
  if (req.headers.authorization) {
    return authMiddleware(req, res, async () => {
      try {
        await revokeSession(req.auth!.selector, 'user_logout');
        logSecurityEvent('logout', { accountId: req.auth!.accountId, ip: req.ip });
        res.json({ success: true });
      } catch (err) { next(err); }
    });
  }
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  try {
    const accountId = await revokeBrowserSession(req, 'user_logout');
    if (accountId !== null) logSecurityEvent('logout', { accountId, ip: req.ip });
    await endBrowserTrust(req, res);
    clearSessionCookies(res);
    res.json({ success: true });
  } catch (err) {
    console.error('Logout error:', err instanceof Error ? err.message : 'Unknown error');
    clearSessionCookies(res);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// The password wrap (salt + wrapped master key) is only ever returned in the
// answer to a checked password: /login, /login/2fa, /recover, /password-wrap.
// Never to a session alone (/me) and never by an unauthenticated lookup:
// either would allow offline password guessing with no lockout.

// =============================================================================
// POST /api/auth/change-password
// =============================================================================
router.post('/change-password', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password does not meet requirements' });
      return;
    }

    const { currentAuthSecret, confirmToken, newAuthSecret, newEncryptedMasterKey, newKekSalt, newKekWrapIv, code, rekey } = parsed.data;
    const account = await prisma.account.findUnique({ where: { id: req.auth!.accountId } });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    // One re-key at a time: the browser holds only the key before the last one,
    // so a second re-key before the first finished would strand records under it
    if (rekey && await getRekey(account.id)) {
      res.status(409).json({ error: 'Finish re-encrypting your journal first' });
      return;
    }

    if (!(await confirmIdentity(req, res, account, { authSecret: currentAuthSecret, code, confirmToken }, 'change-password', 'password_change_failed'))) return;

    // A new key is for when someone may know the password: keeping the
    // password would leave them able to open whatever wrap they still hold
    if (rekey && await checkAuthSecret(account.passwordHash, newAuthSecret)) {
      res.status(400).json({ error: 'Choose a new password to re-encrypt your journal under a new key' });
      return;
    }

    const passwordHash = await hashAuthSecret(newAuthSecret);

    // Sign-ins under way are cancelled before the sessions are revoked, so none
    // finishes afterwards (routes/authState.ts)
    await cancelSignIns(account.id);
    const b64 = (v: string) => new Uint8Array(Buffer.from(v, 'base64'));
    // Atomic: update password + revoke ALL sessions (including current) in a single transaction.
    // A re-key also swaps the recovery wrap for the new key's, keeps the old key
    // (sealed under the new one) until the browser has moved every record, and
    // removes the passkeys: each one's wrap holds the old key, and making a new
    // one needs that passkey's own touch
    try {
    await prisma.$transaction([
      prisma.account.update({
        where: { id: account.id },
        data: {
          passwordHash,
          encryptedMasterKey: b64(newEncryptedMasterKey),
          kekSalt: b64(newKekSalt),
          kekWrapIv: b64(newKekWrapIv),
          ...(rekey && {
            recoveryWrappedMK: b64(rekey.recoveryWrappedMK),
            recoveryWrapIv: b64(rekey.recoveryWrapIv),
            recoveryKeyHash: sealRecoveryProof(rekey.recoveryKeyHash),
            recoveryKeySalt: rekey.recoveryKeySalt,
          }),
        },
      }),
      prisma.session.updateMany({
        where: {
          accountId: account.id,
          revokedAt: null,
        },
        data: { revokedAt: new Date(), revokedReason: 'password_change' },
      }),
      ...(rekey ? [
        // A plain insert: a second re-key racing this one fails here, and the
        // whole transaction with it
        // (a leftover finished row, should there be one, makes way first)
        dropFinishedRekey(account.id),
        insertRekey(account.id, rekey.rekeyId, b64(rekey.oldKey), b64(rekey.oldKeyIv)),
        prisma.$executeRaw`DELETE FROM public.passkeys WHERE account_id = ${account.id}`,
      ] : []),
    ]);
    // Versions kept of what the AI app overwrote are sealed with the old key:
    // they couldn't be opened again, so they go. Best effort here — the
    // browser's re-key job clears them again before it finishes, and never
    // finishes until that worked (client services/rekey.ts)
    if (rekey) {
      await clearAssistantChanges(account.tenantSchemaName).catch(e =>
        console.error('Assistant changes clear error:', e instanceof Error ? e.message : 'Unknown error'));
    }
    } catch (err) {
      // Two re-keys sent at once: the other one's row is there, and this whole
      // change was rolled back (nothing of it was saved)
      if (rekey && await getRekey(account.id).catch(() => null)) {
        res.status(409).json({ error: 'Finish re-encrypting your journal first' });
        return;
      }
      throw err;
    }

    // Every trusted browser was trusted under the old password
    await forgetAllTrustedDevices(account.id);
    clearTrustCookie(res);
    // …and every known network was earned under it
    await resetKnownNetworks(req, account.id);

    // Create a fresh session after revoking all old ones (prevents race condition)
    const token = await createSession(account.id, account.tenantSchemaName, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      deviceInfo: confirmToken !== undefined ? 'passkey' : 'password',
    });

    logSecurityEvent(rekey ? 'password_change_rekey' : 'password_change', { accountId: account.id, ip: req.ip });
    // The old known-device cookie no longer verifies; this browser stays known
    rememberKnownDevice(res, { id: account.id, email: account.email, passwordHash, totpEnabled: account.totpEnabled, totpSecret: account.totpSecret });
    setSessionCookie(res, token);
    res.json({ success: true });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Change password error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Password change failed' });
  }
});

// =============================================================================
// GET /api/auth/rekey — a re-encryption still under way, and the old key
// =============================================================================
// The old key comes sealed under the new master key, which only a browser that
// has opened the journal holds, so handing it to the session reveals nothing.
router.get('/rekey', authMiddleware, apiLimiter, async (req, res) => {
  try {
    const pending = await getRekey(req.auth!.accountId);
    if (pending) {
      res.json({ pending: true, rekeyId: pending.rekeyId, oldKey: pending.oldKey, oldKeyIv: pending.oldKeyIv });
      return;
    }
    res.json({ pending: false });
  } catch (err) {
    console.error('Re-key status error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Couldn’t check the re-encryption' });
  }
});

// =============================================================================
// POST /api/auth/rekey/claim — this browser runs the re-encryption (or keeps running it)
// =============================================================================
// One browser at a time: two working from their own reads of the journal could
// write over each other. The runner calls this before it starts and before its
// writes; another browser is told no until the runner has been quiet a while.
router.post('/rekey/claim', authMiddleware, apiLimiter, async (req, res) => {
  const parsed = rekeyClaimSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  try {
    res.json(await claimRekey(req.auth!.accountId, parsed.data.rekeyId, parsed.data.runner));
  } catch (err) {
    console.error('Re-key claim error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Couldn’t check the re-encryption' });
  }
});

// =============================================================================
// POST /api/auth/rekey/finish — every record is under the new key
// =============================================================================
// Only the browser holding the job (rekey/claim) can end it: the server can't
// check that everything moved, so it takes the word of the one runner alone.
router.post('/rekey/finish', authMiddleware, apiLimiter, async (req, res) => {
  const parsed = rekeyFinishSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  try {
    const finished = await finishRekey(req.auth!.accountId, parsed.data.rekeyId, parsed.data.runner);
    if (finished) logSecurityEvent('rekey_finished', { accountId: req.auth!.accountId, ip: req.ip });
    res.json({ finished });
  } catch (err) {
    console.error('Re-key finish error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Couldn’t finish the re-encryption' });
  }
});

// =============================================================================
// POST /api/auth/change-email — Change email address
// =============================================================================
router.post('/change-email', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = changeEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0].message });
      return;
    }

    const normalizedEmail = normalizeEmail(parsed.data.newEmail);
    const emailParsed = emailSchema.safeParse(normalizedEmail);
    if (!emailParsed.success) {
      res.status(400).json({ error: 'Invalid email format' });
      return;
    }

    // Every try counts (per session, across instances): the "already in use"
    // answer below says whether an email has an account, so a session can't
    // be used to test emails at the per-IP rate. Per session, not per account,
    // so a stolen session can't use up the owner's own tries
    if (!(await sharedState.claim(EMAIL_CHANGES, confirmKey(req), EMAIL_CHANGE_MAX, EMAIL_CHANGE_WINDOW_MS))) {
      logSecurityEvent('email_change_limited', { accountId: req.auth!.accountId, ip: req.ip });
      res.status(429).json({ error: 'Too many email changes. Try again in an hour.' });
      return;
    }

    // The email is the login identifier — changing it needs the password
    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true, totpBackupCodes: true },
    });
    if (!account || !(await checkConfirmSecret(account, parsed.data.currentAuthSecret, confirmKey(req)))) {
      logSecurityEvent('email_change_failed', { accountId: req.auth!.accountId, ip: req.ip });
      res.status(401).json({ error: 'Current password incorrect' });
      return;
    }
    if (!(await secondFactorGate(account, parsed.data.code, req, res, 'email_change_failed'))) return;

    // Check if email is already taken
    // An email on the beta list (applied or approved) with no account is taken
    // too: moving an account onto it would lock that person out of signing up,
    // and deleting the account afterwards would delete their application
    const existing = await prisma.account.findUnique({ where: { email: normalizedEmail } });
    if ((existing && existing.id !== req.auth!.accountId) || (!existing && await onBetaList(normalizedEmail))) {
      res.status(409).json({ error: 'Email already in use' });
      return;
    }

    // The sign-in secret is salted with the email, so it's replaced too
    const passwordHash = await hashAuthSecret(parsed.data.newAuthSecret);
    // Like a password change: pending sign-ins are cancelled, every other
    // session is signed out (this one stays) and every trust goes — it was
    // earned under the old sign-in secret. One transaction with the change
    await changeSignInAndSignOutOthers(req.auth!.accountId, req.auth!.selector, 'email_change', { email: normalizedEmail, passwordHash });
    clearTrustCookie(res);

    logSecurityEvent('email_changed', { accountId: req.auth!.accountId, ip: req.ip });
    rememberKnownDevice(res, { id: account.id, email: normalizedEmail, passwordHash, totpEnabled: account.totpEnabled, totpSecret: account.totpSecret });
    res.json({ success: true, email: normalizedEmail });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Change email error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Email change failed' });
  }
});

// A recovery key that checked out at /recovery-wrap (with its 2FA code, when the
// account has 2FA): the token /recover takes in place of a second code
const RECOVERY_TOKENS = 'recovery_token';
const RECOVERY_TOKEN_TTL_MS = 5 * 60 * 1000;

/** With 2FA on, the recovery key alone isn't enough: an authenticator or backup
 *  code too, asked for only after the key checks out. False once it has answered. */
async function recoverySecondFactor(
  account: { id: number; totpSecret: string | null; totpBackupCodes: string[] },
  code: string | undefined,
  req: Request,
  res: Response,
): Promise<boolean> {
  const bucket = recoveryTwoFABucket(account.id);
  const lock = await twoFALock(bucket);
  if (lock) {
    res.status(429).json({ error: twoFALockMessage(lock), requires2FA: true });
    return false;
  }
  if (!code) {
    res.status(401).json({ error: 'Enter the code from your authenticator app or a backup code', requires2FA: true });
    return false;
  }
  const factor = await verifySecondFactor({ id: account.id, totpSecret: account.totpSecret!, totpBackupCodes: account.totpBackupCodes }, code, bucket);
  if (!factor) {
    logSecurityEvent('recovery_2fa_failed', { accountId: account.id, ip: req.ip });
    res.status(401).json({ error: 'Invalid code', requires2FA: true });
    return false;
  }
  return true;
}

// =============================================================================
// POST /api/auth/recovery-wrap — the recovery key's wrap of the master key
// =============================================================================
// Handed out only for a checked proof of the recovery key and, with 2FA on, a
// code: never for an email alone. (It used to come from /recovery-params, to
// anyone who knew the email. Nobody could open it without the recovery key —
// but a copy fetched then stays good for a key that leaks later, whatever
// "Generate new recovery key" does since, and opening it offline skips 2FA.)
router.post('/recovery-wrap', strictLimiter, async (req, res) => {
  const startTime = Date.now();
  try {
    const parsed = recoveryWrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Recovery failed' });
      return;
    }
    const email = normalizeEmail(parsed.data.email);
    const account = await prisma.account.findUnique({ where: { email } });
    // One answer for an unknown email, an account with no recovery key and a wrong key
    if (!account || !account.recoveryKeyHash || !account.recoveryWrappedMK || !account.recoveryWrapIv
      || !recoveryProofMatches(account.recoveryKeyHash, parsed.data.recoveryProof)) {
      if (account) logSecurityEvent('recovery_failed', { accountId: account.id, ip: req.ip, details: { at: 'wrap' } });
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Recovery failed' });
      return;
    }
    if (account.totpEnabled && account.totpSecret) {
      if (!(await recoverySecondFactor(account, parsed.data.code, req, res))) return;
    }
    const recoveryToken = crypto.randomBytes(32).toString('hex');
    await sharedState.putToken(RECOVERY_TOKENS, recoveryToken, account.id, RECOVERY_TOKEN_TTL_MS);
    logSecurityEvent('recovery_wrap_issued', { accountId: account.id, ip: req.ip });
    res.json({
      recoveryWrappedMK: Buffer.from(account.recoveryWrappedMK).toString('base64'),
      recoveryWrapIv: Buffer.from(account.recoveryWrapIv).toString('base64'),
      recoveryToken,
      totpEnabled: account.totpEnabled,
    });
  } catch (err) {
    console.error('Recovery wrap error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Recovery failed' });
  }
});

// =============================================================================
// POST /api/auth/recover — Password recovery using recovery key
// =============================================================================
router.post('/recover', strictLimiter, async (req, res) => {
  const startTime = Date.now();
  try {
    const parsed = recoverSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Recovery failed' });
      return;
    }

    const { email: rawEmail, recoveryProof, newAuthSecret, newEncryptedMasterKey, newKekSalt, newKekWrapIv, newRecoveryWrappedMK, newRecoveryWrapIv, newRecoveryKeyHash, newRecoveryKeySalt, code } = parsed.data;
    const email = normalizeEmail(rawEmail);

    const account = await prisma.account.findUnique({ where: { email } });
    if (!account) {
      // Constant-time delay to prevent timing-based enumeration
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Recovery failed' });
      return;
    }

    if (!account.recoveryKeyHash || !account.recoveryKeySalt) {
      // No recovery key saved for this account
      logSecurityEvent('recovery_failed', { accountId: account.id, ip: req.ip, details: { reason: 'no_recovery_hash' } });
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Recovery failed' });
      return;
    }

    // The client sends PBKDF2(recoveryKey, recoveryKeySalt) — never the key,
    // which would unwrap recoveryWrappedMK
    const verifiedHash = account.recoveryKeyHash;
    if (!recoveryProofMatches(verifiedHash, recoveryProof)) {
      logSecurityEvent('recovery_failed', { accountId: account.id, ip: req.ip });
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Recovery failed' });
      return;
    }

    // With 2FA on, the recovery key alone isn't enough: also need an
    // authenticator or backup code (asked for only after the key checks out)
    // The code was already checked (and spent) at /recovery-wrap, which answered
    // with a single-use token for this account: that stands in for it here.
    // An expired or unknown token falls back to asking for a code
    const codeChecked = !!parsed.data.recoveryToken
      && (await sharedState.takeToken(RECOVERY_TOKENS, parsed.data.recoveryToken)) === account.id;
    if (account.totpEnabled && account.totpSecret && !codeChecked) {
      if (!(await recoverySecondFactor(account, code, req, res))) return;
    }

    const passwordHash = await hashAuthSecret(newAuthSecret);

    // Before the sessions are revoked (routes/authState.ts): every sign-in
    // under way is cancelled, so none finishes after them
    await cancelSignIns(account.id);

    // Interactive transaction with row-level locking to prevent concurrent recovery race condition
    const txResult = await prisma.$transaction(async (tx) => {
      // Lock the account row to prevent concurrent recovery attempts
      const locked = await tx.$queryRawUnsafe<{ id: number; recovery_key_hash: string | null }[]>(
        'SELECT id, recovery_key_hash FROM "accounts" WHERE id = $1 FOR UPDATE',
        account.id
      );

      // Re-check the recovery key we verified is still the stored one — a
      // concurrent recovery replaces it, and only the first may win
      if (locked[0]?.recovery_key_hash !== verifiedHash) {
        return null; // Recovery already consumed by another request
      }

      await tx.account.update({
        where: { id: account.id },
        data: {
          passwordHash,
          encryptedMasterKey: new Uint8Array(Buffer.from(newEncryptedMasterKey, 'base64')),
          kekSalt: new Uint8Array(Buffer.from(newKekSalt, 'base64')),
          kekWrapIv: new Uint8Array(Buffer.from(newKekWrapIv, 'base64')),
          recoveryKeyHash: sealRecoveryProof(newRecoveryKeyHash),
          recoveryKeySalt: newRecoveryKeySalt,
          recoveryWrappedMK: new Uint8Array(Buffer.from(newRecoveryWrappedMK, 'base64')),
          recoveryWrapIv: new Uint8Array(Buffer.from(newRecoveryWrapIv, 'base64')),
          recoveryKeyUsedAt: new Date(),
        },
      });

      await tx.session.updateMany({
        where: { accountId: account.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'recovery' },
      });

      // A lost device is a common reason to be here: its passkeys go too when
      // asked — only if this recovery wins, together with it
      const passkeysRemoved = parsed.data.removePasskeys
        ? await tx.$executeRaw`DELETE FROM public.passkeys WHERE account_id = ${account.id}`
        : 0;

      return { passkeysRemoved };
    });

    if (!txResult) {
      logSecurityEvent('recovery_failed', { accountId: account.id, ip: req.ip, details: { reason: 'concurrent_recovery' } });
      await constantTimeDelay(startTime);
      res.status(401).json({ error: 'Recovery failed' });
      return;
    }

    // A passkey sign-in that began while the transaction ran: its passkey is
    // gone now, but its flight may have started after the first cancel
    await cancelSignIns(account.id);
    if (txResult.passkeysRemoved) {
      logSecurityEvent('passkeys_removed_all', { accountId: account.id, ip: req.ip, details: { count: txResult.passkeysRemoved, at: 'recovery' } });
    }

    await forgetAllTrustedDevices(account.id);
    clearTrustCookie(res);
    await resetKnownNetworks(req, account.id);
    logSecurityEvent('recovery_success', { accountId: account.id, ip: req.ip });
    rememberKnownDevice(res, { id: account.id, email, passwordHash, totpEnabled: account.totpEnabled, totpSecret: account.totpSecret });

    // Create new session after revoking all old ones
    const token = await createSession(account.id, account.tenantSchemaName, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      deviceInfo: 'recovery',
    });

    setSessionCookie(res, token);
    res.json({
      user: { ...previewField(account.id), email: account.email, username: account.username },
      encryption: {
        encryptionEnabled: account.encryptionEnabled,
        kekSalt: newKekSalt,
        encryptedMasterKey: newEncryptedMasterKey,
        kekWrapIv: newKekWrapIv,
        kekIterations: account.kekIterations,
      },
    });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Recovery error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Recovery failed' });
  }
});

// =============================================================================
// POST /api/auth/login/2fa — Complete login with TOTP or backup code
// =============================================================================
router.post('/login/2fa', authLimiter, async (req, res) => {
  try {
    const parsed = twoFALoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }

    const { pendingToken, code, trustBrowser, client } = parsed.data;

    const pendingAccountId = await sharedState.getToken(PENDING_2FA, pendingToken);
    if (pendingAccountId === null) {
      res.status(401).json({ error: 'Verification session expired. Please log in again.' });
      return;
    }
    // A passkey sign-in on a 2FA account: the passkey stood in for the
    // password, the code is still needed, and its wrap is handed back after
    const pendingPasskeyId = await pendingPasskeyOf(pendingToken);
    // Finished the way it began: a sign-in started as the Chronicles AI app's
    // ends as one, and a browser's can't be turned into the app's half way
    const assistant = await pendingIsAssistant(pendingToken);
    if (assistant !== (client === 'smith')) {
      res.status(400).json({ error: 'Start the sign-in again' });
      return;
    }

    // The pending token survives a wrong code so the user can retry (the
    // 10-wrong-codes lock, the 5-minute expiry and authLimiter bound guessing);
    // it's single-use once a code is accepted.
    const account = await prisma.account.findUnique({
      where: { id: pendingAccountId },
      select: {
        id: true,
        userId: true,
        email: true,
        username: true,
        tenantSchemaName: true,
        totpSecret: true,
        totpEnabled: true,
        totpBackupCodes: true,
        passwordHash: true,
        encryptionEnabled: true,
        kekSalt: true,
        encryptedMasterKey: true,
        kekWrapIv: true,
        kekIterations: true,
        recoveryWrappedMK: true,
        recoveryWrapIv: true,
      },
    });

    if (!account || !account.totpEnabled || !account.totpSecret) {
      await sharedState.deleteToken(PENDING_2FA, pendingToken);
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const bucket = twoFABucket(req, account);
    const lock = await twoFALock(bucket);
    if (lock) {
      logSecurityEvent('login_2fa_locked', { accountId: account.id, ip: req.ip });
      res.status(429).json({ error: twoFALockMessage(lock) });
      return;
    }

    const factor = await verifySecondFactor({ id: account.id, totpSecret: account.totpSecret, totpBackupCodes: account.totpBackupCodes }, code, bucket);
    if (!factor) {
      logSecurityEvent('login_2fa_failed', { accountId: account.id, ip: req.ip });
      res.status(401).json({ error: 'Invalid code' });
      return;
    }
    if (factor === 'backup') {
      logSecurityEvent('login_2fa_backup_code_used', { accountId: account.id, ip: req.ip });
    }
    // The AI app: password sign-ins only (a passkey's wrap is for its browser),
    // and only where it's on. Said now the code has checked out, never before
    if (assistant) {
      const refusal = pendingPasskeyId !== null ? 'Sign in to the Chronicles AI app with your password' : await assistantSignInRefusal(account);
      if (refusal) {
        await sharedState.deleteToken(PENDING_2FA, pendingToken);
        await forgetPendingAssistant(pendingToken);
        logSecurityEvent('assistant_login_refused', { accountId: account.id, ip: req.ip });
        res.status(403).json({ error: refusal });
        return;
      }
    }

    const token = await createSession(account.id, account.tenantSchemaName, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      deviceInfo: assistant ? ASSISTANT_DEVICE : pendingPasskeyId !== null ? 'passkey' : 'password',
    });
    // Accepted — the pending token is spent, now that the session exists: one
    // cancelled meanwhile ("Sign out everywhere") is gone, and so is this sign-in
    if (!(await sessionStillEarned(token, account))) {
      await sharedState.deleteToken(PENDING_2FA, pendingToken);
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    // "Don't ask for a code on this browser for 30 days": only after the
    // authenticator's own code — a backup code is for when the phone is gone.
    // The same whether this sign-in started with the password or a passkey.
    // Made BEFORE the pending token is spent: "Sign out everywhere" (and the
    // changes that sign out likewise) cancel pending tokens first and forget
    // trusts last, so a trust made here is either swept by one that is under
    // way, or this sign-in finds its token gone below and takes the trust back.
    // Made after, a trust could outlive the sweep that ended its session
    let trust: string | null = null;
    if (trustBrowser && factor === 'totp' && !assistant) {
      try {
        trust = await trustDevice(account.id, browserLabel(req.headers['user-agent']));
      } catch (err) {
        // The sign-in stands; the next one asks for a code as usual
        console.error('Trust browser error:', err instanceof Error ? err.message : 'Unknown error');
      }
    }
    const dropTrust = async () => { if (trust) await forgetTrustToken(trust).catch(() => { /* swept already */ }); };
    if ((await sharedState.takeToken(PENDING_2FA, pendingToken)) !== account.id) {
      await dropTrust();
      try { await revokeSession(token.slice(0, 12), 'credentials_changed'); } catch { /* already gone */ }
      logSecurityEvent('login_superseded', { accountId: account.id });
      res.status(401).json({ error: 'Verification session expired. Please log in again.' });
      return;
    }
    if (assistant) await forgetPendingAssistant(pendingToken);
    // The passkey must still be on the account now the session exists ("Remove
    // all passkeys" after a lost device may have landed meanwhile)
    let passkeyWrap: { credentialId: string; wrappedMK: string; wrapIv: string } | null = null;
    if (pendingPasskeyId !== null) {
      await forgetPendingPasskey(pendingToken);
      const passkey = await findAccountPasskey(pendingPasskeyId, account.id);
      if (!passkey) {
        await dropTrust();
        try { await revokeSession(token.slice(0, 12), 'credentials_changed'); } catch { /* already gone */ }
        logSecurityEvent('login_superseded', { accountId: account.id });
        res.status(401).json({ error: 'Verification session expired. Please log in again.' });
        return;
      }
      passkeyWrap = {
        credentialId: passkey.credentialId,
        wrappedMK: Buffer.from(passkey.wrappedMK).toString('base64'),
        wrapIv: Buffer.from(passkey.wrapIv).toString('base64'),
      };
    }

    if (trust) {
      res.cookie(TRUST_COOKIE, trust, TRUST_COOKIE_OPTIONS);
      logSecurityEvent('browser_trusted', { accountId: account.id, ip: req.ip });
    }

    logSecurityEvent(assistant ? 'assistant_login_success' : 'login_success', { accountId: account.id, ip: req.ip, details: passkeyWrap ? { method: 'passkey' } : undefined });
    rememberSignInNetwork(req, account.id);
    const user = signedInUser(account);
    if (assistant) {
      res.json({ user, encryption: buildEncryptionResponse(account), token });
      return;
    }
    try { await revokeBrowserSession(req); } catch { /* best effort: the new session works either way */ }
    rememberKnownDevice(res, account);
    setSessionCookie(res, token);
    // A passkey sign-in gets that passkey's wrap, never the password wrap
    res.json(passkeyWrap ? { user, passkey: passkeyWrap } : { user, encryption: buildEncryptionResponse(account) });
  } catch (err) {
    console.error('2FA login error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Verification failed' });
  }
});

// =============================================================================
// POST /api/auth/2fa/setup — Generate TOTP secret and QR code (not saved yet)
// =============================================================================
router.post('/2fa/setup', authLimiter, authMiddleware, async (req, res) => {
  try {
    const secret = generateSecret();
    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { email: true },
    });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    const otpAuthUrl = generateURI({ label: account.email, issuer: 'Chronicles', secret });
    const qrCodeUrl = await QRCode.toDataURL(otpAuthUrl);
    res.json({ secret, qrCodeUrl });
  } catch (err) {
    console.error('2FA setup error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: '2FA setup failed' });
  }
});

// =============================================================================
// POST /api/auth/2fa/enable — Confirm TOTP code and save secret + backup codes
// =============================================================================
router.post('/2fa/enable', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = enable2FASchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }

    const { secret, code, currentAuthSecret, confirmToken } = parsed.data;

    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true, totpBackupCodes: true },
    });
    if (!account) {
      logSecurityEvent('2fa_enable_failed', { accountId: req.auth!.accountId, ip: req.ip });
      res.status(401).json({ error: 'Current password incorrect' });
      return;
    }
    // No second factor to ask for yet — it is what's being turned on
    if (!(await confirmIdentity(req, res, account, { authSecret: currentAuthSecret, confirmToken }, '2fa-enable', '2fa_enable_failed', { secondFactor: false }))) return;
    // Replacing a live authenticator goes through disable (password) first
    if (account.totpEnabled) {
      res.status(409).json({ error: 'Two-factor authentication is already on' });
      return;
    }

    let step: number | null = null;
    try {
      const result = verifySync({ token: code, secret, epochTolerance: TOTP_TOLERANCE_SECONDS });
      if (result.valid) step = 'timeStep' in result ? result.timeStep : 0;
    } catch {
      step = null;
    }
    if (step === null) {
      res.status(400).json({ error: 'Invalid code — check your authenticator app and try again' });
      return;
    }

    // Generate 8 single-use backup codes
    const backupCodes: string[] = [];
    const hashedCodes: string[] = [];
    for (let i = 0; i < 8; i++) {
      const raw = crypto.randomBytes(6).toString('hex'); // 12 hex chars
      const formatted = `${raw.slice(0, 6)}-${raw.slice(6)}`; // xxxxxx-xxxxxx
      backupCodes.push(formatted);
      hashedCodes.push(await hashBackupCode(formatted));
    }

    const sealedSecret = sealTotpSecret(secret, req.auth!.accountId);
    // Like a password change: pending sign-ins are cancelled and every other
    // session is signed out, in one transaction with the change; this one stays
    await changeSignInAndSignOutOthers(req.auth!.accountId, req.auth!.selector, '2fa_enabled',
      { totpSecret: sealedSecret, totpEnabled: true, totpBackupCodes: hashedCodes });
    // A fresh count, then the enabling code's step marked used, so that same
    // code can't then finish a sign-in (replay)
    await clearTwoFAState(account.id);
    await sharedState.advance(TOTP_STEP, String(account.id), step, TOTP_STEP_TTL_MS);
    clearTrustCookie(res);

    // Every known-device cookie from before is void now (they needed only the
    // password); this browser, which just showed the authenticator, stays known
    rememberKnownDevice(res, { id: account.id, email: account.email, passwordHash: account.passwordHash, totpEnabled: true, totpSecret: sealedSecret });

    logSecurityEvent('2fa_enabled', { accountId: req.auth!.accountId, ip: req.ip });
    res.json({ backupCodes });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('2FA enable error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: '2FA enable failed' });
  }
});

// =============================================================================
// DELETE /api/auth/2fa — Disable 2FA (requires password confirmation)
// =============================================================================
router.delete('/2fa', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = disable2FASchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password and a code from your authenticator app (or a backup code) are required' });
      return;
    }

    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true, totpBackupCodes: true },
    });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    if (!(await confirmIdentity(req, res, account, { authSecret: parsed.data.authSecret, code: parsed.data.code, confirmToken: parsed.data.confirmToken }, '2fa-disable', '2fa_disable_failed', { wrongPassword: 'Incorrect password' }))) return;

    // Like turning it on: every other session is signed out, so one that was
    // let in before stays out (this one stays) — one transaction with the change
    await changeSignInAndSignOutOthers(req.auth!.accountId, req.auth!.selector, '2fa_disabled',
      { totpSecret: null, totpEnabled: false, totpBackupCodes: [] });
    await clearTwoFAState(req.auth!.accountId);
    clearTrustCookie(res);

    rememberKnownDevice(res, { id: account.id, email: account.email, passwordHash: account.passwordHash, totpEnabled: false, totpSecret: null });

    logSecurityEvent('2fa_disabled', { accountId: req.auth!.accountId, ip: req.ip });
    res.json({ success: true });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('2FA disable error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: '2FA disable failed' });
  }
});

// =============================================================================
// DELETE /api/auth/account — permanently delete the account and all its data
// =============================================================================
router.delete('/account', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = deleteAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password is required' });
      return;
    }

    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true, totpBackupCodes: true },
    });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    if (!(await confirmIdentity(req, res, account, { authSecret: parsed.data.authSecret, code: parsed.data.code, confirmToken: parsed.data.confirmToken }, 'delete-account', 'account_delete_failed', { wrongPassword: 'Incorrect password' }))) return;

    // Revoke Google Calendar access at Google before the token row is deleted
    await revokeGoogleAccess(account.id);
    await deleteAccountById(account.id);
    await clearTwoFAState(account.id);

    logSecurityEvent('account_deleted', { accountId: account.id, ip: req.ip });
    clearSessionCookies(res);
    clearTrustCookie(res);
    res.json({ success: true });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Account delete error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Account deletion failed' });
  }
});

// =============================================================================
// POST /api/auth/recovery-params — Get recovery key params for password reset
// =============================================================================
// The email goes in the body: in the address it would land in the host's
// access log, naming who is recovering (the invite code moved behind # for the
// same reason). GET, with the email in the query, still answers for a tab on
// the build before
const recoveryParams = async (req: Request, res: Response): Promise<void> => {
  const startTime = Date.now();
  try {
    const rawEmail = (req.method === 'POST' ? (req.body as { email?: unknown } | undefined)?.email : req.query.email) as string;
    if (!rawEmail || typeof rawEmail !== 'string' || rawEmail.length > 254) {
      res.status(400).json({ error: 'Email required' });
      return;
    }
    const emailParsed = emailSchema.safeParse(rawEmail);
    if (!emailParsed.success) {
      res.status(400).json({ error: 'Invalid email' });
      return;
    }
    const email = normalizeEmail(rawEmail);

    const account = await prisma.account.findUnique({
      where: { email },
      select: { recoveryKeySalt: true, encryptionEnabled: true, recoveryWrappedMK: true },
    });

    // The salt only — what the browser needs to make its proof of the recovery
    // key. The wrapped key itself comes from /recovery-wrap, for that proof.
    // A stable decoy for an unknown email, so it reads like a real one
    await constantTimeDelay(startTime);
    res.json({
      recoveryKeySalt: account?.encryptionEnabled && account.recoveryWrappedMK && account.recoveryKeySalt
        ? account.recoveryKeySalt
        : Buffer.from(decoyBytes(email, 'recovery-salt', 16), 'base64').toString('hex'),
    });
  } catch (err) {
    console.error('Recovery params error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed to fetch recovery params' });
  }
};
router.post('/recovery-params', authLimiter, recoveryParams);
router.get('/recovery-params', authLimiter, recoveryParams);

// =============================================================================
// POST /api/auth/recovery-key — Generate / regenerate recovery key (authenticated)
// =============================================================================
router.post('/recovery-key', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = saveRecoveryKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0].message });
      return;
    }
    const { currentAuthSecret, confirmToken, recoveryWrappedMK, recoveryWrapIv, recoveryKeyHash, recoveryKeySalt, code } = parsed.data;

    // Whoever sets the recovery key can later reset the password with it, so
    // a signed-in session alone must not be enough to replace it
    const account = await prisma.account.findUnique({
      where: { id: req.auth!.accountId },
      select: { id: true, email: true, passwordHash: true, totpEnabled: true, totpSecret: true, totpBackupCodes: true },
    });
    if (!account) {
      logSecurityEvent('recovery_key_regenerate_failed', { accountId: req.auth!.accountId, ip: req.ip });
      res.status(401).json({ error: 'Current password incorrect' });
      return;
    }
    if (!(await confirmIdentity(req, res, account, { authSecret: currentAuthSecret, code, confirmToken }, 'recovery-key', 'recovery_key_regenerate_failed'))) return;

    // Whoever held the old key may be the reason for replacing it: every other
    // session is signed out (this one stays), in one transaction with the change
    await changeSignInAndSignOutOthers(req.auth!.accountId, req.auth!.selector, 'recovery_key_changed', {
      recoveryWrappedMK: new Uint8Array(Buffer.from(recoveryWrappedMK, 'base64')),
      recoveryWrapIv: new Uint8Array(Buffer.from(recoveryWrapIv, 'base64')),
      recoveryKeyHash: sealRecoveryProof(recoveryKeyHash),
      recoveryKeySalt,
    });
    clearTrustCookie(res);
    logSecurityEvent('recovery_key_regenerated', { accountId: req.auth!.accountId, ip: req.ip });
    res.json({ success: true });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Recovery key regeneration error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed to save recovery key' });
  }
});


// =============================================================================
// POST /api/auth/password-wrap — the password wrap, against the password
// =============================================================================
// A tab holds the key but never the wrap, so to make another wrap of the key
// with the typed password (a new password, a recovery key, a passkey) it asks
// for the password wrap here. That wrap is what opens the journal, so this is
// confirmed exactly like the action it is for: the password and, with 2FA on,
// an authenticator or backup code — a stolen session plus a phished password
// gets nothing. The answer carries a single-use token for that action, so the
// action's own request doesn't need the (one-use) code a second time. Only the
// password wrap is returned, never the recovery wrap.
router.post('/password-wrap', strictLimiter, authMiddleware, confirmGate, async (req, res) => {
  try {
    const parsed = keyWrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter your account password' });
      return;
    }
    const account = await prisma.account.findUnique({ where: { id: req.auth!.accountId } });
    if (!account) {
      res.status(401).json({ error: 'Current password incorrect' });
      return;
    }
    const { currentAuthSecret, code, action } = parsed.data;
    if (!(await confirmIdentity(req, res, account, { authSecret: currentAuthSecret, code }, action, 'key_wrap_failed'))) return;
    const confirmToken = await issueConfirmToken(action, req.auth!.selector, account.id);
    res.json({
      confirmToken,
      encryption: {
        kekSalt: account.kekSalt ? Buffer.from(account.kekSalt).toString('base64') : null,
        encryptedMasterKey: account.encryptedMasterKey ? Buffer.from(account.encryptedMasterKey).toString('base64') : null,
        kekWrapIv: account.kekWrapIv ? Buffer.from(account.kekWrapIv).toString('base64') : null,
        kekIterations: account.kekIterations,
      },
    });
  } catch (err) {
    if (sendIfHasherBusy(err, res)) return;
    console.error('Key wrap error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed' });
  }
});

// =============================================================================
// Trusted browsers — the list in Settings → Security, and Forget
// =============================================================================
router.get('/trusted-browsers', authMiddleware, apiLimiter, async (req, res) => {
  try {
    const devices = await listTrustedDevices(req.auth!.accountId, trustToken(req));
    res.json(devices.map(d => ({
      id: d.id, label: d.label, isCurrent: d.isCurrent,
      createdAt: d.createdAt.toISOString(), expiresAt: d.expiresAt.toISOString(), lastUsedAt: d.lastUsedAt?.toISOString() ?? null,
    })));
  } catch (err) {
    console.error('Trusted browsers error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed to list trusted browsers' });
  }
});

router.delete('/trusted-browsers/:id', authMiddleware, apiLimiter, async (req, res) => {
  try {
    const id = parseId(String(req.params.id));
    if (Number.isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
    const devices = await listTrustedDevices(req.auth!.accountId, trustToken(req));
    const target = devices.find(d => d.id === id);
    if (!target || !(await forgetTrustedDevice(req.auth!.accountId, id))) { res.status(404).json({ error: 'Not found' }); return; }
    if (target.isCurrent) clearTrustCookie(res);
    logSecurityEvent('browser_trust_forgotten', { accountId: req.auth!.accountId, ip: req.ip });
    res.json({ success: true });
  } catch (err) {
    console.error('Forget trusted browser error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed' });
  }
});

export default router;
