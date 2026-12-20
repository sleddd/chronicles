/**
 * API client — single point of contact with the Express server
 * Always sends X-Requested-With header for CSRF protection on cookie-based auth
 */

import type { AiChatStatus, AnalyticsEvent, PublicShelfItem, PutPublicShelf } from '@shared/validation/schemas.js';
import { SETTING_EXISTS } from '@shared/validation/schemas.js';
import { entryCacheAvailable, readCache, replaceCache, applyToCache, knownScope, rememberScope, type WireEntry } from './entryCache.js';
import { recordCipher } from './recordCipher.js';
import { sealSetting } from './settingCipher.js';
import { sealMarkerHeld, noteSealMarker, legacyMigrationAllowed } from './sealedFormats.js';
import { missingDefaultTopics } from '../utils/defaultTopics.js';
import { useEntriesStore } from '../stores/entriesStore.js';

const BASE_URL = '/api';

interface RequestOptions {
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  /** 'omit' for public reads that must not carry the session (a public shelf) */
  credentials?: RequestCredentials;
}

/* The session this browser holds was ended by the server (revoked — signed out
   everywhere, a password change, signed in again elsewhere in this browser —
   expired or idle). Every data request then answers 401 with one of these, and
   retrying can't help, so the app is told once (SessionEndedGate in App.tsx)
   and signs out here. Other 401s (a wrong password under /auth, calendar sync's
   google_disconnected) are not this. */
const SESSION_ENDED = /^(Session revoked|Session expired|Invalid session|Authentication required)$/;
const SESSION_ENDED_EVENT = 'chronicles:session-ended';
/* Moves on with every sign-in. Signing in revokes the session the browser held
   before, so a request still in flight under the old one can come back
   "Session revoked" after the new one exists — that answer is about the old
   session and must not sign anyone out. */
const SIGN_IN_PATHS = new Set(['/auth/login', '/auth/login/2fa', '/auth/register', '/auth/recover', '/auth/passkey/verify']);
let sessionEpoch = 0;
/** When this tab last asked the server anything: the idle watch pings when someone
 *  is at the page but nothing has been sent for a while (useIdleSignOut) */
let lastRequestAt = 0;
export const lastRequestTime = (): number => lastRequestAt;

/** Listen for the server ending this browser's session. Returns unsubscribe. */
export function onSessionEnded(listener: (reason: string) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<string>).detail);
  window.addEventListener(SESSION_ENDED_EVENT, handler);
  return () => window.removeEventListener(SESSION_ENDED_EVENT, handler);
}

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterSec?: number,
    /** The error response's JSON body, for routes that return extra fields (e.g. requires2FA). */
    public body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Seconds to wait from a Retry-After / RateLimit-Reset header, if present. */
function retryAfterFrom(res: Response): number | undefined {
  const raw = res.headers.get('retry-after') ?? res.headers.get('ratelimit-reset');
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return Math.max(0, secs);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.round((at - Date.now()) / 1000)) : undefined;
}

/*
 * Identical GETs already in flight share one request — several components
 * load settings/entries on the same page load, which used to multiply
 * traffic (and burn through the server's rate limit).
 */
const inflight = new Map<string, Promise<unknown>>();

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body } = options;
  if (method === 'GET' && body === undefined) {
    const key = `${path}?${new URLSearchParams(options.params ?? {}).toString()}`;
    const pending = inflight.get(key) as Promise<T> | undefined;
    // Followers get their own copy so no caller can mutate another's data
    if (pending) return pending.then(v => structuredClone(v));
    const p = sendWhenFree<T>(path, options).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  return send<T>(path, options);
}

/**
 * A read the server put off for a moment (429 with a short Retry-After: this
 * account's other list requests are still being answered) is asked again, a
 * few times. Longer waits — the rate limits — go to the caller as before.
 */
const BUSY_RETRIES = 3;
const BUSY_MAX_WAIT_SEC = 5;
async function sendWhenFree<T>(path: string, options: RequestOptions): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send<T>(path, options);
    } catch (err) {
      const wait = err instanceof ApiError && err.status === 429 ? err.retryAfterSec : undefined;
      if (wait === undefined || wait > BUSY_MAX_WAIT_SEC || attempt >= BUSY_RETRIES) throw err;
      await new Promise(resolve => setTimeout(resolve, Math.max(wait, 1) * 1000));
    }
  }
}

/**
 * Send an entry write once more after a second when it fails on the server's
 * side, so a passing hiccup doesn't need a second click on Save. A 5xx means
 * the write was rolled back, so a repeat is safe; a lost connection is retried
 * only when repeating it can't make a copy (`retryNetwork`: updates, not creates).
 */
/** Fired on window when the server refuses a new entry's id (409):
 *  services/entryReseal.ts drops the ids this tab holds. An event, not an
 *  import, since entryReseal imports this module. */
export const ENTRY_ID_REFUSED = 'chronicles:entry-id-refused';

async function retryWrite<T>(write: () => Promise<T>, retryNetwork: boolean): Promise<T> {
  try {
    return await write();
  } catch (err) {
    const retryable = err instanceof ApiError ? err.status >= 500 : retryNetwork && err instanceof TypeError;
    if (!retryable) throw err;
    await new Promise(resolve => setTimeout(resolve, 1000));
    return write();
  }
}

async function send<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, params, credentials = 'include' } = options;

  let url = `${BASE_URL}${path}`;
  if (params) {
    const searchParams = new URLSearchParams(params);
    url += `?${searchParams.toString()}`;
  }

  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest', // CSRF protection
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const started = performance.now();
  lastRequestAt = Date.now();
  const epoch = sessionEpoch;
  const res = await fetch(url, {
    method,
    headers,
    credentials, // cookies, unless the caller asked for none
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  // Development only: name any request that keeps a page waiting
  const took = performance.now() - started;
  if (import.meta.env.DEV && took > 1000) console.info(`[slow request] ${method} ${path} ${res.status} ${(took / 1000).toFixed(1)}s`);

  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'Request failed' }));
    // Only a request sent under the current sign-in speaks for it
    if (res.status === 401 && epoch === sessionEpoch && !path.startsWith('/auth/') && typeof data.error === 'string' && SESSION_ENDED.test(data.error)) {
      window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, { detail: data.error }));
    }
    throw new ApiError(res.status, data.error || 'Request failed', res.status === 429 ? retryAfterFrom(res) : undefined, data);
  }

  // A sign-in succeeded: answers to requests sent before it no longer speak for this session
  if (SIGN_IN_PATHS.has(path)) sessionEpoch++;

  const contentType = res.headers.get('content-type');
  if (!contentType?.includes('application/json')) {
    throw new ApiError(res.status, 'Unexpected response content type');
  }

  return res.json();
}

// =============================================================================
// Auth
// =============================================================================

/** A sensitive action is confirmed with the password's derived secret, or with
 *  the single-use token a passkey touch earned (never both) */
export type PasswordOrToken<K extends string> =
  | ({ [P in K]: string } & { confirmToken?: undefined })
  | ({ [P in K]?: undefined } & { confirmToken: string });

export type ConfirmAction = 'change-password' | 'recovery-key' | 'passkey-add' | 'passkey-remove' | '2fa-enable' | '2fa-disable' | 'delete-account';

export interface KeyWrapData {
  encryptionEnabled: boolean;
  kekSalt: string | null;
  encryptedMasterKey: string | null;
  kekWrapIv: string | null;
  kekIterations: number;
}
/** A passkey's wrap of the master key: what its PRF secret opens */
export interface PasskeyWrap { credentialId: string; wrappedMK: string; wrapIv: string }
export interface PasskeyInfo { id: number; credentialId?: string; name: string; synced: boolean; createdAt: string; lastUsedAt: string | null }
export interface TrustedBrowserInfo { id: number; label: string; isCurrent: boolean; createdAt: string; expiresAt: string; lastUsedAt: string | null }
/** WebAuthn options as the server sends them (base64url strings where the browser wants bytes) */
export interface PasskeyRequestOptions {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: { id: string; type: 'public-key'; transports?: string[] }[];
}
export interface PasskeyCreationOptions {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout?: number;
  excludeCredentials?: { id: string; type: 'public-key'; transports?: string[] }[];
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
}

export const auth = {
  /** Who is signed in (never the key wrap). Also tells the server someone is at the page. */
  me: () => request<{ user: { email: string; username: string; totpEnabled: boolean; userId?: string } }>('/auth/me'),
  register: (data: {
    email: string;
    username: string;
    authSecret: string;
    encryptedMasterKey: string;
    kekSalt: string;
    kekWrapIv: string;
    recoveryWrappedMK: string;
    recoveryWrapIv: string;
    recoveryKeyHash: string;
    recoveryKeySalt: string;
    /** The beta invite code from the sign-up link */
    inviteCode?: string;
  }) => request<{ user: { email: string; username: string } }>('/auth/register', { method: 'POST', body: data }),

  // authSecret comes from deriveAuthSecret — the password itself is never sent
  login: (data: { email: string; authSecret: string }) =>
    request<
      | {
          requires2FA: true;
          pendingToken: string;
        }
      | {
          requires2FA?: false;
          user: { email: string; username: string; totpEnabled: boolean };
          encryption: {
            encryptionEnabled: boolean;
            kekSalt: string | null;
            encryptedMasterKey: string | null;
            kekWrapIv: string | null;
            kekIterations: number;
          };
        }
    >('/auth/login', { method: 'POST', body: data }),

  /** Finishes a password sign-in (the password wrap in `encryption`) or a
   *  passkey sign-in on a 2FA account (that passkey's wrap in `passkey`) */
  submit2FA: (data: { pendingToken: string; code: string; trustBrowser?: boolean }) =>
    request<{
      user: { email: string; username: string; totpEnabled: boolean };
      passkey?: PasskeyWrap;
      encryption?: {
        encryptionEnabled: boolean;
        kekSalt: string | null;
        encryptedMasterKey: string | null;
        kekWrapIv: string | null;
        kekIterations: number;
      };
    }>('/auth/login/2fa', { method: 'POST', body: data }),

  setup2FA: () =>
    request<{ secret: string; qrCodeUrl: string }>('/auth/2fa/setup', { method: 'POST' }),

  enable2FA: (data: { secret: string; code: string } & PasswordOrToken<'currentAuthSecret'>) =>
    request<{ backupCodes: string[] }>('/auth/2fa/enable', { method: 'POST', body: data }),

  disable2FA: (data: { code?: string } & PasswordOrToken<'authSecret'>) =>
    request<{ success: boolean }>('/auth/2fa', { method: 'DELETE', body: data }),

  /** `forgetBrowser`: the person pressed Sign out, which also ends this browser's
   *  trust (skip the 2FA code). A session that ends by itself keeps it. */
  logout: (forgetBrowser = false) => request<{ success: boolean }>('/auth/logout', { method: 'POST', body: { forgetBrowser } }),

  deleteAccount: (data: { code?: string } & PasswordOrToken<'authSecret'>) =>
    request<{ success: boolean }>('/auth/account', { method: 'DELETE', body: data }),

  /** The password wrap, against the password and (with 2FA on) a code, for one
   *  action. Answers with a single-use token that confirms that action. */
  passwordWrap: (data: { currentAuthSecret: string; action: ConfirmAction; code?: string }) =>
    request<{ confirmToken: string; encryption: Pick<KeyWrapData, 'kekSalt' | 'encryptedMasterKey' | 'kekWrapIv' | 'kekIterations'> }>(
      '/auth/password-wrap', { method: 'POST', body: data }),

  // --- Passkeys ------------------------------------------------------------
  passkeyLoginOptions: () => request<{ options: PasskeyRequestOptions }>('/auth/passkey/options', { method: 'POST' }),
  /** With 2FA on (and this browser not trusted) the answer is a pending token
   *  for the code, like a password sign-in's; the wrap comes from submit2FA */
  passkeyLogin: (response: unknown) =>
    request<
      | { user: { email: string; username: string; totpEnabled: boolean }; passkey: PasskeyWrap; requires2FA?: undefined }
      | { requires2FA: true; pendingToken: string }
    >('/auth/passkey/verify', { method: 'POST', body: { response } }),
  passkeys: () => request<PasskeyInfo[]>('/auth/passkeys'),
  /** The account's passkeys as a device's passkey store wants them (services/passkeys.ts `syncPasskeysWithDevice`) */
  passkeysAccepted: () => request<{ rpId: string; userId: string; credentialIds: string[] }>('/auth/passkeys/accepted'),
  passkeyRegisterOptions: () => request<{ options: PasskeyCreationOptions }>('/auth/passkeys/register/options', { method: 'POST' }),
  passkeyRegister: (data: { response: unknown; wrappedMK: string; wrapIv: string; name: string; code?: string } & PasswordOrToken<'currentAuthSecret'>) =>
    request<{ passkeys: PasskeyInfo[] }>('/auth/passkeys/register/verify', { method: 'POST', body: data }),
  passkeyRename: (id: number, name: string) =>
    request<{ success: boolean }>(`/auth/passkeys/${id}`, { method: 'PATCH', body: { name } }),
  passkeyRemove: (id: number, data: { code?: string } & PasswordOrToken<'currentAuthSecret'>) =>
    request<{ passkeys: PasskeyInfo[] }>(`/auth/passkeys/${id}/remove`, { method: 'POST', body: data }),
  passkeyRemoveAll: (data: { code?: string } & PasswordOrToken<'currentAuthSecret'>) =>
    request<{ passkeys: PasskeyInfo[] }>('/auth/passkeys/remove-all', { method: 'POST', body: data }),
  /** Confirm one sensitive action with a passkey touch: a challenge, then a single-use token */
  confirmOptions: (action: ConfirmAction) =>
    request<{ options: PasskeyRequestOptions }>('/auth/confirm/options', { method: 'POST', body: { action } }),
  /** `code`: with 2FA on, the authenticator or backup code goes with the touch */
  confirmVerify: (action: ConfirmAction, response: unknown, code?: string) =>
    request<{ confirmToken: string; passkey: PasskeyWrap }>('/auth/confirm/verify', { method: 'POST', body: { action, response, ...(code ? { code } : {}) } }),

  // --- Trusted browsers (skip the 2FA code at sign-in) -----------------------
  trustedBrowsers: () => request<TrustedBrowserInfo[]>('/auth/trusted-browsers'),
  forgetTrustedBrowser: (id: number) => request<{ success: boolean }>(`/auth/trusted-browsers/${id}`, { method: 'DELETE' }),

  changePassword: (data: {
    newAuthSecret: string;
    newEncryptedMasterKey: string;
    newKekSalt: string;
    newKekWrapIv: string;
    /** Authenticator or backup code — required with the password when the account has 2FA on */
    code?: string;
    /** Re-encrypt the journal under a new master key (services/rekey.ts) */
    rekey?: RekeyCommit;
  } & PasswordOrToken<'currentAuthSecret'>) => request<{ success: boolean }>('/auth/change-password', { method: 'POST', body: data }),

  /** A re-encryption still under way: the old key, sealed under the new one */
  rekeyStatus: () =>
    request<{ pending: false } | { pending: true; rekeyId: string; oldKey: string; oldKeyIv: string }>('/auth/rekey'),

  /** Take (or keep) the re-encryption job for this browser: one runs it at a time */
  rekeyClaim: (rekeyId: string, runner: string) =>
    request<{ pending: boolean; claimed: boolean }>('/auth/rekey/claim', { method: 'POST', body: { rekeyId, runner } }),

  /** Every record is under the new key: the server drops the old one (only for the browser holding the job) */
  rekeyFinish: (rekeyId: string, runner: string) =>
    request<{ finished: boolean }>('/auth/rekey/finish', { method: 'POST', body: { rekeyId, runner } }),

  changeEmail: (data: { newEmail: string; currentAuthSecret: string; newAuthSecret: string; code?: string }) =>
    request<{ success: boolean; email: string }>('/auth/change-email', { method: 'POST', body: data }),

  /** The salt for the recovery proof — all an email alone gets */
  getRecoveryParams: (email: string) =>
    // In the body, never the address: a host's access log would name who is recovering
    request<{ recoveryKeySalt: string | null }>('/auth/recovery-params', { method: 'POST', body: { email } }),

  /** The recovery key's wrap of the master key, for a proof of that key (and a
   *  2FA code when the account has 2FA). `recoveryToken` then stands in for the
   *  code at `recover`, since a code works once */
  recoveryWrap: (data: { email: string; recoveryProof: string; code?: string }) =>
    request<{ recoveryWrappedMK: string; recoveryWrapIv: string; recoveryToken: string; totpEnabled: boolean }>(
      '/auth/recovery-wrap', { method: 'POST', body: data }),

  recover: (data: {
    email: string;
    /** deriveRecoveryProof(recoveryKey, recoveryKeySalt) — never the key itself */
    recoveryProof: string;
    newAuthSecret: string;
    newEncryptedMasterKey: string;
    newKekSalt: string;
    newKekWrapIv: string;
    newRecoveryWrappedMK: string;
    newRecoveryWrapIv: string;
    newRecoveryKeyHash: string;
    newRecoveryKeySalt: string;
    /** Authenticator or backup code — required when the account has 2FA on… */
    code?: string;
    /** …unless the token from `recoveryWrap`, which already checked one, is still good */
    recoveryToken?: string;
    /** Also remove every passkey (a device was lost) */
    removePasskeys?: boolean;
  }) => request<{
    user: { email: string; username: string };
    encryption: Record<string, unknown>;
  }>('/auth/recover', { method: 'POST', body: data }),

  saveRecoveryKey: (data: {
    recoveryWrappedMK: string;
    recoveryWrapIv: string;
    recoveryKeyHash: string;
    recoveryKeySalt: string;
    code?: string;
  } & PasswordOrToken<'currentAuthSecret'>) => request<{ success: boolean }>('/auth/recovery-key', { method: 'POST', body: data }),
};

// =============================================================================
// Entries
// =============================================================================

function withoutTopicLink(data: Record<string, unknown>): Record<string, unknown> {
  const { taxonomyIds: _omit, ...rest } = data;
  return rest;
}

const ENTRY_PAGE = 5000;

// Every entry, newest first, a page at a time while the server says there's
// more — one request for almost everyone. A page stops at ENTRY_PAGE entries
// or a byte cap, so the next offset is what came back. Ids seen on an earlier
// page are skipped: an entry saved meanwhile shifts the pages by one.
async function allEntryPages(): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  for (let offset = 0; ; ) {
    const page = await request<{ entries: Record<string, unknown>[]; more: boolean }>(`/entries?v=2&limit=${ENTRY_PAGE}${offset ? `&offset=${offset}` : ''}`);
    if (!page || !Array.isArray(page.entries)) return page as unknown as Record<string, unknown>[];
    for (const e of page.entries) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      all.push(e);
    }
    if (!page.more || page.entries.length === 0) return all;
    offset += page.entries.length;
  }
}

type EntryChanges =
  | { reset: true; scope: string }
  | { reset: false; scope: string; cursor: string; entries: WireEntry[]; deleted: number[] };

// Once a week the browser's copy is checked against the server (how many
// entries, and the sum of their ids); a copy that disagrees is downloaded again
const FULL_RELOAD_MS = 7 * 24 * 60 * 60 * 1000;

/** Does this copy hold exactly the entries the server has? False when it can't be told (an older server, a failed request) */
async function copyMatchesServer(rows: Iterable<WireEntry>): Promise<boolean> {
  try {
    const server = await request<{ count?: unknown; idSum?: unknown }>('/entries/fingerprint');
    if (typeof server.count !== 'number' || typeof server.idSum !== 'string') return false;
    let count = 0;
    let idSum = 0n;
    for (const row of rows) { count++; idSum += BigInt(row.id); }
    return count === server.count && idSum.toString() === server.idSum;
  } catch {
    return false;
  }
}

// The server's order: newest first, then highest id
function newestFirst(rows: WireEntry[]): WireEntry[] {
  return rows.sort((a, b) => (Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt))) || (b.id - a.id));
}

// Batch creates: the server takes up to 100 entries and a 5 MB body
const BATCH_ENTRIES = 50;
const BATCH_BYTES = 3_500_000;

export const entries = {
  // Every entry, newest first. With a browser cache (IndexedDB), only what
  // changed since the last visit is downloaded; otherwise the whole journal is.
  // Server errors (401, 429…) reach the caller as before; a cache that can't
  // be read or written just means a full download.
  getAll: async (): Promise<Record<string, unknown>[]> => {
    if (!entryCacheAvailable()) return allEntryPages();
    const { cursor, scope } = await request<{ cursor: string; scope: string }>('/entries/cursor');
    rememberScope(scope);
    const cached = await readCache(scope).catch(() => null);
    if (cached) {
      const changes = await request<EntryChanges>(`/entries/changes?since=${cached.cursor}`);
      if (!changes.reset && changes.scope === scope) {
        const byId = new Map(cached.rows.map(r => [r.id, r]));
        for (const e of changes.entries) byId.set(e.id, e);
        for (const id of changes.deleted) byId.delete(id);
        // A copy a week old is trusted for another week only if it still holds
        // exactly the server's entries; otherwise everything is downloaded again
        const due = Date.now() - cached.fullAt >= FULL_RELOAD_MS;
        if (!due || await copyMatchesServer(byId.values())) {
          await applyToCache(scope, changes.cursor, changes.entries, changes.deleted, due ? Date.now() : undefined).catch(() => {});
          return newestFirst([...byId.values()]);
        }
      }
    }
    // The cursor was taken before this load, so nothing written during it is missed
    const rows = await allEntryPages();
    await replaceCache(scope, cursor, rows as WireEntry[]).catch(() => {});
    return rows;
  },

  /**
   * What changed on the server since this browser's copy (another device, the
   * Chronicles AI app): the entries written and the ids deleted, with the copy
   * moved on. `null` when there is no copy to compare against (no IndexedDB,
   * another scope) or the server asks for a full download — the open page
   * keeps what it has, and the next sign-in downloads everything.
   */
  changesSince: async (): Promise<{ entries: WireEntry[]; deleted: number[] } | null> => {
    if (!entryCacheAvailable()) return null;
    // The label is asked for only when this page hasn't been told it yet (/changes names it too)
    let scope = knownScope();
    if (!scope) {
      scope = (await request<{ cursor: string; scope: string }>('/entries/cursor')).scope;
      rememberScope(scope);
    }
    const cached = await readCache(scope).catch(() => null);
    if (!cached) return null;
    const changes = await request<EntryChanges>(`/entries/changes?since=${cached.cursor}`);
    if (changes.scope !== scope) { rememberScope(null); return null; }
    if (changes.reset) return null;
    await applyToCache(scope, changes.cursor, changes.entries, changes.deleted).catch(() => {});
    return { entries: changes.entries, deleted: changes.deleted };
  },

  get: (id: number) => request<Record<string, unknown>>(`/entries/${id}`),

  // An entry's topic lives only in its encrypted metadata (`_taxonomyId`);
  // the plaintext topic link is never sent, so the server can't tell which
  // entries are, say, Medication or Symptom.
  // Entries are encrypted bound to their id (format 3): a new entry is created
  // under the id it was encrypted for (`encryptNewPost` reserves it).
  // A 409 is an id the server holds no reservation for: every id this tab
  // still holds may be as stale (handed out before reservations were
  // recorded, or expired), so they're dropped and the next save reserves fresh
  create: async (data: Record<string, unknown> & { id: number }) => {
    try {
      return await retryWrite(() => request<Record<string, unknown>>('/entries', { method: 'POST', body: { ...withoutTopicLink(data), format: 3 } }), false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && typeof window !== 'undefined') window.dispatchEvent(new Event(ENTRY_ID_REFUSED));
      throw err;
    }
  },

  /**
   * Create many entries (imports) in as few requests as possible: one per 50
   * entries or ~3.5 MB, so a big import stays well under the per-account
   * request limit and the 5 MB body cap. Returns the created entries in order.
   */
  createMany: async (list: (Record<string, unknown> & { id: number })[]): Promise<Record<string, unknown>[]> => {
    const made: Record<string, unknown>[] = [];
    let chunk: Record<string, unknown>[] = [];
    let bytes = 0;
    const send = async () => {
      if (!chunk.length) return;
      made.push(...await request<Record<string, unknown>[]>('/entries/batch', { method: 'POST', body: { entries: chunk } }));
      chunk = [];
      bytes = 0;
    };
    for (const data of list) {
      const body: Record<string, unknown> = { ...withoutTopicLink(data), format: 3 };
      const size = String(body.contentEncrypted ?? '').length + String(body.metadataEncrypted ?? '').length;
      if (chunk.length && (chunk.length >= BATCH_ENTRIES || bytes + size > BATCH_BYTES)) await send();
      chunk.push(body);
      bytes += size;
    }
    await send();
    return made;
  },

  update: (id: number, data: Record<string, unknown>) =>
    retryWrite(() => request<Record<string, unknown>>(`/entries/${id}`, {
      method: 'PUT',
      body: { ...withoutTopicLink(data), ...(data.contentEncrypted !== undefined && { format: 3 }) },
    }), true),

  /** Reserve ids for new entries (each is encrypted bound to its id before it's created). */
  reserveIds: (count = 1) =>
    request<{ ids: number[] }>('/entries/ids', { method: 'POST', body: { count } }),

  /** Re-save older entries in the id-bound format (up to 100 at a time; keeps updated_at). */
  reseal: (entries: { id: number; updatedAt: string; contentEncrypted: string; contentIv: string; metadataEncrypted: string; metadataIv: string }[]) =>
    request<{ resealed: number }>('/entries/reseal', { method: 'PUT', body: { entries: entries.map(e => ({ ...e, format: 3 })) } }),

  delete: (id: number) =>
    request<{ success: boolean }>(`/entries/${id}`, { method: 'DELETE' }),

  /**
   * Delete several entries, 100 a request (one request an entry stopped a big
   * clean-up at the per-account request limit). Ids already gone count as
   * done. Returns the ids whose request went through, in order: a request that
   * fails stops there, and `error` says why, so the caller knows which are left.
   */
  deleteMany: async (ids: number[]): Promise<{ deleted: number[]; error?: unknown }> => {
    const deleted: number[] = [];
    for (let i = 0; i < ids.length; i += DELETE_BATCH) {
      const batch = ids.slice(i, i + DELETE_BATCH);
      try {
        await request<{ success: boolean; deleted: number }>('/entries/delete', { method: 'POST', body: { ids: batch } });
      } catch (error) {
        return { deleted, error };
      }
      deleted.push(...batch);
    }
    return { deleted };
  },
};

/** How many entries one delete request names (the server takes up to 100). */
const DELETE_BATCH = 100;

// =============================================================================
// Topics
// =============================================================================

// =============================================================================
// Seal markers — sealed settings recording that an account has moved a kind of
// record to its bound format (topics, doses). Until the marker exists the
// older form still opens (and is re-saved); after, it's refused, so an old
// ciphertext the server kept can't be replayed. Checked once per unlock; a
// marker the server leaves out is backed by sealedFormats.ts.
// =============================================================================

const sealMarkers = new Map<string, Promise<boolean>>();

function sealMarkerPresent(key: string): Promise<boolean> {
  let p = sealMarkers.get(key);
  if (!p) {
    p = settings.getAll().then(rows => sealMarkerHeld(key, rows.some(r => r.key === key && r.value !== null && r.value !== undefined)));
    p.catch(() => sealMarkers.delete(key));
    sealMarkers.set(key, p);
  }
  return p;
}

async function writeSealMarker(key: string): Promise<void> {
  await settings.upsert(key, await sealSetting(key, true, recordCipher().encryptBytes));
  noteSealMarker(key);
  sealMarkers.set(key, Promise.resolve(true));
}

/** On lock: the next unlock (maybe another account) checks again. */
export function clearSealMarkers(): void {
  sealMarkers.clear();
  forgetAllDoses();
}

// Topic names and icons are encrypted here (one { name, icon } payload, kind
// 'topic', AAD bound to the topic's id); the server stores only the payload
// and the colour. A new topic reserves its id first. Topics sealed before the
// id binding (AAD 'v1') open once and are re-sealed; then the marker
// TOPICS_SEAL_MARKER is written and that form is refused.
// Missing default topics are seeded here too, encrypted.

export interface TopicRecord { id: number; name: string; icon: string | null; color: string | null; sort_order?: number }
interface TopicWire {
  id: number; name: string | null; icon: string | null; color: string | null;
  sort_order?: number; payload: string | null; iv: string | null;
}

const TOPIC_KIND = 'topic';
const TOPIC_OLDER_AAD_ID = 'v1';
const TOPICS_SEAL_MARKER = 'topicsSealV2';

async function sealTopic(id: number, name: string, icon: string | null | undefined) {
  return { ...(await recordCipher().encrypt(TOPIC_KIND, String(id), { name, icon: icon ?? null })), format: 2 as const };
}

async function openTopic(w: TopicWire, allowOlder: boolean): Promise<{ topic: TopicRecord; older: boolean }> {
  const base = { id: w.id, color: w.color, sort_order: w.sort_order };
  if (w.payload && w.iv) {
    const open = (aadId: string) => recordCipher().decrypt<{ name: string; icon: string | null }>(TOPIC_KIND, aadId, w.payload!, w.iv!);
    try {
      const p = await open(String(w.id));
      return { topic: { ...base, name: p.name, icon: p.icon ?? null }, older: false };
    } catch {
      if (allowOlder) {
        try {
          const p = await open(TOPIC_OLDER_AAD_ID);
          return { topic: { ...base, name: p.name, icon: p.icon ?? null }, older: true };
        } catch { /* unreadable */ }
      }
    }
    return { topic: { ...base, name: 'Unreadable topic', icon: null }, older: false };
  }
  // A plaintext name is never trusted: every topic is sealed in the browser
  return { topic: { ...base, name: 'Untitled topic', icon: null }, older: false };
}

let seedingDefaults: Promise<void> | null = null;
// Topic ids this tab was handed (cleared with the topics on lock): one the
// server hands out twice, or one a topic already has, is refused — a new topic
// sealed under an existing id would be valid for that topic too
const issuedTopicIds = new Set<number>();

/** A fresh id for a new topic (its payload is bound to it). */
async function reserveTopicId(): Promise<number> {
  const { ids } = await request<{ ids: number[] }>('/topics/ids', { method: 'POST', body: { count: 1 } });
  const id = ids[0];
  const known = useEntriesStore.getState().allTopics.some(t => t.id === id);
  if (!Number.isSafeInteger(id) || id <= 0 || known || issuedTopicIds.has(id)) {
    throw new Error('The server reserved a topic id already in use');
  }
  issuedTopicIds.add(id);
  return id;
}

/** On lock / sign-out, with the rest of the decrypted state. */
export function clearIssuedTopicIds(): void {
  issuedTopicIds.clear();
}

async function loadTopics(seed: boolean): Promise<TopicRecord[]> {
  const [rows, migrated] = await Promise.all([request<TopicWire[]>('/topics'), sealMarkerPresent(TOPICS_SEAL_MARKER)]);
  // Only rows with a real id, each once. The id goes into the payload's AAD
  // as text, so an id sent as "v1" would open a payload from before topics
  // were bound to their id, and one sent as "12" would slip past the check
  // that a new topic never takes an id already in use
  const ids = new Set<number>();
  const wires = (Array.isArray(rows) ? rows : []).filter(w => {
    if (!w || !Number.isSafeInteger(w.id) || w.id <= 0 || ids.has(w.id)) return false;
    ids.add(w.id);
    return true;
  });
  const opened = await Promise.all(wires.map(w => openTopic(w, !migrated)));
  // Re-sealing launders what the server served, so only a browser that knew
  // the account before this sign-in does it (sealedFormats.ts); elsewhere the
  // older topics are shown as they are (with none, the marker is written:
  // that launders nothing)
  if (!migrated && (legacyMigrationAllowed() || !opened.some(o => o.older))) {
    // Re-seal topics still in the older form, then mark the account done
    const results = await Promise.all(opened.filter(o => o.older).map(async o => {
      try { await request(`/topics/${o.topic.id}`, { method: 'PUT', body: await sealTopic(o.topic.id, o.topic.name, o.topic.icon) }); return true; }
      catch { return false; }
    }));
    if (results.every(Boolean)) await writeSealMarker(TOPICS_SEAL_MARKER).catch(() => { /* next load */ });
  }
  const list = opened.map(o => o.topic);
  const missing = seed ? missingDefaultTopics(list) : [];
  if (!missing.length) return list;
  // One seeding at a time in this tab, so two loads can't add a default twice
  seedingDefaults ??= (async () => {
    for (const t of missing) await topics.create(t).catch(() => { /* next load */ });
  })().finally(() => { seedingDefaults = null; });
  await seedingDefaults;
  return loadTopics(false);
}

/** A single topic from the server, only if it is the one asked for: the id goes into the
 *  AAD as text, so an id like "v1" would open a payload from before topics were bound */
function sameTopic(w: TopicWire, id: number): TopicWire {
  if (!w || !Number.isSafeInteger(w.id) || w.id !== id) throw new Error('Topic answer doesn’t match the topic asked for');
  return w;
}

/** The server's "update Chronicles" 409 (a plaintext write), never worth a retry */
function isOutdatedTopicAnswer(err: ApiError): boolean {
  return /update chronicles/i.test(err.message);
}

/**
 * A few of the account's sealed topics, as the server holds them, for checking
 * that a key opens this journal before it is installed (Face ID unlock inside
 * Smith: a wrap kept on the device may hold a key the journal has since left).
 * Nothing is decrypted here.
 */
export async function sealedTopicSamples(limit = 3): Promise<{ id: number; payload: string; iv: string }[]> {
  const rows = await request<TopicWire[]>('/topics');
  return (Array.isArray(rows) ? rows : [])
    .filter(w => w && Number.isSafeInteger(w.id) && w.id > 0 && typeof w.payload === 'string' && typeof w.iv === 'string')
    .slice(0, limit)
    .map(w => ({ id: w.id, payload: w.payload as string, iv: w.iv as string }));
}

/** The AAD id topics were sealed under before the id binding (openTopic tries it second) */
export const OLDER_TOPIC_AAD_ID = TOPIC_OLDER_AAD_ID;

export const topics = {
  getAll: () => loadTopics(true),

  create: async (data: { name: string; icon?: string | null; color?: string }): Promise<TopicRecord> => {
    const attempt = async () => {
      const id = await reserveTopicId();
      const sealed = await sealTopic(id, data.name, data.icon);
      // The answer must be for the id the name was sealed to: another topic's id
      // here would put the new name on that topic in this session
      return sameTopic(await request<TopicWire>('/topics', { method: 'POST', body: { id, ...sealed, ...(data.color ? { color: data.color } : {}) } }), id);
    };
    let w: TopicWire;
    try {
      w = await attempt();
    } catch (err) {
      // 409: the server has no reservation for that id (its reservation
      // expired, or it was handed out before reservations were recorded) —
      // reserve a fresh one and seal again, once
      if (!(err instanceof ApiError && err.status === 409 && !isOutdatedTopicAnswer(err))) throw err;
      w = await attempt();
    }
    return { id: w.id, name: data.name, icon: data.icon ?? null, color: w.color, sort_order: w.sort_order };
  },

  update: async (id: number, data: { name?: string; icon?: string | null; color?: string }): Promise<TopicRecord> => {
    let body: Record<string, unknown> = data.color !== undefined ? { color: data.color } : {};
    let name = data.name;
    let icon = data.icon;
    if (name !== undefined || icon !== undefined) {
      // The payload holds both, so fill in whichever wasn't given
      if (name === undefined || icon === undefined) {
        const migrated = await sealMarkerPresent(TOPICS_SEAL_MARKER);
        const current = (await openTopic(sameTopic(await request<TopicWire>(`/topics/${id}`), id), !migrated)).topic;
        name ??= current.name;
        if (icon === undefined) icon = current.icon;
      }
      body = { ...body, ...(await sealTopic(id, name, icon)) };
    }
    const w = await request<TopicWire>(`/topics/${id}`, { method: 'PUT', body });
    return (await openTopic(sameTopic(w, id), !(await sealMarkerPresent(TOPICS_SEAL_MARKER)))).topic;
  },

  delete: (id: number) =>
    request<{ success: boolean }>(`/topics/${id}`, { method: 'DELETE' }),

  reorder: (topicIds: number[]) =>
    request<{ success: boolean }>('/topics/reorder', { method: 'POST', body: { topicIds } }),
};

// =============================================================================
// Settings
// =============================================================================

export const settings = {
  getAll: () => request<{ key: string; value: unknown; updatedAt: string }[]>('/settings'),

  /** Just these settings, read again (an older server sends them all: the caller picks its own out). */
  getSome: (keys: string[]) =>
    request<{ key: string; value: unknown; updatedAt: string }[]>('/settings', { params: { keys: keys.join(',') } }),

  upsert: (key: string, value: unknown) =>
    request<{ key: string; value: unknown; updatedAt: string }>('/settings', { method: 'PUT', body: { key, value } }),

  /**
   * Save a setting only if the account doesn't have it yet (a value made once: the AI data key). `created` false: one
   * was already stored (another device made it first), and `setting` is that one, to use instead.
   */
  createOnce: async (key: string, value: unknown): Promise<{ created: boolean; setting: { key: string; value: unknown; updatedAt: string } }> => {
    try {
      return { created: true, setting: await request<{ key: string; value: unknown; updatedAt: string }>('/settings', { method: 'PUT', body: { key, value, onlyIfAbsent: true } }) };
    } catch (err) {
      const stored = err instanceof ApiError && err.status === 409 && err.body.error === SETTING_EXISTS ? err.body.setting : null;
      if (stored && typeof stored === 'object' && (stored as { key?: unknown }).key === key) {
        return { created: false, setting: stored as { key: string; value: unknown; updatedAt: string } };
      }
      throw err;
    }
  },

  /** Forget a setting for good (sealed settings can't be saved as null). */
  remove: (key: string) =>
    request<{ success: boolean }>(`/settings/${encodeURIComponent(key)}`, { method: 'DELETE' }),
};

// =============================================================================
// AI chat consent + app analytics (the analytics rows carry no account)
// =============================================================================

export type { AiChatStatus };

export const aiChat = {
  status: () => request<AiChatStatus>('/ai-chat'),
  consent: (version: number) =>
    request<AiChatStatus>('/ai-chat/consent', { method: 'POST', body: { version, ageConfirmed: true } }),
  withdraw: () => request<AiChatStatus>('/ai-chat/consent', { method: 'DELETE' }),
  /** One request the AI declined (no content): counted toward the pause and block */
  refusal: () => request<AiChatStatus>('/ai-chat/refusal', { method: 'POST', body: { app: 'chronicles' } }),
};

/**
 * The assistant's AI store (Extended): whether the account has one (the server's GET /api/ai/enable), and switching it
 * on and off around a re-encryption's move to the AI data key. Sam itself uses these routes through its host.
 */
export const aiStore = {
  /** `enabled`: there and switched on. `exists`: there, on or off (kept while Extended is off), where the server says so. */
  status: () => request<{ enabled: boolean; exists?: boolean }>('/ai/enable'),
  enable: () => request<{ enabled: boolean }>('/ai/enable', { method: 'POST', body: {} }),
  /** Switched off, the data kept (keep: true), as Extended turned off with "Keep it for later". */
  switchOff: () => request<{ enabled: boolean }>('/ai/enable', { method: 'DELETE', body: { keep: true } }),
};

export interface ConsentRecord {
  agreedAt: string;
  ageConfirmed: boolean;
  termsVersion: string;
  healthVersion: string;
  healthConsentWithdrawnAt: string | null;
  breachNotice: 'email' | 'mail';
  postalAddress: string | null;
}
export interface ConsentStatus { consent: ConsentRecord | null; current: { terms: string; health: string } }
export interface ConsentInput {
  termsVersion: string;
  healthVersion: string;
  breachNotice: 'email' | 'mail';
  postalAddress?: string;
}

export const consent = {
  status: () => request<ConsentStatus>('/consent'),
  agree: (c: ConsentInput) =>
    request<ConsentStatus>('/consent', { method: 'POST', body: { ageConfirmed: true, termsAccepted: true, healthConsent: true, ...c } }),
  setBreachNotice: (breachNotice: 'email' | 'mail', postalAddress?: string) =>
    request<ConsentStatus>('/consent/breach-notice', { method: 'PUT', body: { breachNotice, ...(postalAddress ? { postalAddress } : {}) } }),
};

export interface AppNotice { message: string; linkUrl: string | null; updatedAt: string }
export const notice = {
  get: () => request<{ notice: AppNotice | null }>('/notice'),
};

// Public landing page — no account needed
export interface BetaApplication {
  name: string; email: string; website?: string;
}
export const beta = {
  apply: (a: BetaApplication) =>
    request<{ ok: true }>('/beta/apply', { method: 'POST', body: { ...a, ageConfirmed: true, riskAccepted: true } }),
};

// Public bug form: sent on to support by email (Resend), never stored
export interface BugReportBody {
  kind: 'feedback' | 'bug';
  area: string; happened: string; steps: string; device: string; replyTo: string; website?: string;
}
export const bugReports = {
  send: (r: BugReportBody) => request<{ ok: true }>('/bug-report', { method: 'POST', body: r }),
};

/** One address for every analytics event — the event is in the body, never
    the URL. Send through services/analyticsQueue.ts, which holds each one back
    a random while, never straight from the moment it happened. */
export const analytics = {
  send: (event: AnalyticsEvent) =>
    request<{ ok: true }>('/analytics/event', { method: 'POST', body: event }),
};

// =============================================================================
// Sessions
// =============================================================================

export const sessions = {
  getAll: () => request<{
    id: number;
    deviceInfo: string | null;
    ipAddress: string | null;
    userAgent: string | null;
    lastActiveAt: string;
    createdAt: string;
    isCurrent: boolean;
  }[]>('/sessions'),

  revoke: (id: number) =>
    request<{ success: boolean }>(`/sessions/${id}/revoke`, { method: 'POST' }),

  revokeAll: () =>
    request<{ success: boolean }>('/sessions/revoke-all', { method: 'POST' }),
};

// =============================================================================
// Doses
// =============================================================================

// Medication dose records are encrypted here (kind 'dose', AAD bound to the
// record's UUID and its day, so the server can't move a dose to another day);
// only the day is readable on the server. Records sealed before the day was
// bound (AAD = the UUID alone) open once and are re-saved (doses.resealOlder);
// then the marker DOSES_SEAL_MARKER is written and that form is refused.

export interface DoseLogRecord {
  id: string;
  medicationPostId: number;
  scheduledTime: string;
  takenAt: string | null;
  date: string;
  status: string;
  createdAt: string;
  /** Taken as needed (its own record, at the time taken) — never one of the scheduled doses */
  asNeeded?: boolean;
}
interface DoseWire { id: string; date: string; payload: string; iv: string; createdAt: string; updatedAt: string }
interface DosePayload { medicationPostId: number; scheduledTime: string; status: string; takenAt: string | null; asNeeded?: boolean }

const DOSE_KIND = 'dose';
const DOSES_SEAL_MARKER = 'dosesSealV2';
const doseAadId = (id: string, date: string) => `${id}|${date}`;

/** Open one record: bound to its day, or (before the marker) the older UUID-only form. */
// The id and day come from the server and go into the AAD: anything but a
// UUID and a YYYY-MM-DD day is refused, so `<id>|<date>` can't be forged by
// putting a '|' in the id
const DOSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOSE_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function openDose(w: DoseWire, allowOlder: boolean): Promise<{ payload: DosePayload; older: boolean } | null> {
  if (!DOSE_ID.test(w.id) || !DOSE_DATE.test(w.date)) return null;
  try {
    return { payload: await recordCipher().decrypt<DosePayload>(DOSE_KIND, doseAadId(w.id, w.date), w.payload, w.iv), older: false };
  } catch {
    if (!allowOlder) return null;
    try { return { payload: await recordCipher().decrypt<DosePayload>(DOSE_KIND, w.id, w.payload, w.iv), older: true }; }
    catch { return null; }
  }
}

async function openDoses(wire: DoseWire[]): Promise<DoseLogRecord[]> {
  const allowOlder = !(await sealMarkerPresent(DOSES_SEAL_MARKER));
  const opened = await Promise.all(wire.map(async w => {
    const o = await openDose(w, allowOlder);
    return o ? { log: { id: w.id, date: w.date, createdAt: w.createdAt, ...o.payload }, updatedAt: w.updatedAt } : null;
  }));
  // Two devices can each save the same dose: keep the newest per medication + time + day
  const newest = new Map<string, { log: DoseLogRecord; updatedAt: string }>();
  for (const o of opened) {
    if (!o) continue;
    const k = `${o.log.medicationPostId}|${o.log.scheduledTime}|${o.log.date}`;
    const prev = newest.get(k);
    if (!prev || o.updatedAt > prev.updatedAt) newest.set(k, o);
  }
  return [...newest.values()].map(o => o.log).sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));
}

/** "1:35 PM" — how a taken time has always been shown. */
function nowTakenAt(): string {
  return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

async function sealDose(id: string, date: string, p: DosePayload) {
  return recordCipher().encrypt(DOSE_KIND, doseAadId(id, date), p);
}

async function putDose(id: string, date: string, p: DosePayload) {
  return request<{ record: DoseWire }>(`/doses/${id}`, { method: 'PUT', body: { format: 2, date, ...(await sealDose(id, date, p)) } });
}

let resealingDoses: Promise<number> | null = null;

/* Every dose record, kept in memory once opened (Med history, Reports) so a
   revisit is instant. Dropped on any dose write here, on lock and after
   DOSES_CACHE_MS, so doses ticked on another device show up soon after. */
const DOSES_CACHE_MS = 2 * 60_000;
let allDoses: { at: number; logs: Promise<DoseLogRecord[]> } | null = null;
const forgetAllDoses = () => { allDoses = null; };

export const doses = {
  getByDate: async (date: string) =>
    ({ logs: await openDoses((await request<{ records: DoseWire[] }>('/doses', { params: { date } })).records) }),

  /** Every dose record (Med history, Reports). `fresh` skips the in-memory copy (Export All). */
  getAll: async ({ fresh = false }: { fresh?: boolean } = {}) => {
    if (fresh || !allDoses || Date.now() - allDoses.at > DOSES_CACHE_MS) {
      const logs = request<{ records: DoseWire[] }>('/doses/all').then(r => openDoses(r.records));
      const entry = { at: Date.now(), logs };
      allDoses = entry;
      logs.catch(() => { if (allDoses === entry) allDoses = null; });
    }
    // Copies, so no caller can change another's records
    return { logs: (await allDoses.logs).map(l => ({ ...l })) };
  },

  log: async (data: {
    medicationPostId: number;
    scheduledTime: string;
    date: string;
    status: 'taken' | 'skipped' | 'pending';
    takenAt?: string | null;
  }) => {
    const { logs } = await doses.getByDate(data.date);
    const existing = logs.find(l => l.medicationPostId === data.medicationPostId && l.scheduledTime === data.scheduledTime);
    const id = existing?.id ?? crypto.randomUUID();
    const payload: DosePayload = {
      medicationPostId: data.medicationPostId,
      scheduledTime: data.scheduledTime,
      status: data.status,
      takenAt: data.status === 'taken' ? (data.takenAt || nowTakenAt()) : null,
    };
    forgetAllDoses();
    const { record } = await putDose(id, data.date, payload);
    return { log: { id, date: data.date, createdAt: record.createdAt, ...payload } as DoseLogRecord };
  },

  /**
   * Log one as-needed dose, taken now (or at `time`, HH:MM). Every take is its
   * own record — four aspirin in a day are four records — timed to the second
   * so two taken in the same minute stay two.
   */
  logAsNeeded: async (data: { medicationPostId: number; date: string; time?: string }) => {
    const now = new Date();
    const secs = String(now.getSeconds()).padStart(2, '0');
    const hhmm = data.time || `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const id = crypto.randomUUID();
    const payload: DosePayload = {
      medicationPostId: data.medicationPostId,
      scheduledTime: `${hhmm}:${secs}`,
      status: 'taken',
      takenAt: data.time
        ? new Date(`2000-01-01T${hhmm}:00`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
        : nowTakenAt(),
      asNeeded: true,
    };
    forgetAllDoses();
    const { record } = await putDose(id, data.date, payload);
    return { log: { id, date: data.date, createdAt: record.createdAt, ...payload } as DoseLogRecord };
  },

  /** Delete one dose record (e.g. an as-needed dose logged by mistake) */
  remove: (id: string) => {
    forgetAllDoses();
    return request<{ deleted: boolean }>(`/doses/${id}`, { method: 'DELETE' });
  },

  /**
   * Once per account: re-save records sealed before the day was bound (200 at
   * a time), then write the marker. Any failure leaves the marker unwritten,
   * so the next session tries again. Returns how many moved.
   */
  resealOlder: (): Promise<number> => {
    resealingDoses ??= (async () => {
      if (await sealMarkerPresent(DOSES_SEAL_MARKER)) return 0;
      const { records } = await request<{ records: DoseWire[] }>('/doses/all');
      const older: { id: string; date: string; payload: string; iv: string }[] = [];
      for (const w of records) {
        const o = await openDose(w, true);
        if (o?.older) older.push({ id: w.id, date: w.date, ...(await sealDose(w.id, w.date, o.payload)) });
      }
      // Only a browser that knew the account before this sign-in re-seals
      // older records (sealedFormats.ts); with none, the marker launders nothing
      if (older.length && !legacyMigrationAllowed()) return 0;
      let moved = 0;
      if (older.length) forgetAllDoses();
      for (let i = 0; i < older.length; i += 200) {
        moved += (await request<{ resealed: number }>('/doses/reseal', { method: 'PUT', body: { records: older.slice(i, i + 200) } })).resealed;
      }
      if (moved === older.length) await writeSealMarker(DOSES_SEAL_MARKER);
      return moved;
    })().finally(() => { resealingDoses = null; });
    return resealingDoses;
  },
};

// =============================================================================
// Finance (opaque encrypted records — see stores/financeStore.ts)
// =============================================================================

export type FinanceKind = 'bills' | 'budget' | 'expenses' | 'goals' | 'savings';

export interface FinanceRecordWire {
  id: string;
  payload: string;
  iv: string;
  createdAt: string;
  updatedAt: string;
}

export interface RekeyCommit {
  rekeyId: string;
  oldKey: string;
  oldKeyIv: string;
  recoveryWrappedMK: string;
  recoveryWrapIv: string;
  recoveryKeyHash: string;
  recoveryKeySalt: string;
}

/**
 * The records as stored, for re-encrypting them under a new master key
 * (services/rekey.ts): nothing here opens or seals anything itself.
 */
export const rekeyRecords = {
  topics: () => request<{ id: number; color: string | null; payload: string | null; iv: string | null }[]>('/topics'),
  putTopic: (id: number, sealed: { payload: string; iv: string }) =>
    request(`/topics/${id}`, { method: 'PUT', body: { ...sealed, format: 2 } }),
  doses: () => request<{ records: { id: string; date: string; payload: string; iv: string }[] }>('/doses/all'),
  resealDoses: (records: { id: string; date: string; payload: string; iv: string }[]) =>
    request<{ resealed: number }>('/doses/reseal', { method: 'PUT', body: { records } }),
  resealFinance: (kind: FinanceKind, records: { id: string; payload: string; iv: string }[]) =>
    request<{ resealed: number }>(`/finance/${kind}`, { method: 'PUT', body: { records } }),
};

export const finance = {
  /** Every record of a kind. The server answers a page at a time (capped by size), so this pages while there's more. */
  list: async (kind: FinanceKind): Promise<{ records: FinanceRecordWire[] }> => {
    const records: FinanceRecordWire[] = [];
    const seen = new Set<string>();
    for (let offset = 0; ; ) {
      const page = await request<{ records: FinanceRecordWire[]; more?: boolean }>(`/finance/${kind}`, { params: { v: '2', offset: String(offset) } });
      for (const r of page.records) if (!seen.has(r.id)) { seen.add(r.id); records.push(r); }
      if (!page.more || page.records.length === 0) return { records };
      offset += page.records.length;
    }
  },

  put: (kind: FinanceKind, id: string, payload: string, iv: string) =>
    request<{ record: FinanceRecordWire }>(`/finance/${kind}/${id}`, { method: 'PUT', body: { payload, iv } }),

  remove: (kind: FinanceKind, id: string) =>
    request<{ success: boolean }>(`/finance/${kind}/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Shares
// =============================================================================

export interface ShareRecord {
  token: string;
  /** Entry the share was created from — present on owner list/create responses */
  entryId?: number | null;
  /** Plaintext shared content — present on public GET-by-token responses */
  content?: string | null;
  createdAt: string;
  expiresAt: string | null;
}

/** Share tokens are base64url (24 random bytes today). */
/** The shape of a share or public-shelf token (base64url), checked before it goes into a path */
const SHARE_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

export const shares = {
  /** Create a share (protected) — content is stored as plaintext by design */
  create: (data: { content: string; entryId: number; expiresAt?: string | null }) =>
    request<ShareRecord>('/shares', { method: 'POST', body: data }),

  /** Fetch a share by token — public, no auth. The token comes from the
   *  address bar, so it must look like one: "..%2Fentries" would otherwise
   *  send a signed-in visitor's browser to another API path */
  get: (token: string) => SHARE_TOKEN.test(token)
    ? request<ShareRecord>(`/shares/${encodeURIComponent(token)}`)
    : Promise.reject(new Error('Invalid share link')),

  /** List all my shares (protected) */
  list: () =>
    request<ShareRecord[]>('/shares'),

  /** Revoke a share (protected) */
  revoke: (token: string) =>
    request<{ success: boolean }>(`/shares/${token}`, { method: 'DELETE' }),
};

/* ── Public shelf: the media items bookmarked for one public page (plaintext by the user's choice) ── */

export interface OwnedPublicShelf {
  token: string;
  title: string;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicShelfPage {
  title: string;
  items: PublicShelfItem[];
  page: number;
  pages: number;
  total: number;
  updatedAt: string;
}

export interface PublicShelfQuery {
  type?: string;
  shelf?: string;
  /** At least this many stars */
  rating?: number;
  q?: string;
  sort?: string;
}

export const publicShelf = {
  /**
   * One page of a public shelf, narrowed and ordered on the server. Always sent
   * WITHOUT cookies, signed in or not: a public shelf's token must never travel
   * beside a session, or the server could tie an account to the shelves it
   * looks at (the follow list itself is sealed in a setting).
   */
  getPage: (token: string, page = 1, query: PublicShelfQuery = {}) => {
    if (!SHARE_TOKEN.test(token)) return Promise.reject(new Error('Invalid public shelf link'));
    const p = new URLSearchParams({ page: String(Math.max(1, Math.floor(page) || 1)) });
    if (query.type) p.set('type', query.type);
    if (query.shelf) p.set('shelf', query.shelf);
    if (query.rating) p.set('rating', String(query.rating));
    if (query.q?.trim()) p.set('q', query.q.trim().slice(0, 100));
    if (query.sort && query.sort !== 'newest') p.set('sort', query.sort);
    return request<PublicShelfPage>(`/public-shelf/${encodeURIComponent(token)}?${p.toString()}`, { credentials: 'omit' });
  },
  /** The first few items of a shelf someone follows (its title, count and `limit` covers), also without cookies */
  peek: (token: string, limit: number): Promise<PublicShelfPage> => {
    if (!SHARE_TOKEN.test(token)) return Promise.reject(new Error('Invalid public shelf link'));
    return request<PublicShelfPage>(`/public-shelf/${encodeURIComponent(token)}?page=1&limit=${Math.max(1, Math.floor(limit))}`, { credentials: 'omit' });
  },
  mine: () => request<{ publicShelf: OwnedPublicShelf | null }>('/public-shelf'),
  put: (data: PutPublicShelf) => request<OwnedPublicShelf>('/public-shelf', { method: 'PUT', body: data }),
  reset: () => request<OwnedPublicShelf>('/public-shelf/reset', { method: 'POST' }),
  remove: () => request<{ success: boolean }>('/public-shelf', { method: 'DELETE' }),
};

// =============================================================================
// Calendar sync
// =============================================================================

export interface CalendarStatus {
  googleConnected: boolean;
  googleEmail: string | null;
  icsEnabled: boolean;
  icsToken: string | null;
}

export const calendar = {
  getAuthUrl: () => request<{ url: string }>('/calendar/google/auth-url'),

  getStatus: () => request<CalendarStatus>('/calendar/status'),

  getAccessToken: () =>
    request<{ accessToken: string; expiresInSeconds: number }>('/calendar/google/token', { method: 'POST' }),

  disconnectGoogle: () =>
    request<{ success: boolean }>('/calendar/google', { method: 'DELETE' }),

  enableIcs: () => request<{ icsToken: string }>('/calendar/ics/enable', { method: 'POST' }),

  regenerateIcs: () => request<{ icsToken: string }>('/calendar/ics/regenerate', { method: 'POST' }),

  disableIcs: () => request<{ success: boolean }>('/calendar/ics', { method: 'DELETE' }),

  uploadIcs: (ics: string) => request<{ success: boolean }>('/calendar/ics', { method: 'PUT', body: { ics } }),
};

export { ApiError };
export default { auth, entries, topics, settings, sessions, doses, finance, shares, publicShelf, calendar, aiChat, analytics };

/**
 * How long to wait before retrying a failed initial load: the server's
 * Retry-After on a 429 (capped at 15 min), otherwise exponential backoff
 * from 10s up to a minute.
 */
export function retryDelayMs(err: unknown, attempt: number): number {
  if (err instanceof ApiError && err.status === 429) {
    const secs = err.retryAfterSec ?? 60;
    return Math.min(Math.max(secs, 5), 15 * 60) * 1000;
  }
  return Math.min(10_000 * 2 ** attempt, 60_000);
}

// =============================================================================
// Hidden from AI (Settings → In-App AI; see services/aiPrivacy.ts)
// =============================================================================

export const aiHidden = {
  /** When each of these entries was last saved (up to 100), without downloading them. */
  updatedAt: (ids: number[]) =>
    request<{ entries: { id: number; updatedAt: string }[] }>('/entries/updated-at', { params: { ids: ids.join(',') } }),
  /** The entries hidden from AI, as the server enforces them for the Chronicles AI app. */
  list: () => request<{ ids: number[] }>('/entries/ai-hidden'),
  /** Hide entries from AI, or share them again. */
  set: (ids: number[], hidden: boolean) =>
    request<{ success: boolean }>('/entries/ai-hidden', { method: 'PUT', body: { ids, hidden } }),
};

// =============================================================================
// What the Chronicles AI app changed (the earlier versions, kept for the owner)
// =============================================================================

export type AssistantChangeKind = 'entry' | 'dose' | 'bill' | 'expense' | 'budget' | 'goal' | 'savings' | 'setting';

/** The version of something as it was before the AI app overwrote it, still encrypted. */
export interface AssistantChangeWire {
  id: number;
  kind: AssistantChangeKind;
  /** The entry id, the dose record's or bill's uuid, or the setting's key */
  ref: string;
  savedAt: string;
  body: string | null;
  bodyIv: string | null;
  meta: string | null;
  metaIv: string | null;
  extra: Record<string, unknown> | null;
}

export const assistantChanges = {
  /** Newest first, a page at a time (`before`: the last id of the page before). */
  list: (before?: number) =>
    request<{ changes: AssistantChangeWire[]; more: boolean }>('/assistant-changes', before ? { params: { before: String(before) } } : {}),
  /** Put that version back. What is there now takes its place in the list. */
  restore: async (id: number) => {
    const { restored } = await request<{ restored: AssistantChangeWire }>(`/assistant-changes/${id}/restore`, { method: 'POST' });
    if (restored.kind === 'dose') forgetAllDoses();
    return restored;
  },
  remove: (id: number) => request<{ success: boolean }>(`/assistant-changes/${id}`, { method: 'DELETE' }),
  clear: () => request<{ success: boolean }>('/assistant-changes', { method: 'DELETE' }),
};
