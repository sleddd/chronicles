/**
 * Anthropic's Messages API (POST /v1/messages, streamed as server-sent events), shaped as Smith's
 * ClaudeClient.swift and Chronicles' aiAssistant.ts send it. The host adds the endpoint, the key,
 * `anthropic-version` and, for `fallbacks`, the `server-side-fallback-2026-07-01` beta header.
 *
 * Prompt caching: a cache_control marker on the last stable system block caches the tools and the
 * stable system prompt (the user summary included) between turns; with `cacheConversation`, a
 * second on the last block of the last message caches the conversation for the next tool step.
 */
import { isClaude5, NO_TOKENS, ProviderError, tokenCount, type ContentBlock, type ModelEvent, type ModelMessage, type ModelRequest, type StopReason } from './types.js';
import { isPlainObject } from '../util/text.js';

export const ANTHROPIC_PATH = '/v1/messages';
const CACHE_MARKER = { type: 'ephemeral' } as const;

/** Models that take the server-side refusal fallback (as aiAssistant.ts's supportsServerFallback). */
export function takesServerFallback(model: string): boolean {
  return /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5-1)$/.test(model);
}

function blockToWire(block: ContentBlock): Record<string, unknown> | null {
  switch (block.type) {
    case 'text': return block.text ? { type: 'text', text: block.text } : null;
    case 'tool_use': return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
    case 'tool_result': return { type: 'tool_result', tool_use_id: block.toolUseId, content: block.content || '(empty)', ...(block.isError ? { is_error: true } : {}) };
    case 'opaque': return block.provider === 'anthropic' && isPlainObject(block.value) ? { ...block.value } : null;
  }
}

function messagesToWire(messages: ModelMessage[], markLast: boolean): Record<string, unknown>[] {
  const wire = messages.map(message => ({
    role: message.role,
    content: message.content.map(blockToWire).filter((block): block is Record<string, unknown> => block !== null),
  })).filter(message => message.content.length > 0);
  if (markLast && wire.length > 0) {
    const last = wire[wire.length - 1];
    for (let index = last.content.length - 1; index >= 0; index--) {
      const blockType = last.content[index].type;
      if (blockType === 'thinking' || blockType === 'redacted_thinking') continue;
      last.content[index] = { ...last.content[index], cache_control: CACHE_MARKER };
      break;
    }
  }
  return wire;
}

export function anthropicBody(request: ModelRequest): Record<string, unknown> {
  const system = request.system.filter(part => part.text).map(part => ({
    type: 'text', text: part.text, ...(part.cacheBreakpoint ? { cache_control: CACHE_MARKER } : {}),
  }));
  const claude5 = isClaude5(request.model);
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens,
    stream: true,
    system,
    messages: messagesToWire(request.messages, request.cacheConversation === true),
    metadata: { user_id: request.aiUserId },
  };
  if (claude5) {
    // Thinking can't be turned off on these models; effort sets its depth (Smith's ClaudeRequest)
    body.thinking = { type: 'adaptive' };
    const outputConfig: Record<string, unknown> = { effort: request.effort ?? 'low' };
    if (request.jsonSchema) outputConfig.format = { type: 'json_schema', schema: request.jsonSchema };
    body.output_config = outputConfig;
  }
  if (takesServerFallback(request.model)) body.fallbacks = 'default';
  if (request.tools.length > 0) {
    body.tools = request.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema }));
  }
  return body;
}

interface BlockInProgress {
  block: Record<string, unknown>;
  text: string;
  thinking: string;
  signature: string;
  inputJson: string | null;
}

function stopReasonOf(reason: string | null): StopReason | null {
  switch (reason) {
    case null: return null;
    case 'tool_use': return 'tool_use';
    case 'max_tokens': case 'model_context_window_exceeded': return 'max_tokens';
    case 'refusal': return 'refusal';
    default: return 'end';
  }
}

/** Reads the event stream: text as it arrives, then the whole content and why it stopped. */
export async function* readAnthropicStream(lines: AsyncIterable<string>, requestedModel: string): AsyncGenerator<ModelEvent> {
  const blocks = new Map<number, BlockInProgress>();
  let model = requestedModel;
  let stopReason: string | null = null;
  let reachedEnd = false;
  const tokens = { ...NO_TOKENS };
  /** Usage comes on message_start and (cumulative) on message_delta: the largest count of each kind is the call's. */
  const readUsage = (usage: unknown) => {
    if (!isPlainObject(usage)) return;
    tokens.input = Math.max(tokens.input, tokenCount(usage.input_tokens));
    tokens.output = Math.max(tokens.output, tokenCount(usage.output_tokens));
    tokens.cacheWrite = Math.max(tokens.cacheWrite, tokenCount(usage.cache_creation_input_tokens));
    tokens.cacheRead = Math.max(tokens.cacheRead, tokenCount(usage.cache_read_input_tokens));
  };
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
    const index = typeof event.index === 'number' ? event.index : -1;
    switch (event.type) {
      case 'message_start': {
        const message = isPlainObject(event.message) ? event.message : {};
        if (typeof message.model === 'string' && message.model) model = message.model;
        readUsage(message.usage);
        break;
      }
      case 'content_block_start': {
        const block = isPlainObject(event.content_block) ? { ...event.content_block } : {};
        blocks.set(index, { block, text: '', thinking: '', signature: '', inputJson: block.type === 'tool_use' ? '' : null });
        break;
      }
      case 'content_block_delta': {
        const inProgress = blocks.get(index);
        const delta = isPlainObject(event.delta) ? event.delta : {};
        if (!inProgress) break;
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          inProgress.text += delta.text;
          if (delta.text) yield { type: 'text', text: delta.text };
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          inProgress.thinking += delta.thinking;
        } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
          inProgress.signature += delta.signature;
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          inProgress.inputJson = (inProgress.inputJson ?? '') + delta.partial_json;
        }
        break;
      }
      case 'message_delta': {
        const delta = isPlainObject(event.delta) ? event.delta : {};
        if (typeof delta.stop_reason === 'string') { stopReason = delta.stop_reason; reachedEnd = true; }
        readUsage(event.usage);
        break;
      }
      case 'message_stop':
        reachedEnd = true;
        break;
      case 'error': {
        const error = isPlainObject(event.error) ? event.error : {};
        const message = typeof error.message === 'string' ? error.message : 'Claude reported an error.';
        throw new ProviderError(message, 0, error.type === 'overloaded_error');
      }
      default:
        break;
    }
  }
  if (!reachedEnd) throw new ProviderError('The AI\'s answer was cut short. Try again.', 0, true);
  const content = finishBlocks(blocks);
  yield { type: 'end', result: { content, stopReason: stopReasonOf(stopReason) ?? 'end', model, tokens } };
}

/** The blocks in order, with what streamed into them. A tool call whose input didn't arrive whole is dropped (never run). */
function finishBlocks(blocks: Map<number, BlockInProgress>): ContentBlock[] {
  const ordered = [...blocks.entries()].sort((first, second) => first[0] - second[0]).map(entry => entry[1]);
  // After a mid-answer fallback, the model's own blocks before the last fallback marker are left out (Smith's contentForEcho)
  const fallbackAt = ordered.map(inProgress => inProgress.block.type).lastIndexOf('fallback');
  const content: ContentBlock[] = [];
  ordered.forEach((inProgress, position) => {
    const { block } = inProgress;
    const blockType = block.type;
    if (fallbackAt >= 0 && position < fallbackAt && blockType !== 'text' && blockType !== 'fallback') return;
    if (blockType === 'text') {
      content.push({ type: 'text', text: (typeof block.text === 'string' ? block.text : '') + inProgress.text });
    } else if (blockType === 'tool_use') {
      let input: Record<string, unknown> | null = {};
      if (inProgress.inputJson) {
        try {
          const parsed: unknown = JSON.parse(inProgress.inputJson);
          input = isPlainObject(parsed) ? parsed : null;
        } catch {
          input = null;
        }
      }
      if (input === null) return;
      content.push({ type: 'tool_use', id: String(block.id ?? ''), name: String(block.name ?? ''), input });
    } else if (blockType === 'thinking') {
      content.push({ type: 'opaque', provider: 'anthropic', value: { type: 'thinking', thinking: (typeof block.thinking === 'string' ? block.thinking : '') + inProgress.thinking, signature: (typeof block.signature === 'string' ? block.signature : '') + inProgress.signature } });
    } else {
      content.push({ type: 'opaque', provider: 'anthropic', value: block });
    }
  });
  return content;
}
