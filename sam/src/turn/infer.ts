/**
 * Inference with tools, streamed: the model's text goes to the person as it arrives (with the
 * memory note held back and placeholders put back), and tool calls run between model calls. The
 * tools only read: nothing is written to the journal here (writes happen only when the person
 * sends /save or /log). Every model call checks the AI hold and is shielded (providers/index.ts),
 * and every call's usage is recorded, a call that failed or was stopped too.
 */
import { NeverSayFilter } from '../util/neverSay.js';
import { SentAtFilter } from '../util/sentAtFilter.js';
import type { ReplyGuard } from '../util/replyGuard.js';
import type { ModelCallUsage } from '@chronicles/shared';
import type { PrivacyShield, ProviderInfo, SamHost, TurnEvent } from '../contract.js';
import { HiddenNoteFilter } from '../memory/memoryNote.js';
import {
  AiHeldError, NO_TOKENS, prepareModelCall, recordModelUsage, toolCallsOf, type ContentBlock, type ModelRequest, type RecordedUsage, type StopReason,
} from '../providers/index.js';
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

/**
 * One model call's text through the filters, in order: the memory note held back, placeholders put
 * back, the phrases never said taken out, and (Extended) the reply guard. `atReplyStart`: this
 * call's text opens the reply (no earlier text in the turn).
 */
export class ReplyFilters {
  private readonly note = new HiddenNoteFilter();
  private readonly restorer: StreamingRestorer;
  private readonly neverSay: NeverSayFilter;
  private readonly sentAt: SentAtFilter;

  constructor(shield: PrivacyShield, private readonly replyGuard?: ReplyGuard, atReplyStart = true) {
    this.restorer = new StreamingRestorer(shield);
    // Never said, whatever the model writes (the owner's ban)
    this.neverSay = new NeverSayFilter(atReplyStart);
    // The messages it reads are headed by when they were sent: never one at the start of the reply
    this.sentAt = new SentAtFilter(atReplyStart);
  }

  /** What was held back from the person (the memory note), as the model wrote it. */
  get hidden(): string {
    return this.note.hidden;
  }

  /** The text that may be shown now. */
  push(chunk: string): string {
    return this.guard(this.neverSay.push(this.sentAt.push(this.restorer.push(this.note.push(chunk)))));
  }

  /** The call ended: the rest of its text. */
  finish(): string {
    const tail = this.guard(this.neverSay.push(this.sentAt.push(this.restorer.push(this.note.finish()))));
    const flushed = this.guard(this.neverSay.push(this.sentAt.push(this.restorer.flush()) + this.sentAt.finish()) + this.neverSay.finish())
      + (this.replyGuard?.finish() ?? '');
    return tail + flushed;
  }

  private guard(text: string): string {
    return this.replyGuard ? this.replyGuard.push(text) : text;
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
  model: string;
  stopReason: StopReason;
  /** The last request body sent (shield applied): it holds the whole turn. Kept only in this turn's result, never stored. */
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
  /** Extended: presence announcements dropped, banned words taken out (util/replyGuard.ts). */
  replyGuard?: ReplyGuard;
}): AsyncGenerator<TurnEvent, InferOutcome> {
  const { host, info, tools, toolContext, signal } = options;
  const shield = host.shield;
  const toolsByName = new Map(tools.map(tool => [tool.spec.name, tool]));
  const messages = [...options.request.messages];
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
    const separateFromEarlier = shown.length > 0;
    const filters = new ReplyFilters(shield, options.replyGuard, !separateFromEarlier);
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
    let held = false;
    let recorded: RecordedUsage | null = null;
    try {
      for await (const event of call.run(signal)) {
        if (event.type === 'text') {
          const text = withSeparator(filters.push(event.text));
          if (text) yield { type: 'text', text };
        } else {
          content = event.result.content;
          stopReason = event.result.stopReason;
          model = event.result.model || model;
          tokens = event.result.tokens;
        }
      }
    } catch (error) {
      held = error instanceof AiHeldError;
      throw error;
    } finally {
      // Every call's usage, refused, failed and stopped ones too, with the tokens that came (never shown in the chat).
      // A call the AI hold stopped was never sent.
      if (!held) recorded = await recordModelUsage(host, info, options.request.model, tokens, { purpose: 'chat', turnId: options.turnId });
    }
    if (recorded) {
      usage.push(recorded.call);
      yield { type: 'usage', call: recorded.call };
      if (recorded.problem) yield { type: 'step', step: 'infer', ok: false, ms: 0, detail: recorded.problem };
    }
    const rest = withSeparator(filters.finish());
    if (rest) yield { type: 'text', text: rest };
    shown += segmentShown;
    hiddenRaw += filters.hidden;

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
      } catch (error) {
        results.push({ type: 'tool_result', toolUseId: toolCall.id, content: `The tool failed: ${errorMessage(error)}`, isError: true });
        yield { type: 'tool', name: toolCall.name, status: 'failed', detail: errorMessage(error) };
      }
    }
    messages.push({ role: 'user', content: results });
  }

  return { text: shown, hidden: shield.restore(hiddenRaw), model, stopReason, sent, modelCalls, usage };
}
