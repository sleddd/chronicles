/**
 * The assistant's usage: tokens and estimated cost, in Standard and Extended alike. Kept in the
 * sealed setting `aiUsage` (not an AI table, so it exists in Standard too): monthly totals per
 * provider, model and purpose, and a log of recent calls. Never any conversation text. Shown in
 * settings only, never in the chat. Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';

/** The sealed setting key. */
export const USAGE_SETTING_KEY = 'aiUsage';

export const AI_PROVIDERS = ['anthropic', 'openai', 'bedrock'] as const;
export type AiProviderId = typeof AI_PROVIDERS[number];

/** What a model call was for. */
export const USAGE_PURPOSES = ['chat', 'recap', 'title', 'dailySummary', 'tidy', 'letter'] as const;
export type UsagePurpose = typeof USAGE_PURPOSES[number];

/** Tokens one model call used, as the provider reported them. */
export const tokenCountsSchema = z.object({
  input: z.number().int().min(0),
  output: z.number().int().min(0),
  /** Prompt-cache tokens written and read (Anthropic; 0 where a provider has none). */
  cacheWrite: z.number().int().min(0).default(0),
  cacheRead: z.number().int().min(0).default(0),
});
export type TokenCounts = z.infer<typeof tokenCountsSchema>;

/** One model call: what Sam reports to the host after every call. */
export interface ModelCallUsage {
  /** Groups the calls of one turn (the reply and its tool rounds); absent for summaries, tidying and letters. */
  turnId?: string;
  provider: AiProviderId;
  model: string;
  purpose: UsagePurpose;
  tokens: TokenCounts;
  /** Estimated cost in US dollars from the price table; null when the model has no price. */
  costUsd: number | null;
  at: string;
}

/** Price per million tokens, in US dollars. Estimates: providers report tokens, not prices. */
export const modelPriceSchema = z.object({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheWrite: z.number().min(0).optional(),
  cacheRead: z.number().min(0).optional(),
});
export type ModelPrice = z.infer<typeof modelPriceSchema>;

/** The estimated cost of one call, or null without a price. */
export function estimateCostUsd(tokens: TokenCounts, price: ModelPrice | undefined): number | null {
  if (!price) return null;
  const perToken = (perMillion: number | undefined, count: number) => ((perMillion ?? 0) * count) / 1_000_000;
  return perToken(price.input, tokens.input) + perToken(price.output, tokens.output)
    + perToken(price.cacheWrite ?? price.input, tokens.cacheWrite) + perToken(price.cacheRead ?? price.input, tokens.cacheRead);
}

const totalsSchema = z.object({
  calls: z.number().int().min(0),
  tokens: tokenCountsSchema,
  /** Sum of the calls that had a price. */
  costUsd: z.number().min(0),
  /** Calls whose model had no price (their cost isn't in costUsd). */
  unpricedCalls: z.number().int().min(0).default(0),
});
export type UsageTotals = z.infer<typeof totalsSchema>;

/** One month (yyyy-MM, local), by provider → model → purpose. */
export const usageMonthSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  providers: z.partialRecord(z.enum(AI_PROVIDERS), z.object({
    totals: totalsSchema,
    models: z.record(z.string(), z.object({
      totals: totalsSchema,
      purposes: z.partialRecord(z.enum(USAGE_PURPOSES), totalsSchema),
    })),
  })),
});
export type UsageMonth = z.infer<typeof usageMonthSchema>;

/** The recent-calls log, for cost per turn in settings (no text: purpose, model, tokens, cost). */
export const RECENT_CALLS_KEPT = 300;
const recentCallSchema = z.object({
  turnId: z.string().max(64).optional(),
  provider: z.enum(AI_PROVIDERS),
  model: z.string().max(120),
  purpose: z.enum(USAGE_PURPOSES),
  tokens: tokenCountsSchema,
  costUsd: z.number().nullable(),
  at: z.string(),
});

export const usageSettingSchema = z.object({
  /** Newest first; the last 24 months are kept. */
  months: z.array(usageMonthSchema).max(24).default([]),
  /** Newest first; the last RECENT_CALLS_KEPT calls. */
  recentCalls: z.array(recentCallSchema).max(RECENT_CALLS_KEPT).default([]),
  /** The person's own prices, by model id, over the defaults. */
  priceOverrides: z.record(z.string(), modelPriceSchema).default({}),
});
export type UsageSetting = z.infer<typeof usageSettingSchema>;

export const EMPTY_USAGE: UsageSetting = { months: [], recentCalls: [], priceOverrides: {} };

export function parseUsageSetting(value: unknown): UsageSetting {
  const parsed = usageSettingSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { months: [], recentCalls: [], priceOverrides: {} };
}

function emptyTotals(): UsageTotals {
  return { calls: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, costUsd: 0, unpricedCalls: 0 };
}

function addTo(totals: UsageTotals, call: ModelCallUsage): void {
  totals.calls += 1;
  totals.tokens.input += call.tokens.input;
  totals.tokens.output += call.tokens.output;
  totals.tokens.cacheWrite += call.tokens.cacheWrite;
  totals.tokens.cacheRead += call.tokens.cacheRead;
  if (call.costUsd === null) totals.unpricedCalls += 1; else totals.costUsd += call.costUsd;
}

/** The setting with one more call counted in its month (`month` = the local yyyy-MM of the call). */
export function addUsage(setting: UsageSetting, call: ModelCallUsage, month: string): UsageSetting {
  const next: UsageSetting = structuredClone(setting);
  let entry = next.months.find(m => m.month === month);
  if (!entry) {
    entry = { month, providers: {} };
    next.months = [entry, ...next.months].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 24);
  }
  const provider = entry.providers[call.provider] ??= { totals: emptyTotals(), models: {} };
  const model = provider.models[call.model] ??= { totals: emptyTotals(), purposes: {} };
  const purpose = model.purposes[call.purpose] ??= emptyTotals();
  addTo(provider.totals, call);
  addTo(model.totals, call);
  addTo(purpose, call);
  next.recentCalls = [{ ...call }, ...next.recentCalls].slice(0, RECENT_CALLS_KEPT);
  return next;
}
