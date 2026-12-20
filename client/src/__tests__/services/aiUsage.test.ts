import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ModelCallUsage } from '@chronicles/shared';

// The server's settings, in memory; sealing is a stand-in (the real cipher has its own tests)
const server = vi.hoisted(() => ({ value: undefined as unknown, failNext: false, puts: 0 }));
vi.mock('../../services/api.js', () => ({
  settings: {
    getAll: vi.fn(async () => (server.value === undefined ? [] : [{ key: 'aiUsage', value: server.value, updatedAt: '' }])),
    getSome: vi.fn(async () => {
      await new Promise(r => setTimeout(r, 5));
      return server.value === undefined ? [] : [{ key: 'aiUsage', value: server.value, updatedAt: '' }];
    }),
    upsert: vi.fn(async (_key: string, value: unknown) => {
      await new Promise(r => setTimeout(r, 5));
      if (server.failNext) { server.failNext = false; throw new Error('offline'); }
      server.puts++;
      server.value = value;
      return {};
    }),
  },
}));
vi.mock('../../services/privateSettings.js', () => ({
  isSealed: (v: unknown) => !!v && typeof v === 'object' && 'ciphertext' in (v as object),
  sealSetting: async (_key: string, value: unknown) => ({ ciphertext: JSON.stringify(value), iv: 'iv', v: 2 }),
  openSettingsMap: async (map: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(map)) if (v && typeof v === 'object' && 'ciphertext' in v) map[k] = JSON.parse((v as { ciphertext: string }).ciphertext);
    return { toReseal: [], migrated: true };
  },
}));

import { flushUsage, recordUsage, setPriceOverride, usagePrices, clearUsageQueue, USAGE_FLUSH_MS } from '../../services/aiUsage.js';
import { settings as settingsApi } from '../../services/api.js';
import { clearEncryptedSettings } from '../../hooks/useEncryptedSetting.js';
import { parseUsageSetting } from '@chronicles/shared';

const cipher = { encryptBytes: vi.fn(), decryptBytes: vi.fn() } as never;
const stored = () => parseUsageSetting(server.value ? JSON.parse((server.value as { ciphertext: string }).ciphertext) : null);
const call = (extra: Partial<ModelCallUsage> = {}): ModelCallUsage => ({
  turnId: 't1', provider: 'anthropic', model: 'claude-haiku-4-5', purpose: 'chat',
  tokens: { input: 1000, output: 200, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.002,
  at: new Date(2026, 11, 19, 10, 0).toISOString(), ...extra,
});

beforeEach(() => {
  server.value = undefined;
  server.failNext = false;
  server.puts = 0;
  clearUsageQueue();
  clearEncryptedSettings();
});

describe('recording usage', () => {
  it('adds a call to its month, provider, model and purpose', async () => {
    await recordUsage(call(), cipher);
    await flushUsage();
    const usage = stored();
    expect(usage.months.map(m => m.month)).toEqual(['2026-12']);
    const model = usage.months[0].providers.anthropic!.models['claude-haiku-4-5'];
    expect(model.totals.calls).toBe(1);
    expect(model.purposes.chat!.tokens.input).toBe(1000);
    expect(usage.recentCalls).toHaveLength(1);
  });

  it('the local month decides: a call late on the last day of November counts in November', async () => {
    await recordUsage(call({ at: new Date(2026, 10, 30, 23, 30).toISOString() }), cipher);
    await flushUsage();
    expect(stored().months.map(m => m.month)).toEqual(['2026-11']);
  });

  it('a chat’s calls wait up to five minutes and are written together, the wait never pushed back by more calls', async () => {
    vi.useFakeTimers();
    try {
      void recordUsage(call(), cipher);
      await vi.advanceTimersByTimeAsync(USAGE_FLUSH_MS - 60_000);
      void recordUsage(call(), cipher);
      expect(server.puts).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      // The write itself, to its end (it has waits of its own)
      await vi.runAllTimersAsync();
      await flushUsage();
      expect(server.puts).toBe(1);
      expect(stored().months[0].providers.anthropic!.totals.calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the page hidden: what is gathered is written at once', async () => {
    void recordUsage(call(), cipher);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockRestore();
    await vi.waitFor(() => expect(server.puts).toBe(1));
  });

  it('calls close together are written once, together', async () => {
    void recordUsage(call(), cipher);
    void recordUsage(call({ purpose: 'letter', turnId: undefined, model: 'gpt-5-mini', provider: 'openai', costUsd: null }), cipher);
    await flushUsage();
    expect(server.puts).toBe(1);
    const month = stored().months[0];
    expect(month.providers.anthropic!.totals.calls).toBe(1);
    expect(month.providers.openai!.models['gpt-5-mini'].purposes.letter!.calls).toBe(1);
    expect(month.providers.openai!.totals.unpricedCalls).toBe(1);
  });

  it('two writes at once never write over each other', async () => {
    void recordUsage(call(), cipher);
    const first = flushUsage();
    void recordUsage(call({ purpose: 'recap', turnId: undefined }), cipher);
    const second = flushUsage();
    await Promise.all([first, second]);
    const model = stored().months[0].providers.anthropic!.models['claude-haiku-4-5'];
    expect(model.totals.calls).toBe(2);
    expect(model.purposes.chat!.calls).toBe(1);
    expect(model.purposes.recap!.calls).toBe(1);
  });

  it('a failed write keeps the calls for the next one, and never throws', async () => {
    server.failNext = true;
    await recordUsage(call(), cipher);
    await expect(flushUsage()).resolves.toBeUndefined();
    expect(server.value).toBeUndefined();
    await recordUsage(call({ purpose: 'tidy', turnId: undefined }), cipher);
    await flushUsage();
    expect(stored().months[0].providers.anthropic!.totals.calls).toBe(2);
  });
});

describe('signing out during a write', () => {
  it('a write that fails after sign-out drops the last account’s calls instead of writing them under the next one', async () => {
    await recordUsage(call(), cipher);
    const writing = flushUsage();
    // Signed out while the write is on its way (it then fails: the session ended)
    await new Promise(resolve => setTimeout(resolve, 2));
    clearUsageQueue();
    clearEncryptedSettings();
    await writing;
    // The next account records one call: only that one is written
    const nextCipher = { encryptBytes: vi.fn(), decryptBytes: vi.fn() } as never;
    await recordUsage(call({ purpose: 'recap', turnId: undefined }), nextCipher);
    await flushUsage();
    const model = stored().months[0].providers.anthropic!.models['claude-haiku-4-5'];
    expect(model.totals.calls).toBe(1);
    expect(model.purposes.chat).toBeUndefined();
    expect(model.purposes.recap!.calls).toBe(1);
  });
});

describe('prices', () => {
  it('are read once a session, and again after the person changes one', async () => {
    const reads = () => (settingsApi.getSome as any).mock.calls.length + (settingsApi.getAll as any).mock.calls.length;
    await usagePrices(cipher as never);
    const afterFirst = reads();
    await usagePrices(cipher as never);
    await usagePrices(cipher as never);
    expect(reads()).toBe(afterFirst);
    await setPriceOverride('claude-haiku-4-5', { input: 3, output: 7 }, cipher);
    expect((await usagePrices(cipher as never))['claude-haiku-4-5']).toEqual({ input: 3, output: 7 });
    // A new session reads them afresh
    clearUsageQueue();
    clearEncryptedSettings();
    const beforeNewSession = reads();
    await usagePrices(cipher as never);
    expect(reads()).toBeGreaterThan(beforeNewSession);
  });

  it('the person’s own price wins over the default; a model with no price stays without one', async () => {
    expect((await usagePrices(cipher as never))['claude-haiku-4-5']).toMatchObject({ input: 1, output: 5 });
    await setPriceOverride('claude-haiku-4-5', { input: 2, output: 9 }, cipher);
    expect(stored().priceOverrides['claude-haiku-4-5']).toEqual({ input: 2, output: 9 });
    expect((await usagePrices(cipher as never))['claude-haiku-4-5']).toEqual({ input: 2, output: 9 });
    expect((await usagePrices(cipher as never))['claude-opus-5-5']).toBeUndefined();
  });
});
