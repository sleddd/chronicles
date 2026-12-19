/**
 * One shape for every provider: Sam builds a ModelRequest and reads ModelEvents; each provider
 * module turns the request into its own body (Anthropic Messages, OpenAI Responses, Bedrock
 * Converse) and its answer back. The host adds the endpoint and credentials.
 */

import type { TokenCounts } from '@chronicles/shared';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean }
  /** A provider's own block (thinking and its signature, a fallback marker): sent back as it came, within the same turn, to the same provider. */
  | { type: 'opaque'; provider: ProviderName; value: unknown };

export type ProviderName = 'anthropic' | 'openai' | 'bedrock';

export interface ModelMessage {
  role: 'user' | 'assistant';
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface SystemPart {
  text: string;
  /** The end of the stable prefix the provider may cache (Anthropic cache_control, Bedrock cachePoint). */
  cacheBreakpoint?: boolean;
}

export interface ModelRequest {
  model: string;
  system: SystemPart[];
  messages: ModelMessage[];
  tools: ToolSpec[];
  maxTokens: number;
  /** How hard to think, where the model takes it. */
  effort?: 'low' | 'medium' | 'high';
  /** The answer must be a JSON object following this schema (where the provider takes one; always asked for in words too). */
  jsonSchema?: Record<string, unknown>;
  /** Also mark the conversation so far for the cache (replies, not one-off requests). */
  cacheConversation?: boolean;
  /** The account's anonymous AI user id. */
  aiUserId: string;
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal';

export interface ModelResult {
  /** The assistant's content, to send back in a tool loop. */
  content: ContentBlock[];
  stopReason: StopReason;
  model: string;
  /** Tokens the call used, as the provider reported them (input excludes cached tokens, which are counted apart). */
  tokens: TokenCounts;
}

export const NO_TOKENS: TokenCounts = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };

/** A non-negative whole number of tokens from a provider's usage field (0 when absent). */
export function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export type ModelEvent =
  | { type: 'text'; text: string }
  | { type: 'end'; result: ModelResult };

/** A provider's answer that isn't a reply: a status code with its message. */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number, readonly retryable: boolean) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** The text of an assistant's content. */
export function textOf(content: ContentBlock[]): string {
  return content.filter((block): block is { type: 'text'; text: string } => block.type === 'text').map(block => block.text).join('');
}

export function toolCallsOf(content: ContentBlock[]): Extract<ContentBlock, { type: 'tool_use' }>[] {
  return content.filter((block): block is Extract<ContentBlock, { type: 'tool_use' }> => block.type === 'tool_use');
}

/** Claude 5 models: adaptive thinking, `output_config.effort` and structured output. */
export function isClaude5(model: string): boolean {
  return /claude-(opus|sonnet|haiku|fable|mythos)-5/.test(model);
}

/** Consecutive messages from the same side, joined (Converse requires turns to alternate; the others accept it). */
export function alternating(messages: ModelMessage[]): ModelMessage[] {
  const joined: ModelMessage[] = [];
  for (const message of messages) {
    if (message.content.length === 0) continue;
    const last = joined[joined.length - 1];
    if (last && last.role === message.role) last.content = [...last.content, ...message.content];
    else joined.push({ role: message.role, content: [...message.content] });
  }
  while (joined[0]?.role === 'assistant') joined.shift();
  return joined;
}
