/**
 * The assistant's usage, kept in the sealed setting `aiUsage` (shared/src/ai/usage.ts): every model
 * call Sam makes — chat, recaps, the daily summary, tidying, letters, in Standard and Extended alike
 * — counted into its month (local yyyy-MM) by provider, model and purpose, with a short log of
 * recent calls for cost per turn. Never any text. Shown on the assistant's page (its settings)
 * only, never in the chat.
 *
 * Calls are gathered and written together a moment after the last one (one read and one write per
 * turn, not per call), one write at a time (hooks/useEncryptedSetting.ts `updateSealedSetting`, which
 * reads the stored value afresh first, so a call counted on another device isn't written over).
 * Recording never holds up or breaks the chat: a failed write is retried with the next one.
 */
import {
  USAGE_SETTING_KEY, addUsage, parseUsageSetting, type ModelCallUsage, type ModelPrice, type UsageSetting,
} from '@chronicles/shared';
import { readSealedSetting, updateSealedSetting } from '../hooks/useEncryptedSetting.js';
import { pricesWith } from './samPrices.js';

type Cipher = Parameters<typeof updateSealedSetting>[2];

/** The local month of a moment, yyyy-MM */
export function localMonth(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * How long gathered calls wait before they are written: at most one write every five minutes while
 * chatting (each write is a read and a save of the setting, database operations against the plan's
 * quota). Written at once when the page is hidden or closed, and before a sign-out (flushUsage).
 */
export const USAGE_FLUSH_MS = 5 * 60_000;

let pending: ModelCallUsage[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let cipher: Cipher | null = null;
let flushing: Promise<void> = Promise.resolve();
/** Moves on with every session ended (clearUsageQueue): a write begun under one session never puts its calls back under the next. */
let usageSession = 0;

let watchingPage = false;

/** The page hidden or closing: what is gathered is written now, not lost with the page. */
function watchPage(): void {
  if (watchingPage || typeof document === 'undefined') return;
  watchingPage = true;
  const now = () => { if (pending.length) void flushUsage(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });
  window.addEventListener('pagehide', now);
}

/** Count one call. Returns at once; the write follows within USAGE_FLUSH_MS (flushUsage), with the calls gathered meanwhile. */
export function recordUsage(call: ModelCallUsage, withCipher: Cipher): Promise<void> {
  pending.push(call);
  cipher = withCipher;
  watchPage();
  // The first call waiting starts the wait; later ones join it (never pushing it back, so a long chat still writes)
  if (!timer) timer = setTimeout(() => { timer = null; void flushUsage(); }, USAGE_FLUSH_MS);
  return Promise.resolve();
}

/** Write every gathered call now (one read, one write). Never throws: what didn't save waits for the next write. */
export function flushUsage(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  flushing = flushing.then(async () => {
    if (!pending.length || !cipher) return;
    const calls = pending;
    const sessionAtStart = usageSession;
    pending = [];
    try {
      await updateSealedSetting(USAGE_SETTING_KEY, current => {
        let setting: UsageSetting = parseUsageSetting(current);
        for (const call of calls) {
          const at = new Date(call.at);
          setting = addUsage(setting, call, localMonth(Number.isNaN(at.getTime()) ? new Date() : at));
        }
        return setting;
      }, cipher);
    } catch (err) {
      // Signed out (or locked) while it was being written: the calls were the last account's, and are dropped
      if (sessionAtStart !== usageSession) return;
      // Kept for the next write (oldest first), so a passing failure loses nothing
      pending = [...calls, ...pending];
      console.warn('Usage could not be saved yet:', err instanceof Error ? err.message : 'unknown error');
    }
  });
  return flushing;
}

/** Dropped with the session: nothing of the last account's is written under the next one */
export function clearUsageQueue(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  pending = [];
  cipher = null;
  usageSession++;
  pricesCache = null;
}

/** The stored usage (empty when there is none) */
export async function readUsage(decryptBytes: Cipher['decryptBytes']): Promise<UsageSetting> {
  return parseUsageSetting(await readSealedSetting(USAGE_SETTING_KEY, decryptBytes));
}

/* The prices, read once a session (every model call asks for them): read again after the person changes one */
let pricesCache: { decryptBytes: Cipher['decryptBytes']; prices: Promise<Record<string, ModelPrice>> } | null = null;

/** The prices Sam estimates with: the defaults with the person's own over them */
export function usagePrices(decryptBytes: Cipher['decryptBytes']): Promise<Record<string, ModelPrice>> {
  if (pricesCache && pricesCache.decryptBytes === decryptBytes) return pricesCache.prices;
  const entry = {
    decryptBytes,
    prices: readUsage(decryptBytes).then(usage => pricesWith(usage.priceOverrides), () => {
      // Not read this time: the defaults now, and asked again next time
      if (pricesCache === entry) pricesCache = null;
      return pricesWith({});
    }),
  };
  pricesCache = entry;
  return entry.prices;
}

/** The person's own price for a model (null: back to the default), saved with the usage */
export async function setPriceOverride(model: string, price: ModelPrice | null, withCipher: Cipher): Promise<UsageSetting> {
  pricesCache = null;
  try {
    return await updateSealedSetting(USAGE_SETTING_KEY, current => {
      const setting = parseUsageSetting(current);
      const priceOverrides = { ...setting.priceOverrides };
      if (price) priceOverrides[model] = price; else delete priceOverrides[model];
      return { ...setting, priceOverrides };
    }, withCipher);
  } finally {
    pricesCache = null;
  }
}

// The page being left or hidden: write what's gathered
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushUsage(); });
}
