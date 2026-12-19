/**
 * OpenAI's Responses API (POST /v1/responses, streamed), shaped as Smith's OpenAIResponses.swift:
 * the system prompt as `instructions`, nothing stored on OpenAI's side (`store: false`), function
 * tools not strict, the anonymous id as `safety_identifier`. OpenAI caches a long, unchanging
 * prefix by itself, so the stable system prompt goes first. The host adds the endpoint and key.
 */
import { NO_TOKENS, ProviderError, tokenCount, type ContentBlock, type ModelEvent, type ModelRequest, type StopReason } from './types.js';
import { isPlainObject } from '../util/text.js';

export const OPENAI_PATH = '/v1/responses';

export function openaiBody(request: ModelRequest): Record<string, unknown> {
  const instructions = request.system.map(part => part.text).filter(Boolean).join('\n\n');
  const input: Record<string, unknown>[] = [];
  for (const message of request.messages) {
    for (const block of message.content) {
      if (block.type === 'text' && block.text) input.push({ role: message.role, content: block.text });
      else if (block.type === 'tool_use') input.push({ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input) });
      else if (block.type === 'tool_result') input.push({ type: 'function_call_output', call_id: block.toolUseId, output: block.content || '(empty)' });
    }
  }
  const body: Record<string, unknown> = {
    model: request.model,
    input,
    stream: true,
    store: false,
    max_output_tokens: request.maxTokens,
    safety_identifier: request.aiUserId,
  };
  if (instructions) body.instructions = instructions;
  if (request.tools.length > 0) {
    body.tools = request.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema, strict: false }));
  }
  if (request.effort) body.reasoning = { effort: request.effort };
  if (request.jsonSchema) body.text = { format: { type: 'json_schema', name: 'reply', schema: request.jsonSchema, strict: false } };
  return body;
}

interface CallInProgress { callId: string; name: string; arguments: string; done: boolean }

/** Reads the Responses event stream into text as it arrives, then the content and why it stopped. */
export async function* readOpenaiStream(lines: AsyncIterable<string>, requestedModel: string): AsyncGenerator<ModelEvent> {
  let model = requestedModel;
  let text = '';
  let refused = false;
  let stop: StopReason | null = null;
  const calls = new Map<number, CallInProgress>();
  let tokens = { ...NO_TOKENS };
  for await (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let event: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!isPlainObject(parsed)) continue;
      event = parsed;
    } catch {
      continue;
    }
    const response = isPlainObject(event.response) ? event.response : null;
    if (response && typeof response.model === 'string' && response.model) model = response.model;
    if (response && isPlainObject(response.usage)) {
      // input_tokens includes the cached ones: counted apart, as cache reads
      const usage = response.usage;
      const details = isPlainObject(usage.input_tokens_details) ? usage.input_tokens_details : {};
      const cached = tokenCount(details.cached_tokens);
      tokens = { input: Math.max(0, tokenCount(usage.input_tokens) - cached), output: tokenCount(usage.output_tokens), cacheWrite: 0, cacheRead: cached };
    }
    const outputIndex = typeof event.output_index === 'number' ? event.output_index : -1;
    const item = isPlainObject(event.item) ? event.item : null;
    switch (event.type) {
      case 'error':
      case 'response.failed': {
        const error = isPlainObject(event.error) ? event.error : isPlainObject(response?.error) ? response!.error as Record<string, unknown> : {};
        const message = typeof event.message === 'string' ? event.message : typeof error.message === 'string' ? error.message : 'The AI service stopped with an error.';
        throw new ProviderError(message, 0, false);
      }
      case 'response.output_text.delta':
        if (typeof event.delta === 'string' && event.delta) {
          text += event.delta;
          yield { type: 'text', text: event.delta };
        }
        break;
      case 'response.refusal.delta':
      case 'response.refusal.done':
        refused = true;
        break;
      case 'response.output_item.added':
        if (item?.type === 'function_call') {
          calls.set(outputIndex, { callId: String(item.call_id ?? `call_${outputIndex}`), name: String(item.name ?? ''), arguments: typeof item.arguments === 'string' ? item.arguments : '', done: false });
        }
        break;
      case 'response.function_call_arguments.delta': {
        const call = calls.get(outputIndex);
        if (call && typeof event.delta === 'string') call.arguments += event.delta;
        break;
      }
      case 'response.output_item.done':
        if (item?.type === 'function_call') {
          const call = calls.get(outputIndex) ?? { callId: String(item.call_id ?? `call_${outputIndex}`), name: String(item.name ?? ''), arguments: '', done: false };
          if (typeof item.arguments === 'string') call.arguments = item.arguments;
          call.done = true;
          calls.set(outputIndex, call);
        }
        break;
      case 'response.incomplete': {
        // Cut off (length, or a content filter): never a tool call, so a half-sent one isn't run
        const details = isPlainObject(response?.incomplete_details) ? response!.incomplete_details as Record<string, unknown> : {};
        stop = details.reason === 'content_filter' ? 'refusal' : 'max_tokens';
        break;
      }
      case 'response.completed':
        stop ??= 'end';
        break;
      default:
        break;
    }
  }
  if (stop === null && !refused) throw new ProviderError('The AI\'s answer was cut short. Try again.', 0, true);
  const content: ContentBlock[] = [];
  if (text) content.push({ type: 'text', text });
  const finished = [...calls.entries()].sort((first, second) => first[0] - second[0]).map(entry => entry[1]).filter(call => call.done);
  if (stop === 'end') {
    for (const call of finished) {
      let input: unknown = {};
      try { input = call.arguments ? JSON.parse(call.arguments) : {}; } catch { continue; }
      if (isPlainObject(input)) content.push({ type: 'tool_use', id: call.callId, name: call.name, input });
    }
  }
  const usedTools = content.some(block => block.type === 'tool_use');
  const stopReason: StopReason = refused || stop === 'refusal' ? 'refusal' : stop === 'max_tokens' ? 'max_tokens' : usedTools ? 'tool_use' : 'end';
  yield { type: 'end', result: { content, stopReason, model, tokens } };
}
