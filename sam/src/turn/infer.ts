/**
 * Inference with tools, streamed: the model's text goes to the person as it arrives (with the
 * memory note held back and placeholders put back), tool calls run between model calls, and save
 * proposals come out as proposal events (nothing is written). Every model call checks the AI hold
 * and is shielded (providers/index.ts).
 */
import { NeverSayFilter } from '../util/neverSay.js';
import type { ReplyGuard } from '../util/replyGuard.js';
import type { ModelCallUsage } from '@chronicles/shared';
import type { PrivacyShield, ProviderInfo, SamHost, TurnEvent, WriteProposal } from '../contract.js';
import { HiddenNoteFilter } from '../memory/memoryNote.js';
import { NO_TOKENS, prepareModelCall, recordModelUsage, toolCallsOf, type ContentBlock, type ModelRequest, type StopReason } from '../providers/index.js';
import type { Tool, ToolContext } from '../tools/tools.js';
import { errorMessage, isPlainObject } from '../util/text.js';

/** Model calls in one turn (the first, and one after each round of tool calls). */
export const MAX_MODEL_CALLS = 8;
/** The longest a placeholder can be ("[ADDRESS_12]"), for holding one split across chunks. */
const MAX_PLACEHOLDER_LENGTH = 40;
const SEGMENT_SEPARATOR = '\n\n';

/** Puts placeholders back in streamed text, holding back a placeholder split across chunks. */
export class StreamingRestorer {
  private held = '';
  constructor(private readonly shield: PrivacyShield) {}

  push(text: string): string {
    const all = this.held + text;
    this.held = '';
    const open = all.lastIndexOf('[');
    if (open >= 0 && all.indexOf(']', open) < 0 && all.length - open <= MAX_PLACEHOLDER_LENGTH && /^\[[A-Za-z0-9_]*$/.test(all.slice(open))) {
      this.held = all.slice(open);
      return open > 0 ? this.shield.restore(all.slice(0, open)) : '';
    }
    return all ? this.shield.restore(all) : '';
  }

  flush(): string {
    const text = this.held;
    this.held = '';
    return text ? this.shield.restore(text) : '';
  }
}

function restoreValue(value: unknown, shield: PrivacyShield): unknown {
  if (typeof value === 'string') return shield.restore(value);
  if (Array.isArray(value)) return value.map(item => restoreValue(item, shield));
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = restoreValue(item, shield);
    return copy;
  }
  return value;
}

export interface InferOutcome {
  /** The reply as shown (memory note removed, placeholders restored): exactly the text events joined. */
  text: string;
  /** What was held back from the person (the memory note), placeholders restored. */
  hidden: string;
  proposals: WriteProposal[];
  model: string;
  stopReason: StopReason;
  /** The last request body sent (shield applied): it holds the whole turn. */
  sent: Record<string, unknown>;
  modelCalls: number;
  /** The usage of each model call, as recorded. */
  usage: ModelCallUsage[];
}

export async function* inferWithTools(options: {
  host: SamHost;
  info: ProviderInfo;
  request: ModelRequest;
  tools: Tool[];
  toolContext: ToolContext;
  /** The assistant turn these calls make (usage is recorded under it, purpose chat). */
  turnId: string;
  signal?: AbortSignal;
  /** Extended: presence announcements dropped, banned words taken out, one emoji at most (util/replyGuard.ts). */
  replyGuard?: ReplyGuard;
}): AsyncGenerator<TurnEvent, InferOutcome> {
  const { host, info, tools, toolContext, signal } = options;
  const shield = host.shield;
  const toolsByName = new Map(tools.map(tool => [tool.spec.name, tool]));
  const messages = [...options.request.messages];
  const proposals: WriteProposal[] = [];
  let shown = '';
  let hiddenRaw = '';
  let model = options.request.model;
  let stopReason: StopReason = 'end';
  let sent: Record<string, unknown> = {};
  let modelCalls = 0;
  const usage: ModelCallUsage[] = [];

  while (modelCalls < MAX_MODEL_CALLS) {
    modelCalls++;
    const call = prepareModelCall(host, info, { ...options.request, messages, tools: tools.map(tool => tool.spec) });
    sent = call.body;
    const filter = new HiddenNoteFilter();
    const restorer = new StreamingRestorer(shield);
    // Never said, whatever the model writes (the owner's ban)
    const neverSay = new NeverSayFilter();
    const separateFromEarlier = shown.length > 0;
    let segmentShown = '';
    /** Restored text, with a blank line before the first text of a segment that follows earlier text. */
    const withSeparator = (restored: string): string => {
      if (!restored) return '';
      const text = separateFromEarlier && segmentShown === '' ? SEGMENT_SEPARATOR + restored.replace(/^\s+/, '') : restored;
      segmentShown += text;
      return text;
    };
    let content: ContentBlock[] = [];
    let tokens = { ...NO_TOKENS };
    for await (const event of call.run(signal)) {
      if (event.type === 'text') {
        const said = neverSay.push(restorer.push(filter.push(event.text)));
        const text = withSeparator(options.replyGuard ? options.replyGuard.push(said) : said);
        if (text) yield { type: 'text', text };
      } else {
        content = event.result.content;
        stopReason = event.result.stopReason;
        model = event.result.model || model;
        tokens = event.result.tokens;
      }
    }
    // Every call's usage, refused ones too (never shown in the chat)
    const recorded = await recordModelUsage(host, info, options.request.model, tokens, { purpose: 'chat', turnId: options.turnId });
    usage.push(recorded.call);
    yield { type: 'usage', call: recorded.call };
    if (recorded.problem) yield { type: 'step', step: 'infer', ok: false, ms: 0, detail: recorded.problem };
    const guard = (text: string) => (options.replyGuard ? options.replyGuard.push(text) : text);
    const tail = withSeparator(guard(neverSay.push(restorer.push(filter.finish()))));
    const flushed = withSeparator(guard(neverSay.push(restorer.flush()) + neverSay.finish()) + (options.replyGuard?.finish() ?? ''));
    if (tail + flushed) yield { type: 'text', text: tail + flushed };
    shown += segmentShown;
    hiddenRaw += filter.hidden;

    if (stopReason !== 'tool_use') break;
    const calls = toolCallsOf(content);
    if (calls.length === 0 || modelCalls >= MAX_MODEL_CALLS) break;

    messages.push({ role: 'assistant', content });
    const results: ContentBlock[] = [];
    for (const toolCall of calls) {
      const tool = toolsByName.get(toolCall.name);
      yield { type: 'tool', name: toolCall.name, status: 'started' };
      if (!tool) {
        results.push({ type: 'tool_result', toolUseId: toolCall.id, content: `No tool named ${toolCall.name}.`, isError: true });
        yield { type: 'tool', name: toolCall.name, status: 'failed', detail: 'no such tool' };
        continue;
      }
      try {
        // The model wrote placeholders: the tool works with the real values; its result is shielded again on the way out
        const input = restoreValue(toolCall.input, shield) as Record<string, unknown>;
        const outcome = await tool.run(input, toolContext);
        results.push({ type: 'tool_result', toolUseId: toolCall.id, content: outcome.content, ...(outcome.isError ? { isError: true } : {}) });
        yield { type: 'tool', name: toolCall.name, status: outcome.isError ? 'failed' : 'done', ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) };
        if (outcome.proposal) {
          proposals.push(outcome.proposal);
          yield { type: 'proposal', proposal: outcome.proposal };
        }
      } catch (error) {
        results.push({ type: 'tool_result', toolUseId: toolCall.id, content: `The tool failed: ${errorMessage(error)}`, isError: true });
        yield { type: 'tool', name: toolCall.name, status: 'failed', detail: errorMessage(error) };
      }
    }
    messages.push({ role: 'user', content: results });
  }

  return { text: shown, hidden: shield.restore(hiddenRaw), proposals, model, stopReason, sent, modelCalls, usage };
}
