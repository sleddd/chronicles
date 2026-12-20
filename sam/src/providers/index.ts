/**
 * Calling the selected provider through the host. Every call:
 *  - checks the AI hold first (no consent, paused, blocked) and stops if there is one;
 *  - sends every text through the host's shield (names, contacts and places swapped for placeholders);
 *  - goes only to the "provider" destination (the host adds the endpoint and the key).
 * What comes back is the provider's own words, placeholders included: callers restore them
 * (streaming text in the turn; whole answers in `completeText`, JSON answers in `completeJson`).
 */
import type { PrivacyShield, ProviderInfo, SamHost } from '../contract.js';
import { ANTHROPIC_PATH, anthropicBody, readAnthropicStream } from './anthropic.js';
import { bedrockBody, bedrockPath, readBedrockAnswer } from './bedrock.js';
import { OPENAI_PATH, openaiBody, readOpenaiStream } from './openai.js';
import { ProviderError, textOf, type ContentBlock, type ModelEvent, type ModelRequest, type ModelResult } from './types.js';
import { recordModelUsage, type UsageContext } from './usage.js';
import { firstJsonObject, isPlainObject } from '../util/text.js';

export * from './types.js';
export * from './usage.js';

/** The AI may not be used right now (the host's reason). */
export class AiHeldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiHeldError';
  }
}

/** The model declined for safety reasons. */
export class RefusalError extends Error {
  constructor() {
    super('The AI declined that request.');
    this.name = 'RefusalError';
  }
}

function redactValue(value: unknown, shield: PrivacyShield): unknown {
  if (typeof value === 'string') return shield.redact(value);
  if (Array.isArray(value)) return value.map(item => redactValue(item, shield));
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = redactValue(item, shield);
    return copy;
  }
  return value;
}

function redactBlock(block: ContentBlock, shield: PrivacyShield): ContentBlock {
  switch (block.type) {
    case 'text': return { type: 'text', text: shield.redact(block.text) };
    case 'tool_result': return { ...block, content: shield.redact(block.content) };
    case 'tool_use': return { ...block, input: redactValue(block.input, shield) as Record<string, unknown> };
    // The model's own reasoning, sent back as it came (it was written over placeholders already)
    case 'opaque': return block;
  }
}

/** The request with every text shielded. */
export function shieldRequest(request: ModelRequest, shield: PrivacyShield): ModelRequest {
  return {
    ...request,
    system: request.system.map(part => ({ ...part, text: shield.redact(part.text) })),
    messages: request.messages.map(message => ({ role: message.role, content: message.content.map(block => redactBlock(block, shield)) })),
  };
}

export interface PreparedCall {
  /** Exactly what is sent (shield applied). */
  body: Record<string, unknown>;
  run(signal?: AbortSignal): AsyncGenerator<ModelEvent>;
}

function bodyFor(info: ProviderInfo, request: ModelRequest): { path: string; body: Record<string, unknown>; stream: boolean } {
  switch (info.provider) {
    case 'anthropic': return { path: ANTHROPIC_PATH, body: anthropicBody(request), stream: true };
    case 'openai': return { path: OPENAI_PATH, body: openaiBody(request), stream: true };
    case 'bedrock': return { path: bedrockPath(request.model), body: bedrockBody(request), stream: false };
  }
}

async function errorFrom(status: number, response: { json(): Promise<unknown> }): Promise<ProviderError> {
  let message = '';
  try {
    const data = await response.json();
    if (isPlainObject(data)) {
      const error = isPlainObject(data.error) ? data.error : data;
      message = String(error.message ?? error.Message ?? '').trim();
    }
  } catch { /* no readable body */ }
  const retryable = status === 429 || status === 529 || status >= 500;
  return new ProviderError(`The AI service returned ${status}${message ? `: ${message}` : ''}`, status, retryable);
}

/** Builds the call (shielding the request) so its body can be recorded before it runs. */
export function prepareModelCall(host: SamHost, info: ProviderInfo, request: ModelRequest): PreparedCall {
  const shielded = shieldRequest(request, host.shield);
  const { path, body, stream } = bodyFor(info, shielded);
  return {
    body,
    async *run(signal?: AbortSignal) {
      const hold = await host.aiHold();
      if (hold) throw new AiHeldError(hold);
      const response = await host.request({ destination: 'provider', method: 'POST', path, body, stream, signal });
      if (response.status < 200 || response.status >= 300) throw await errorFrom(response.status, response);
      if (info.provider === 'anthropic') yield* readAnthropicStream(response.lines(), request.model);
      else if (info.provider === 'openai') yield* readOpenaiStream(response.lines(), request.model);
      else yield* readBedrockAnswer(await response.json(), request.model);
    },
  };
}

/** Runs a call to the end and returns its result (no streaming). */
export async function runToEnd(call: PreparedCall, signal?: AbortSignal): Promise<ModelResult> {
  for await (const event of call.run(signal)) {
    if (event.type === 'end') return event.result;
  }
  throw new ProviderError('The AI sent no answer.', 0, true);
}

/** One request run to the end with its usage recorded; the answer's text as the provider wrote it (placeholders not restored). */
async function completeRaw(
  host: SamHost, info: ProviderInfo, request: ModelRequest, usage: UsageContext, signal?: AbortSignal,
): Promise<{ rawText: string; model: string; body: Record<string, unknown> }> {
  const call = prepareModelCall(host, info, request);
  const result = await runToEnd(call, signal);
  await recordModelUsage(host, info, request.model, result.tokens, usage);
  if (result.stopReason === 'refusal') throw new RefusalError();
  return { rawText: textOf(result.content), model: result.model, body: call.body };
}

/**
 * One request, one answer, as text with placeholders restored: recaps, letters, titles written as
 * plain text. Its usage is recorded (refused calls too). A refusal throws RefusalError (the caller
 * decides whether it is reported). For an answer that is JSON, use completeJson: a restored name
 * with a quotation mark in it would break the JSON.
 */
export async function completeText(
  host: SamHost, info: ProviderInfo, request: ModelRequest, usage: UsageContext, signal?: AbortSignal,
): Promise<{ text: string; model: string; body: Record<string, unknown> }> {
  const { rawText, model, body } = await completeRaw(host, info, request, usage, signal);
  return { text: host.shield.restore(rawText), model, body };
}

/** Every string inside a parsed JSON value with placeholders restored (object keys are left as they are). */
export function restoreStrings(value: unknown, shield: PrivacyShield): unknown {
  if (typeof value === 'string') return shield.restore(value);
  if (Array.isArray(value)) return value.map(item => restoreStrings(item, shield));
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = restoreStrings(item, shield);
    return copy;
  }
  return value;
}

/**
 * One request whose answer is a JSON object (summaries, tidying, titles, the letter rules check):
 * the answer is parsed as the provider wrote it, placeholders and all, and only then are the
 * placeholders restored inside its string values, so a name with quotation marks in it
 * (Robert "Bob" Smith) can't break the JSON. `json` is null when no JSON object could be read.
 */
export async function completeJson(
  host: SamHost, info: ProviderInfo, request: ModelRequest, usage: UsageContext, signal?: AbortSignal,
): Promise<{ json: Record<string, unknown> | null; model: string; body: Record<string, unknown> }> {
  const { rawText, model, body } = await completeRaw(host, info, request, usage, signal);
  const parsed = firstJsonObject(rawText);
  return { json: parsed ? restoreStrings(parsed, host.shield) as Record<string, unknown> : null, model, body };
}
