/**
 * Usage: after every model call, in Standard and Extended alike, its tokens are priced from the
 * host's price table (null without a price) and handed to host.recordUsage. Never shown in the
 * chat (the app shows it in settings). A failure to record never breaks what was being done: it
 * comes back as a problem for the caller to report.
 */
import { estimateCostUsd, type ModelCallUsage, type TokenCounts, type UsagePurpose } from '@chronicles/shared';
import type { ProviderInfo, SamHost } from '../contract.js';
import { errorMessage } from '../util/text.js';

/** What a model call is for, and what to do with its usage once recorded. */
export interface UsageContext {
  purpose: UsagePurpose;
  /** The assistant turn the call belongs to (chat calls). */
  turnId?: string;
  /** Told of every call, with a problem when recording failed. */
  onCall?: (recorded: RecordedUsage) => void;
}

export interface RecordedUsage {
  call: ModelCallUsage;
  /** Why the host couldn't record it (the call itself went fine). */
  problem?: string;
}

/** Prices and records one call's usage. Never throws. `model` is the model asked for (the price table's key). */
export async function recordModelUsage(host: SamHost, info: ProviderInfo, model: string, tokens: TokenCounts, context: UsageContext): Promise<RecordedUsage> {
  const problems: string[] = [];
  let costUsd: number | null = null;
  try {
    costUsd = estimateCostUsd(tokens, (await host.prices())[model]);
  } catch (error) {
    problems.push(`prices unavailable: ${errorMessage(error)}`);
  }
  const call: ModelCallUsage = {
    ...(context.turnId ? { turnId: context.turnId } : {}),
    provider: info.provider, model, purpose: context.purpose, tokens: { ...tokens }, costUsd, at: host.now().toISOString(),
  };
  try {
    await host.recordUsage(call);
  } catch (error) {
    problems.push(`not recorded: ${errorMessage(error)}`);
  }
  const recorded: RecordedUsage = { call, ...(problems.length ? { problem: `Usage ${problems.join('; ')}` } : {}) };
  context.onCall?.(recorded);
  return recorded;
}

/** The calls' tokens added up, and their cost (null when any call had no price). */
export function sumUsage(calls: ModelCallUsage[]): { tokens: TokenCounts; costUsd: number | null } {
  const tokens: TokenCounts = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  let costUsd: number | null = 0;
  for (const call of calls) {
    tokens.input += call.tokens.input;
    tokens.output += call.tokens.output;
    tokens.cacheWrite += call.tokens.cacheWrite;
    tokens.cacheRead += call.tokens.cacheRead;
    costUsd = costUsd === null || call.costUsd === null ? null : costUsd + call.costUsd;
  }
  return { tokens, costUsd };
}
