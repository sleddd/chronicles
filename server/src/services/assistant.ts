/**
 * The Chronicles AI app (Smith): a Mac and iPad assistant that signs in with
 * the account's own password and runs as an **assistant session** — the
 * session row's deviceInfo is 'assistant'. Such a session is held to a short
 * allowlist here, enforced by authMiddleware on every request:
 *
 * - API only, nothing else: no account, security, session, passkey, sharing,
 *   calendar or analytics route. Of the AI-chat routes only the account's
 *   status (consent, pause, block, anonymous AI user id), giving consent and
 *   reporting a declined request as 'smith' (checked in the route).
 * - Add, tick and delete, always with a way back: it can create entries,
 *   record doses, check off habits, record bill payments and change a task's
 *   status. It may delete two kinds of entry outright: one it created itself,
 *   within ASSISTANT_UNDO_MS, and its own data — entries it created with
 *   `assistantOwned` (assistant_owned), at any age — both only while the
 *   version there is the one it last wrote. An entry the owner has edited is
 *   the owner's (assistantMayDelete).
 *   It may also delete any other entry it can see (not hidden from AI), but
 *   only with a copy kept first in the list of changes, until the owner puts
 *   it back under the same id or removes it (it never expires)
 *   (assistantDeletePost, db/assistantHistory.ts). There is no daily limit,
 *   but none while that list is full. The server can't tell a task from a
 *   journal entry, so keeping these deletes to tasks is the app's own rule.
 *   It may undo such a delete itself, within ASSISTANT_UNDO_MS, and only one
 *   its own session made (checked in the route); everything else in the list
 *   of changes is the owner's.
 *   It may create a few topics for its data (ASSISTANT_TOPICS_PER_DAY), never
 *   rename, reorder or delete one.
 * - Limited reading: entries hidden from AI are left out (routes/entries.ts),
 *   topics on the "Don't share with AI" list are left out (routes/topics.ts),
 *   settings come back filtered (assistantMayReadSetting), and the account's
 *   "Don't share with AI" features are refused outright.
 * - Finance (Smith's own Finance screen, through this session): every kind of
 *   record, read, changed and deleted, and the balance and income settings —
 *   whether or not Budget & bills is shared with AI (the owner's call: the app's
 *   own screen shows their finances either way). Keeping Budget & bills from AI
 *   keeps it from the model, which is the app's own rule: Smith's sync leaves
 *   bills out of what its companion reads while it's kept. A change keeps the
 *   version it replaces and a delete the whole record (assistantDeleteFinance),
 *   for the owner to put back; new records have their day's budget (deletes have none).
 * - The assistant's AI store (Extended only, routes/ai.ts): its own sealed
 *   memories, letters, conversations, turns and user summary. It may ask
 *   whether the store is on, read and write it and tombstone a memory or
 *   letter; never turn it on or off nor delete a conversation (the person's
 *   choices, made in Chronicles: turning it on follows the consent dialog there),
 *   nor seal a turn again (PUT …/turns/:turnId, the move to the AI data key:
 *   only the person's own session rewrites a turn, and only its sealed value).
 *   It may read the sealed `aiStoreKey` setting (the AI data key, sealed with
 *   the master key the app already holds) to open what the store holds.
 *   These are the assistant's own records, not the journal's: the version rule
 *   on each write (routes/ai.ts) is what keeps a stale write out, and nothing
 *   is kept for the owner to put back.
 * - What it may write it may overwrite: the server can't see inside an
 *   encrypted save, so "add and tick" is the app's own rule for entries, dose
 *   records, bills and the habit log. So the version it replaces is kept first,
 *   for the owner to put back (db/assistantHistory.ts). A new write path for
 *   the AI app must make its write through assistantWrite. Anything a rule
 *   below leaves to its route ("checked in the route") is looked up inside
 *   that write, under the account's lock.
 *
 * Only while the account's "Chronicles AI app" switch is on (the readable
 * `aiPrivacy` setting) and, for now, only for emails in ASSISTANT_CLIENT_EMAILS
 * — both checked on every request. Switching it off also ends its sessions.
 */
import { AI_PRIVACY_KEY, AI_PRIVACY_SEALED_KEY, AI_STORE_KEY_SETTING, parseAiPrivacy, type AiPrivacy, type AiFeatureKey } from '@chronicles/shared';
import { getSetting } from '../db/tenantQueries.js';

export { AI_PRIVACY_KEY, parseAiPrivacy, type AiPrivacy, type AiFeatureKey };

export const ASSISTANT_DEVICE = 'assistant';

/**
 * The account's choices, read fresh for every AI-app request (one indexed
 * row). Never cached: a cache is per server instance, so a switch turned off
 * would stay on elsewhere until it ran out.
 */
export async function loadAiPrivacy(schemaName: string): Promise<AiPrivacy> {
  const row = await getSetting(schemaName, AI_PRIVACY_KEY);
  return parseAiPrivacy(row?.value);
}

/** Accounts that may use the AI app at all, while it's being tried (comma-separated emails). */
export function assistantAllowedForEmail(email: string, env = process.env.ASSISTANT_CLIENT_EMAILS): boolean {
  if (!env) return false;
  const wanted = email.trim().toLowerCase();
  return env.split(',').map(e => e.trim().toLowerCase()).filter(Boolean).includes(wanted);
}

/** The only settings an assistant session can read. `aiConfig` (sealed: only the
    account's key opens it) lets the app use the account's own AI provider key
    rather than holding one of its own. Both copies of the "Don't share with
    AI" choices: the app holds the key, so like a browser it believes the
    sealed one and lets the readable one only add to what is hidden — the
    server's own copy alone must never be able to share more with it.
    `wallpaper` (Settings → Theme → Background) lets the app show the same
    background on its home screen, and `wallpaperCopy` (a small sealed copy of
    their own background photo) lets it show that one without the storage keys;
    `accentColor` (Settings → Theme → Accent) lets it draw in the same accent.
    `topicCustomFields` (each topic's own fields, sealed as one setting) lets its
    quick entry ask for the same fields; read only. It is one sealed value, so the
    server can't leave out a hidden topic's fields: the app ignores those itself.
    `aiStoreKey` (the AI data key, sealed with the master key) lets it open and seal
    the AI store it already reads and writes; read only (it is made in Chronicles). */
export const ASSISTANT_SETTING_KEYS = new Set(['displayName', 'timezone', 'habitLog', 'goalCategories', 'financeBalance', 'financeIncome', 'taskTypes', 'aiConfig', 'dashboardConfig', 'wallpaper', 'wallpaperCopy', 'accentColor', 'topicCustomFields', AI_STORE_KEY_SETTING, AI_PRIVACY_KEY, AI_PRIVACY_SEALED_KEY]);
/** Settings that go with a feature the account can keep from AI: left out while it is.
    (`financeBalance` and `financeIncome`, the current balance and the income a month, are
    not: Smith's Finance screen shows them whether or not Budget & bills is shared with AI) */
const SETTING_FEATURE: Record<string, AiFeatureKey> = { habitLog: 'habits', goalCategories: 'vision' };

/** Whether an assistant session may read this setting, given the account's choices. */
export function assistantMayReadSetting(key: string, privacy: AiPrivacy): boolean {
  if (!ASSISTANT_SETTING_KEYS.has(key)) return false;
  const feature = SETTING_FEATURE[key];
  return !feature || !privacy.hiddenFeatures.includes(feature);
}
/** …and the only ones it can write: habit check-ins, the vision and areas (changed from its
    Planning page) and the balance and income (its Finance screen). The first two only while
    their feature is shared with AI. */
export const ASSISTANT_WRITABLE_SETTINGS = new Set(['habitLog', 'goalCategories', 'financeBalance', 'financeIncome']);

/** Whether an assistant session may write this setting, given the account's choices. */
export function assistantMayWriteSetting(key: string, privacy: AiPrivacy): boolean {
  return ASSISTANT_WRITABLE_SETTINGS.has(key) && assistantMayReadSetting(key, privacy);
}

type Rule = { method: string; path: RegExp; feature?: AiFeatureKey };

const ID = '[0-9]+';
const UUID = '[0-9a-fA-F-]{36}';

/** Everything an assistant session may call. Anything else is 403. */
export const ASSISTANT_RULES: Rule[] = [
  { method: 'GET', path: /^\/api\/auth\/me$/ },
  { method: 'POST', path: /^\/api\/auth\/logout$/ },

  { method: 'GET', path: /^\/api\/entries$/ },
  { method: 'GET', path: /^\/api\/entries\/(cursor|changes|visible-ids)$/ },
  { method: 'GET', path: new RegExp(`^/api/entries/${ID}$`) },
  { method: 'POST', path: /^\/api\/entries\/ids$/ },
  { method: 'POST', path: /^\/api\/entries$/ },
  { method: 'PUT', path: new RegExp(`^/api/entries/${ID}$`) },
  // Its own creation within the undo window, or its own data (assistantOwned)
  // at any age, deleted outright. Any other entry it can see only with a copy
  // kept first for the owner to put back (checked in the route; no daily limit)
  { method: 'DELETE', path: new RegExp(`^/api/entries/${ID}$`) },
  // Its own undo: putting back an entry its own session deleted, within the
  // undo window (checked in the route). The rest of the list is the owner's
  { method: 'POST', path: new RegExp(`^/api/assistant-changes/${ID}/restore$`) },

  { method: 'GET', path: /^\/api\/topics$/ },
  // New topics for its own data, the sealed way (reserve an id, then create),
  // at most ASSISTANT_TOPICS_PER_DAY a day (checked in the route). Never
  // renaming, reordering or deleting one
  { method: 'POST', path: /^\/api\/topics\/ids$/ },
  { method: 'POST', path: /^\/api\/topics$/ },

  { method: 'GET', path: /^\/api\/settings$/ },
  // Only habitLog and goalCategories, each while its feature is shared (checked in the route)
  { method: 'PUT', path: /^\/api\/settings$/ },

  { method: 'GET', path: /^\/api\/doses(\/all)?$/, feature: 'doses' },
  { method: 'PUT', path: new RegExp(`^/api/doses/${UUID}$`), feature: 'doses' },

  // Finance (Smith's Finance screen): every kind, read, changed and deleted, whether or
  // not Budget & bills is shared with AI — the app's own screen shows it either way, and
  // the app keeps it from its model while it's kept (see the note at the top). A change
  // keeps the version it replaces, a delete the whole record, for the owner to put back
  // (routes/finance.ts)
  { method: 'GET', path: /^\/api\/finance\/(bills|budget|expenses|goals|savings)$/ },
  { method: 'PUT', path: new RegExp(`^/api/finance/(bills|budget|expenses|goals|savings)/${UUID}$`) },
  { method: 'DELETE', path: new RegExp(`^/api/finance/(bills|budget|expenses|goals|savings)/${UUID}$`) },

  // The assistant's AI store (Extended only; routes/ai.ts): its own memories,
  // letters, conversations, turns and user summary, all sealed on the device.
  // Asking whether the store is on, reading and writing it, tombstoning a
  // memory or letter. Never turning it on (POST /api/ai/enable: the person
  // does, after the consent dialog in Chronicles) or off (DELETE), nor deleting
  // a conversation and its turns: those are the person's choices, made in Chronicles.
  // And never sealing a turn again (PUT /api/ai/conversations/:id/turns/:turnId,
  // the move to the AI data key): deliberately left out, so it stays 403
  // (the route refuses an assistant session itself too)
  { method: 'GET', path: /^\/api\/ai\/enable$/ },
  { method: 'GET', path: /^\/api\/ai\/(memories|letters|conversations)$/ },
  { method: 'PUT', path: new RegExp(`^/api/ai/(memories|letters|conversations)/${UUID}$`) },
  { method: 'DELETE', path: new RegExp(`^/api/ai/(memories|letters)/${UUID}$`) },
  { method: 'GET', path: new RegExp(`^/api/ai/conversations/${UUID}/turns$`) },
  { method: 'POST', path: new RegExp(`^/api/ai/conversations/${UUID}/turns$`) },
  // A chat turn in one request: the same appends and conversation save as the two above
  { method: 'POST', path: new RegExp(`^/api/ai/conversations/${UUID}/exchange$`) },
  { method: 'GET', path: /^\/api\/ai\/user-summary$/ },
  { method: 'PUT', path: /^\/api\/ai\/user-summary$/ },

  // In-App AI's status, consent and declined requests, shared with the browser
  // (the pause and block count across both apps). Never withdrawing consent
  { method: 'GET', path: /^\/api\/ai-chat$/ },
  { method: 'POST', path: /^\/api\/ai-chat\/consent$/ },
  // Only as 'smith' (checked in the route)
  { method: 'POST', path: /^\/api\/ai-chat\/refusal$/ },
];

/** Signing out: allowed even while the journal is moving to a new key. */
export function isAssistantSignOut(method: string, path: string): boolean {
  return method.toUpperCase() === 'POST' && /^\/api\/auth\/logout\/*$/.test(path);
}

export type AssistantVerdict = { ok: true } | { ok: false; status: 403; error: string };

/** Whether an assistant session may make this request. `path` is the URL path without the query. */
export function assistantMay(method: string, path: string, privacy: AiPrivacy): AssistantVerdict {
  if (!privacy.appEnabled) return { ok: false, status: 403, error: 'The Chronicles AI app is turned off in Settings → In-App AI' };
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const rule = ASSISTANT_RULES.find(r => r.method === method.toUpperCase() && r.path.test(clean));
  if (!rule) return { ok: false, status: 403, error: 'Not available to the Chronicles AI app' };
  if (rule.feature && privacy.hiddenFeatures.includes(rule.feature)) {
    return { ok: false, status: 403, error: 'You chose not to share this with AI' };
  }
  return { ok: true };
}
