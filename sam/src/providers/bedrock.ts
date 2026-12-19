/**
 * Amazon Bedrock's Converse API (POST /model/{modelId}/converse), shaped as Smith's Bedrock.swift
 * and Chronicles' bedrock.ts send it. Not streamed: ConverseStream answers in AWS's binary event
 * stream, which a host's line reader can't carry, and Chronicles itself uses Converse. The host
 * adds the regional endpoint and signs the request (SigV4 or a Bedrock API key).
 */
import { isClaude5, ProviderError, alternating, tokenCount, type ContentBlock, type ModelEvent, type ModelRequest, type StopReason } from './types.js';
import { isPlainObject } from '../util/text.js';

export function bedrockPath(model: string): string {
  return `/model/${encodeURIComponent(model.trim())}/converse`;
}

const isClaude = (model: string): boolean => model.includes('anthropic.claude');

export function bedrockBody(request: ModelRequest): Record<string, unknown> {
  const claude = isClaude(request.model);
  const keepTools = request.tools.length > 0;
  const messages = alternating(request.messages).map(message => ({
    role: message.role,
    content: message.content.flatMap((block): Record<string, unknown>[] => {
      switch (block.type) {
        case 'text': return block.text.trim() ? [{ text: block.text }] : [];
        case 'tool_use': return keepTools ? [{ toolUse: { toolUseId: block.id, name: block.name, input: block.input } }] : [{ text: `(Used ${block.name}.)` }];
        case 'tool_result':
          return keepTools
            ? [{ toolResult: { toolUseId: block.toolUseId, content: [{ text: block.content || '(empty)' }], status: block.isError ? 'error' : 'success' } }]
            : [{ text: block.content || '(empty)' }];
        case 'opaque': return block.provider === 'bedrock' && claude && isPlainObject(block.value) ? [block.value] : [];
      }
    }),
  })).filter(message => message.content.length > 0);

  const system: Record<string, unknown>[] = [];
  for (const part of request.system) {
    if (!part.text) continue;
    system.push({ text: part.text });
    // Bedrock's prompt cache, for Claude models (the stable prefix, as on Anthropic)
    if (part.cacheBreakpoint && claude) system.push({ cachePoint: { type: 'default' } });
  }
  if (request.jsonSchema) system.push({ text: `Reply with only a JSON object, and no other text, that follows this JSON schema:\n${JSON.stringify(request.jsonSchema)}` });

  const body: Record<string, unknown> = {
    messages,
    // Claude can write long; other models have lower limits (Smith's ConverseFormat)
    inferenceConfig: { maxTokens: claude ? request.maxTokens : Math.min(request.maxTokens, 4096) },
    requestMetadata: { user_id: request.aiUserId },
  };
  if (system.length > 0) body.system = system;
  if (keepTools) {
    body.toolConfig = { tools: request.tools.map(tool => ({ toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.inputSchema } } })) };
  }
  if (isClaude5(request.model) && request.effort) body.additionalModelRequestFields = { output_config: { effort: request.effort } };
  return body;
}

function stopReasonOf(reason: unknown): StopReason {
  switch (reason) {
    case 'tool_use': return 'tool_use';
    case 'max_tokens': case 'model_context_window_exceeded': return 'max_tokens';
    case 'guardrail_intervened': case 'content_filtered': return 'refusal';
    default: return 'end';
  }
}

/** Reads a Converse answer (one JSON object). */
export function* readBedrockAnswer(answer: unknown, requestedModel: string): Generator<ModelEvent> {
  if (!isPlainObject(answer)) throw new ProviderError('The AI sent a reply I couldn\'t read.', 0, false);
  const output = isPlainObject(answer.output) ? answer.output : {};
  const message = isPlainObject(output.message) ? output.message : {};
  const wireContent = Array.isArray(message.content) ? message.content : [];
  const content: ContentBlock[] = [];
  for (const block of wireContent) {
    if (!isPlainObject(block)) continue;
    if (typeof block.text === 'string') {
      content.push({ type: 'text', text: block.text });
    } else if (isPlainObject(block.toolUse)) {
      const toolUse = block.toolUse;
      content.push({ type: 'tool_use', id: String(toolUse.toolUseId ?? ''), name: String(toolUse.name ?? ''), input: isPlainObject(toolUse.input) ? toolUse.input : {} });
    } else if (isPlainObject(block.reasoningContent)) {
      content.push({ type: 'opaque', provider: 'bedrock', value: block });
    }
  }
  const text = content.filter(block => block.type === 'text').map(block => (block as { text: string }).text).join('');
  if (text) yield { type: 'text', text };
  const usage = isPlainObject(answer.usage) ? answer.usage : {};
  const tokens = {
    input: tokenCount(usage.inputTokens), output: tokenCount(usage.outputTokens),
    cacheWrite: tokenCount(usage.cacheWriteInputTokens), cacheRead: tokenCount(usage.cacheReadInputTokens),
  };
  yield { type: 'end', result: { content, stopReason: stopReasonOf(answer.stopReason), model: requestedModel, tokens } };
}
