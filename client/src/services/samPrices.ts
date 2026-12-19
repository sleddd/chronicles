import type { ModelPrice } from '@chronicles/shared';

/*
 * The default price table for the assistant's cost estimates: US dollars per million tokens, by
 * model id. Estimates only — providers report tokens, not prices — and the person can set their
 * own price for any model under Usage on the assistant's page (`priceOverrides` in the sealed `aiUsage`
 * setting), which wins over these.
 *
 * A model with no price here shows its calls as "no price" rather than a guess. These are the
 * published list prices as last known when this table was written; each still needs checking
 * against the provider's current price page before it is relied on. Left out on purpose (no price
 * known): Claude Opus 5.5, Claude Sonnet 5.5, and every Bedrock model but the Nova ones and Claude
 * Haiku 4.5 — Bedrock's per-region prices differ.
 */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  // Anthropic (cache write = 5-minute cache writes; cache read = cache hits)
  'claude-haiku-4-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  // OpenAI (cache read = cached input; no separate cache write)
  'gpt-5': { input: 1.25, output: 10, cacheRead: 0.125 },
  'gpt-5-mini': { input: 0.25, output: 2, cacheRead: 0.025 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cacheRead: 0.1 },
  // Amazon Bedrock (us-east-1 on-demand)
  'amazon.nova-pro-v1:0': { input: 0.8, output: 3.2 },
  'amazon.nova-lite-v1:0': { input: 0.06, output: 0.24 },
  'amazon.nova-micro-v1:0': { input: 0.035, output: 0.14 },
};

/** The prices to estimate with: the defaults, with the person's own over them. */
export function pricesWith(overrides: Record<string, ModelPrice>): Record<string, ModelPrice> {
  return { ...DEFAULT_PRICES, ...overrides };
}
