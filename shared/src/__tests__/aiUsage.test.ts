import { describe, expect, it } from 'vitest';
import { addUsage, EMPTY_USAGE, estimateCostUsd, parseUsageSetting, type ModelCallUsage } from '../ai/usage.js';

const call = (over: Partial<ModelCallUsage> = {}): ModelCallUsage => ({
  provider: 'anthropic', model: 'm1', purpose: 'chat', turnId: 't1',
  tokens: { input: 1000, output: 500, cacheWrite: 0, cacheRead: 2000 }, costUsd: 0.01, at: '2026-12-19T10:00:00Z', ...over,
});

describe('assistant usage', () => {
  it('estimates cost per million tokens, cache reads at their own price', () => {
    expect(estimateCostUsd({ input: 1_000_000, output: 1_000_000, cacheWrite: 0, cacheRead: 1_000_000 }, { input: 3, output: 15, cacheRead: 0.3 }))
      .toBeCloseTo(18.3);
    expect(estimateCostUsd({ input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, undefined)).toBeNull();
  });

  it('totals by month, provider, model and purpose, and keeps a recent-calls log', () => {
    let usage = addUsage(EMPTY_USAGE, call(), '2026-12');
    usage = addUsage(usage, call({ provider: 'openai', model: 'luna', costUsd: null }), '2026-12');
    usage = addUsage(usage, call({ purpose: 'dailySummary', turnId: undefined }), '2026-12');
    usage = addUsage(usage, call(), '2026-11');
    expect(usage.months.map(m => m.month)).toEqual(['2026-12', '2026-11']);
    const december = usage.months[0];
    expect(december.providers.anthropic?.totals.calls).toBe(2);
    expect(december.providers.anthropic?.totals.costUsd).toBeCloseTo(0.02);
    expect(december.providers.anthropic?.models.m1.purposes.dailySummary?.calls).toBe(1);
    expect(december.providers.openai?.totals.unpricedCalls).toBe(1);
    expect(usage.recentCalls).toHaveLength(4);
    expect(EMPTY_USAGE.months).toHaveLength(0);
  });

  it('reads anything unreadable as empty', () => {
    expect(parseUsageSetting('nonsense')).toEqual({ months: [], recentCalls: [], priceOverrides: {} });
  });
});
