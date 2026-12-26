/**
 * A turn, in fixed order. The mode is read from the host on every turn.
 *
 * Standard (the default): Chronicles' own assistant, as it always was: no AI store and no
 * Chronicles at all. The app's prompt (standardSystemPrompt) is sent unchanged with the open chat,
 * no tools; Chronicles' house style on the reply. Nothing is saved.
 *
 * Extended, step by step (each reported as a step event; a step that fails is never skipped silently):
 *  1. conversation — the one picked; else the most recent if its last turn was within 3 hours
 *     (and it wasn't ended); else a new one (created when the turn is saved) (context.ts).
 *  2. load — the user summary (the reply never goes without it when one exists: a summary that
 *     can't be read stops the turn); the conversation's recap and its turns (hash chain and sealed
 *     head checked: a break is reported); for a new or still unrecapped conversation, the previous
 *     conversation's recap, brought up to date first.
 *  3. build — the stable system prompt (cached) and this turn's part; the turns that stand since
 *     the recap, the last 20 of them, as messages.
 *  4. infer — the model with tools (they only read).
 *  5. remember — the memory note applied, where it rests on the person's own words.
 *  6. save — both turns sealed and chained, and the conversation's head sealed; a reply written
 *     again has the replaced reply's memory changes undone only now, once the new one is saved.
 *     A turn cancelled (its AbortSignal) before its reply is saved keeps the person's message
 *     only: the reply was never shown, so it isn't stored, and it makes no memory changes.
 *     Then every RECAP_EVERY_TURNS turns the recap, and a title for a conversation without one.
 * Nothing is ever written to the journal here: that happens only when the person sends /save or /log.
 */
import {
  AI_STORE_FULL, AI_STORE_NOT_ENABLED, findBanned, limitEmojis, rewriteInstruction, scrubBanned,
  type AiConversation, type AiConversationRow, type AiMemoryChange, type AiUserSummary, type AssistantSettings,
} from '@chronicles/shared';
import type { ProviderInfo, SamHost, TurnEvent, TurnInput, TurnResult, TurnStep } from '../contract.js';
import { applyMemoryOperations } from '../memory/applyMemory.js';
import { parseMemoryNote } from '../memory/memoryNote.js';
import { TurnMemories } from '../memory/turnMemories.js';
import { withReactions } from '../prompts/pipelineTexts.js';
import { PII_PLACEHOLDER_NOTE } from '../prompts/safetyTexts.js';
import { namesFor, type Names } from '../prompts/systemPrompt.js';
import {
  AiHeldError, alternating, completeText, ProviderError, RefusalError, sumUsage, type ModelMessage, type ModelRequest, type RecordedUsage,
} from '../providers/index.js';
import { AiStore, SealError, StoreError, type ExchangeTurn, type OpenedConversation, type OpenedTurn, type TurnRecord } from '../store/aiStore.js';
import { titleConversation } from '../summary/conversations.js';
import { RECAP_EVERY_TURNS, recapConversation } from '../summary/recap.js';
import { MAX_TURNS_SHOWN, type Tool, type ToolContext } from '../tools/tools.js';
import { newId } from '../util/ids.js';
import { withoutBanned } from '../util/neverSay.js';
import { ReplyGuard } from '../util/replyGuard.js';
import { errorMessage, matchScore, neutralizeNoteTags } from '../util/text.js';
import { conversationTime, describeWhen, sentAt } from '../util/time.js';
import {
  buildExtendedPrompt, findConversation, loadConversationContext, VERBATIM_TURNS, type ConversationChoice, type ConversationContext,
} from './context.js';
import { inferWithTools, type InferOutcome } from './infer.js';
import { standingOfLast, standingOpened } from './standing.js';
import { withdrawLastExchange, WithdrawIncompleteError } from './withdraw.js';

export { CONTINUE_WITHIN_MS, readAboutThem, VERBATIM_TURNS } from './context.js';

const REPLY_MAX_TOKENS = 16_000;
const MAX_CONVERSATION_MATCHES = 3;

const stepEvent = (step: TurnStep, startedAt: number, ok: boolean, detail?: string): TurnEvent =>
  ({ type: 'step', step, ok, ms: Date.now() - startedAt, ...(detail ? { detail } : {}) });

const textMessage = (role: 'user' | 'assistant', text: string): ModelMessage =>
  ({ role, content: [{ type: 'text', text: neutralizeNoteTags(text) }] });

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Whether the same turn, tried again, could go differently. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof AiHeldError || error instanceof SealError) return false;
  if (error instanceof ProviderError) return error.retryable;
  if (error instanceof StoreError) return error.code !== AI_STORE_FULL && error.code !== AI_STORE_NOT_ENABLED;
  if (error instanceof Error && error.message === AI_STORE_NOT_ENABLED) return false;
  return true;
}

function errorEvent(error: unknown, message = errorMessage(error)): TurnEvent {
  return { type: 'error', message, retryable: isRetryable(error) };
}

/** A reason a turn stops that isn't an error thrown: what the developer panel shows, and what the person is told. */
interface StopReasonShown { detail: string; message: string }

/**
 * The turn stops at this step: the failed step (for the developer panel), then the error the
 * person sees. `reason`: an error thrown, or a reason of the turn's own (never worth trying again).
 */
function* stopAt(step: TurnStep, startedAt: number, reason: unknown, shownAs?: string): Generator<TurnEvent> {
  if (isStopReasonShown(reason)) {
    yield stepEvent(step, startedAt, false, reason.detail);
    yield { type: 'error', message: reason.message, retryable: false };
    return;
  }
  yield stepEvent(step, startedAt, false, errorMessage(reason));
  yield errorEvent(reason, shownAs ? `${shownAs}: ${errorMessage(reason)}` : undefined);
}

function isStopReasonShown(reason: unknown): reason is StopReasonShown {
  return typeof reason === 'object' && reason !== null && !(reason instanceof Error)
    && typeof (reason as StopReasonShown).detail === 'string' && typeof (reason as StopReasonShown).message === 'string';
}

const NO_REPLY_TO_WRITE_AGAIN = 'There is no reply to write again.';

/** The turn's usage: its chat calls added up (TurnResult.usage, and on the stored assistant turn). */
function turnUsage(info: ProviderInfo, outcome: InferOutcome): TurnResult['usage'] {
  return { ...sumUsage(outcome.usage), provider: info.provider, model: info.model };
}

/** Usage of calls made outside the reply (a recap), as events; a failure to record it as a failed step. */
function usageEvents(recorded: RecordedUsage[], step: TurnStep): TurnEvent[] {
  return recorded.flatMap((entry): TurnEvent[] => [
    { type: 'usage', call: entry.call },
    ...(entry.problem ? [{ type: 'step', step, ok: false, ms: 0, detail: entry.problem } as TurnEvent] : []),
  ]);
}

/** Exactly what was sent, as the developer panel and "What was sent" show it (this session only). */
const sentText = (outcome: InferOutcome): string => JSON.stringify(outcome.sent);

/**
 * What the stored assistant turn keeps of the request: its model, the SHA-256 of what was sent and
 * its size. Never the request itself: it holds the system prompt, earlier turns and what tools
 * read (entries among them), which must not outlive an entry hidden or deleted.
 */
async function sentRecord(host: SamHost, outcome: InferOutcome, sent: string): Promise<string> {
  return JSON.stringify({ model: outcome.model, sha256: await host.sha256(sent), characters: sent.length, modelCalls: outcome.modelCalls });
}

/** Whether the shield changes any of these texts (then the model is told about placeholders). */
function shieldChangesAny(host: SamHost, texts: string[]): boolean {
  return texts.some(text => text && host.shield.redact(text) !== text);
}

function replyRequest(info: ProviderInfo, system: { stable: string; turn: string }, messages: ModelMessage[]): ModelRequest {
  return {
    model: info.model,
    // (an empty part is left out: providers refuse an empty text block)
    system: [{ text: system.stable, cacheBreakpoint: true }, { text: system.turn }].filter(part => part.text.trim()),
    messages,
    tools: [],
    maxTokens: REPLY_MAX_TOKENS,
    effort: 'low',
    cacheConversation: true,
    aiUserId: info.aiUserId,
  };
}

/** Runs inference and turns a refusal or failure into the right events. Returns null when the turn must stop. */
async function* inferStep(host: SamHost, options: Parameters<typeof inferWithTools>[0]): AsyncGenerator<TurnEvent, InferOutcome | null> {
  const startedAt = Date.now();
  try {
    const outcome = yield* inferWithTools(options);
    if (outcome.stopReason === 'refusal') {
      await host.reportRefusal();
      yield* stopAt('infer', startedAt, { detail: 'the model declined (safety)', message: new RefusalError().message });
      return null;
    }
    const detail = [`${outcome.model}`, plural(outcome.modelCalls, 'model call')];
    if (outcome.stopReason === 'max_tokens') detail.push('cut short at the length limit');
    yield stepEvent('infer', startedAt, outcome.stopReason !== 'max_tokens', detail.join('; '));
    return outcome;
  } catch (error) {
    yield* stopAt('infer', startedAt, error);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Standard
// ---------------------------------------------------------------------------------------------

async function* standardTurn(host: SamHost, input: TurnInput, info: ProviderInfo): AsyncGenerator<TurnEvent> {
  const buildStarted = Date.now();
  // Standard is Chronicles' own assistant: the app always sends its prompt (AiChat's turnInputFor)
  if (!input.standardSystemPrompt) {
    yield* stopAt('build', buildStarted, {
      detail: 'no standardSystemPrompt: Standard sends the app\'s own prompt',
      message: 'The chat couldn\'t be set up: Chronicles\' assistant prompt is missing.',
    });
    return;
  }
  const chat = [...(input.openChat ?? [])];
  if (input.regenerate) {
    while (chat.length && chat[chat.length - 1].role === 'assistant') chat.pop();
    if (!chat.length) {
      yield* stopAt('build', buildStarted, { detail: 'no message to answer again', message: NO_REPLY_TO_WRITE_AGAIN });
      return;
    }
  } else {
    chat.push({ role: 'person', content: withReactions(input.message, input.reactions) });
  }
  const messages = alternating(chat.map(entry => textMessage(entry.role === 'person' ? 'user' : 'assistant', entry.content)));
  yield* chroniclesAssistantTurn(host, input, info, messages, chat.map(entry => entry.content), input.standardSystemPrompt, buildStarted);
}

/**
 * Standard, as Chronicles' assistant always was: the prompt the app built (chatSystemPrompt), sent unchanged
 * with no tools; the reply held until it is final, then Chronicles' house style (shared/src/ai/chatStyle.ts):
 * one rewrite without the banned phrases it used, then any left removed, and the emoji cap. Shown once.
 * (The chat applied scrubBanned to every reply that still had a banned phrase since the house style came in,
 * commit d028f7c: kept as it was.)
 */
async function* chroniclesAssistantTurn(
  host: SamHost, input: TurnInput, info: ProviderInfo, messages: ModelMessage[], said: string[], prompt: string, buildStarted: number,
): AsyncGenerator<TurnEvent> {
  const system = { stable: prompt, turn: '' };
  if (shieldChangesAny(host, [prompt, ...said])) system.turn = PII_PLACEHOLDER_NOTE;
  yield stepEvent('build', buildStarted, true, `${messages.length} messages; Chronicles' assistant prompt`);
  const turnId = newId();
  const request = replyRequest(info, system, messages);
  // The reply's text is held back (not streamed) so the house style can be applied first
  const inference = inferStep(host, { host, info, request, tools: [], toolContext: { names: namesFor('', undefined), now: host.now(), chronicles: null }, turnId, signal: input.signal });
  let next = await inference.next();
  while (!next.done) {
    if (next.value.type !== 'text') yield next.value;
    next = await inference.next();
  }
  const outcome = next.value;
  if (!outcome) return;
  let reply = outcome.text.trim();
  const found = findBanned(reply);
  if (found.length) {
    const started = Date.now();
    try {
      const rewritten = await completeText(host, info, {
        ...request,
        messages: [...messages, textMessage('assistant', reply), textMessage('user', rewriteInstruction(found))],
      }, { purpose: 'chat', turnId }, input.signal);
      if (rewritten.text.trim()) reply = withoutBanned(rewritten.text.trim());
      yield stepEvent('infer', started, true, `rewritten without: ${found.join(', ')}`);
    } catch (error) {
      if (error instanceof AiHeldError) { yield errorEvent(error); return; }
      yield stepEvent('infer', started, false, `the rewrite failed (the reply is cleaned instead): ${errorMessage(error)}`);
    }
  }
  reply = limitEmojis(findBanned(reply).length ? scrubBanned(reply) : reply);
  if (reply) yield { type: 'text', text: reply };
  const turn: TurnResult = { text: reply, model: outcome.model, sent: sentText(outcome), memoryChanges: [], usage: turnUsage(info, outcome) };
  yield { type: 'done', turn };
}

// ---------------------------------------------------------------------------------------------
// Extended
// ---------------------------------------------------------------------------------------------

/** What every Extended step reads. */
interface ExtendedTurn {
  host: SamHost;
  input: TurnInput;
  info: ProviderInfo;
  names: Names;
  settings: AssistantSettings;
  store: AiStore;
  now: Date;
}

/** What the load step read. */
interface Loaded {
  summary: AiUserSummary | null;
  context: ConversationContext;
}

/** What the build step settled: the request, and what the steps after it need. */
interface Built {
  conversationId: string;
  isNew: boolean;
  /** The turns that stand, sent as messages, oldest first. */
  verbatimTurns: OpenedTurn[];
  /** Writing a reply again: the reply that stands now, which the new one replaces (null when none stands). */
  replacing: OpenedTurn | null;
  /** The recap covers the replaced reply (and is the assistant's): it is cleared when the new reply is saved, to be written again. */
  resetRecap: boolean;
  /** The turn the recap covers through, once the new reply is saved (0 after a reset). */
  recapCovers: number;
  /** The person's messages in this conversation that a memory may rest on, each on its own. */
  personMessages: string[];
  memories: TurnMemories;
  request: ModelRequest;
  /** The tools offered with the request. */
  tools: Tool[];
  toolContext: ToolContext;
}

/** What the save step saved. */
interface Saved {
  /** The last turn's seq. */
  seq: number;
  personTurnId?: string;
  /** The conversation as now saved (its head sealed). */
  conversation: OpenedConversation;
  /** Every turn known, by seq (the recap and title don't read them again). */
  known: Map<number, TurnRecord>;
}

async function* extendedTurn(host: SamHost, input: TurnInput, info: ProviderInfo, names: Names, settings: AssistantSettings): AsyncGenerator<TurnEvent> {
  const turn: ExtendedTurn = { host, input, info, names, settings, store: new AiStore(host), now: host.now() };
  if (input.replacesLast && input.conversationId && !(yield* withdrawStep(turn, input.conversationId))) return;
  const choice = yield* conversationStep(turn);
  if (!choice) return;
  const loaded = yield* loadStep(turn, choice);
  if (!loaded) return;
  const built = yield* buildStep(turn, choice, loaded);
  if (!built) return;
  const assistantTurnId = newId();
  const outcome = yield* inferStep(host, {
    // Presence announcements dropped, banned words out where they stand alone (the owner, 19 December 2026); emojis allowed
    replyGuard: new ReplyGuard(names.companion),
    host, info, request: built.request, tools: built.tools, toolContext: built.toolContext, turnId: assistantTurnId, signal: input.signal,
  });
  if (!outcome) return;
  // Cancelled once the reply was written (the chat moved on): nothing of the reply is kept, so it changes no memory
  const memoryChanges = input.signal?.aborted ? [] : yield* rememberStep(turn, built, outcome);
  const sent = sentText(outcome);
  const saved = yield* saveStep(turn, loaded, built, outcome, sent, memoryChanges, assistantTurnId);
  if (!saved) return;
  const recapped = yield* recapStep(turn, built, saved);
  // The row as saved goes to the title step; after a recap the title step reads it fresh
  yield* titleStep(turn, built.conversationId, recapped, recapped === saved.conversation ? recapped.row : undefined, saved.known);
  const result: TurnResult = {
    conversationId: built.conversationId, ...(saved.personTurnId ? { personTurnId: saved.personTurnId } : {}), assistantTurnId,
    text: outcome.text, model: outcome.model, sent, memoryChanges, usage: turnUsage(info, outcome),
  };
  yield { type: 'done', turn: result };
}

/** "Edit my message": the last exchange is withdrawn first, then the message is answered in its place. Returns false when the turn must stop. */
async function* withdrawStep(turn: ExtendedTurn, conversationId: string): AsyncGenerator<TurnEvent, boolean> {
  const startedAt = Date.now();
  try {
    const withdrawn = await withdrawLastExchange(turn.host, conversationId, turn.store);
    const undone = withdrawn.undone ? `; ${plural(withdrawn.undone, 'memory change')} undone` : '';
    yield stepEvent('conversation', startedAt, true, withdrawn.withdrawn ? `last exchange withdrawn${undone}` : 'nothing to withdraw');
    return true;
  } catch (error) {
    // Withdrawn, with something left undone: reported, and the edited message is answered all the same
    if (error instanceof WithdrawIncompleteError) {
      yield stepEvent('conversation', startedAt, false, error.message);
      return true;
    }
    yield* stopAt('conversation', startedAt, error, 'The last exchange couldn\'t be withdrawn');
    return false;
  }
}

/** 1. Which conversation. */
async function* conversationStep(turn: ExtendedTurn): AsyncGenerator<TurnEvent, ConversationChoice | null> {
  const startedAt = Date.now();
  let choice: ConversationChoice | null;
  try {
    choice = await findConversation(turn.store, turn.input.conversationId, turn.now);
  } catch (error) {
    yield* stopAt('conversation', startedAt, error);
    return null;
  }
  if (!choice) {
    yield* stopAt('conversation', startedAt, { detail: 'the conversation picked is no longer there', message: 'That conversation is no longer there.' });
    return null;
  }
  if (choice.chosen === null && turn.input.regenerate) {
    yield* stopAt('conversation', startedAt, { detail: 'no conversation to write a reply again in', message: NO_REPLY_TO_WRITE_AGAIN });
    return null;
  }
  const how = { new: 'new conversation', picked: 'picked conversation', continuing: 'continuing the recent conversation' }[choice.how];
  yield stepEvent('conversation', startedAt, true, how);
  return choice;
}

/** 2. Load: the user summary, the conversation and its turns, the previous conversation's recap. */
async function* loadStep(turn: ExtendedTurn, choice: ConversationChoice): AsyncGenerator<TurnEvent, Loaded | null> {
  const { host, store, input } = turn;
  const startedAt = Date.now();
  const usage: RecordedUsage[] = [];
  try {
    // Kept from an earlier turn while fresh: it changes once a day (or when edited, which drops it)
    const summary = await store.userSummary({ cached: true });
    const context = await loadConversationContext({
      host, info: turn.info, store, names: turn.names, choice, now: turn.now,
      // Writing a reply again reads every turn: the reply it replaces may be one the recap already covers
      turns: input.regenerate ? 'all' : 'sinceRecap',
      refreshPreviousRecap: true, withoutMemory: input.withoutMemory, onUsage: recorded => usage.push(recorded), signal: input.signal,
    });
    yield* usageEvents(usage, 'load');
    const notes = [summary ? 'user summary' : 'no user summary yet', ...context.notes];
    yield stepEvent('load', startedAt, context.problems.length === 0, [...notes, ...context.problems].join('; '));
    return { summary: summary?.value ?? null, context };
  } catch (error) {
    yield* usageEvents(usage, 'load');
    yield* stopAt('load', startedAt, error);
    return null;
  }
}

/** 3. Build: the turns that stand, the window sent as messages, the system prompt and the tools. */
async function* buildStep(turn: ExtendedTurn, choice: ConversationChoice, loaded: Loaded): AsyncGenerator<TurnEvent, Built | null> {
  const { host, input, store, now, names } = turn;
  const { context } = loaded;
  const startedAt = Date.now();
  const conversation = context.conversation;
  const conversationId = conversation?.row.id ?? newId();
  const covered = conversation?.row.summarizedThroughSeq ?? 0;

  // What stands first (a withdrawn exchange and a replaced reply left out), then the window
  let answering = standingOpened(context.opened);
  let replacing: OpenedTurn | null = null;
  let resetRecap = false;
  let messagesAfter = covered;
  if (input.regenerate) {
    const last = answering[answering.length - 1];
    if (last?.turn.role === 'assistant') replacing = last;
    while (answering.length && answering[answering.length - 1].turn.role === 'assistant') answering = answering.slice(0, -1);
    const lastPerson = [...answering].reverse().find(entry => entry.turn.role === 'person');
    if (!lastPerson) {
      yield* stopAt('build', startedAt, { detail: 'no message to answer again', message: NO_REPLY_TO_WRITE_AGAIN });
      return null;
    }
    if (replacing && conversation && replacing.row.seq <= covered && !conversation.value.editedByPerson) {
      // The recap holds the reply being replaced: it goes, and every turn that stands is read past it
      resetRecap = true;
      messagesAfter = 0;
    } else if (lastPerson.row.seq <= covered) {
      // A recap the person wrote covers the message: the message still goes, as a message
      messagesAfter = lastPerson.row.seq - 1;
    }
  }
  const sinceRecap = answering.filter(entry => entry.row.seq > messagesAfter);
  // The recap stands in for older turns, but the latest still go as they were said (right after a recap
  // there were none, and the reply lost what had just been said); not past a recap the person rewrote
  const recentCovered = conversation?.value.editedByPerson
    ? []
    : answering.filter(entry => entry.row.seq <= messagesAfter).slice(-Math.max(0, VERBATIM_TURNS - sinceRecap.length));
  const verbatimTurns = [...recentCovered, ...sinceRecap.slice(-VERBATIM_TURNS)].slice(-VERBATIM_TURNS);
  const leftOut = sinceRecap.length - Math.min(sinceRecap.length, VERBATIM_TURNS);
  const messages = alternating([
    // Every message headed by when it was sent (a reply that starts with one has it taken off, SentAtFilter)
    ...verbatimTurns.map(entry => textMessage(entry.turn.role === 'person' ? 'user' : 'assistant',
      `${sentAt(new Date(entry.row.createdAt))}${entry.turn.content}`)),
    ...(input.regenerate ? [] : [textMessage('user', `${sentAt(now)}${withReactions(input.message, input.reactions)}`)]),
  ]);
  const verbatimPersonMessages = verbatimTurns.filter(entry => entry.turn.role === 'person').map(entry => entry.turn.content);
  const personMessages = input.regenerate ? verbatimPersonMessages : [...verbatimPersonMessages, input.message];
  const lastMessage = personMessages[personMessages.length - 1] ?? '';

  const memories = new TurnMemories(store, replacing?.turn.memoryChanges ?? []);
  const prompt = await buildExtendedPrompt({
    host, settings: turn.settings, names, now, summary: input.withoutMemory ? null : loaded.summary, memories,
    conversationRecap: resetRecap ? undefined : conversation?.value.summary,
    lastConversation: context.lastConversation, talkedToday: context.talkedToday, lastMessage,
    underWay: covered > 0 || answering.length > (input.regenerate ? 1 : 0),
    saveTargets: input.saveTargets, spoken: input.spoken, touchesRisk: input.touchesRisk, eatingConcern: input.eatingConcern,
  });
  const { system, tools } = prompt;
  if (shieldChangesAny(host, [system.stable, system.turn, input.message, ...verbatimTurns.map(entry => entry.turn.content)])) system.turn += `\n\n${PII_PLACEHOLDER_NOTE}`;
  const request = replyRequest(turn.info, system, messages);

  const notes = [`${plural(messages.length, 'message')}`, `${plural(tools.length, 'tool')}${host.chronicles !== null ? '' : ' (no Chronicles access)'}`];
  // Turns past the recap that don't fit the window are never dropped silently (a recap that keeps failing leaves them uncovered)
  if (leftOut > 0) notes.push(`${plural(leftOut, 'earlier turn')} past the recap not sent (no recap covers ${leftOut === 1 ? 'it' : 'them'} yet)`);
  if (resetRecap) notes.push('the recap held the reply written again: left out, and written again once this reply is saved');
  yield stepEvent('build', startedAt, prompt.problems.length === 0, [...notes, ...prompt.problems].join('; '));

  const toolContext: ToolContext = {
    names, now, chronicles: host.chronicles,
    // Memory switched off for this chat: memory_search and find_conversation have nothing to read
    ...(input.withoutMemory ? {} : {
      memories: () => memories.list(),
      conversations: earlierConversations(store, choice, conversationId, now),
    }),
  };
  return {
    conversationId, isNew: conversation === null, verbatimTurns, replacing, resetRecap, recapCovers: resetRecap ? 0 : covered,
    personMessages, memories, request, tools, toolContext,
  };
}

/**
 * find_conversation's reads, for this turn: each earlier conversation opened at most once (a second
 * search reuses it), and of a conversation's turns only the last ones it shows are opened. One had
 * with memory off isn't found.
 */
function earlierConversations(store: AiStore, choice: ConversationChoice, conversationId: string, now: Date): ToolContext['conversations'] {
  const opened = new Map<string, Promise<OpenedConversation | null>>();
  const open = (row: ConversationChoice['byRecent'][number]) => {
    if (!opened.has(row.id)) opened.set(row.id, store.openConversation(row).then(found => (found.value.memoryOff ? null : found), () => null));
    return opened.get(row.id)!;
  };
  return {
    async search(query) {
      const matches: { id: string; when: string; title: string; recap: string; score: number }[] = [];
      for (const row of choice.byRecent) {
        if (row.id === conversationId) continue;
        // A conversation that doesn't open, or was had with memory off, isn't offered
        const conversation = await open(row);
        if (!conversation) continue;
        const { value } = conversation;
        const score = query.trim() ? matchScore(query, `${value.title} ${value.summary}`) : 1;
        if (score > 0) matches.push({ id: row.id, when: describeWhen(new Date(conversationTime(row)), now), title: value.title, recap: value.summary, score });
      }
      return matches.sort((first, second) => second.score - first.score).slice(0, MAX_CONVERSATION_MATCHES);
    },
    async turns(id, limit = MAX_TURNS_SHOWN) {
      const asked = choice.byRecent.find(row => row.id === id);
      if (!asked || (id !== conversationId && !(await open(asked)))) return null;
      const rows = await store.turnRows(id, 0);
      const byRowId = new Map<string, TurnRecord | null>();
      // From the end, in growing batches, until enough turns stand (a withdraw marker can take out the ones before it)
      for (let count = Math.min(rows.length, limit * 2); ; count = Math.min(rows.length, count * 2)) {
        const last = rows.slice(rows.length - count);
        for (const row of last) {
          if (byRowId.has(row.id)) continue;
          try { byRowId.set(row.id, (await store.openTurn(row)).turn); } catch { byRowId.set(row.id, null); /* left out */ }
        }
        const turns = last.map(row => byRowId.get(row.id)).filter((record): record is TurnRecord => !!record);
        const standing = standingOfLast(turns, count === rows.length);
        if (standing.length >= limit || count === rows.length) {
          return standing.slice(-limit).map(record => ({ role: record.role, content: record.content }));
        }
      }
    },
  };
}

/** 5. Remember: the memory note applied (to the memories as this turn sees them), where it rests on the person's own words. */
async function* rememberStep(turn: ExtendedTurn, built: Built, outcome: InferOutcome): AsyncGenerator<TurnEvent, AiMemoryChange[]> {
  const startedAt = Date.now();
  // Memory switched off for this chat: whatever the note says, nothing is remembered
  if (turn.input.withoutMemory) {
    yield stepEvent('remember', startedAt, true, 'memory is off for this chat');
    return [];
  }
  const operations = parseMemoryNote(outcome.hidden);
  if (!operations.length) {
    yield stepEvent('remember', startedAt, true, outcome.hidden.trim() ? 'no memory changes' : 'no memory note');
    return [];
  }
  try {
    const applied = await applyMemoryOperations({
      store: turn.store, memories: await built.memories.view(), operations, personMessages: built.personMessages, conversationId: built.conversationId,
    });
    const notes = [plural(applied.changes.length, 'memory change')];
    if (applied.declined.length) notes.push(`not applied: ${applied.declined.join('; ')}`);
    yield stepEvent('remember', startedAt, !applied.declined.some(reason => reason.includes('failed (')), notes.join('; '));
    return applied.changes;
  } catch (error) {
    yield stepEvent('remember', startedAt, false, errorMessage(error));
    return [];
  }
}

/**
 * 6. Save: both turns sealed and chained, and the conversation's head sealed with it. A reply
 * written again: the reply it replaces has its memory changes undone now, once the new one is
 * saved. Nothing of a reply that couldn't be saved stays: its memory changes go back. A turn
 * cancelled before its reply is saved (its AbortSignal: the chat moved on, so the reply was never
 * shown) keeps the person's message, with the head sealed after it, and not the reply: the step
 * is reported as stopped and the turn ends without `done`.
 */
async function* saveStep(
  turn: ExtendedTurn, loaded: Loaded, built: Built, outcome: InferOutcome, sent: string, memoryChanges: AiMemoryChange[], assistantTurnId: string,
): AsyncGenerator<TurnEvent, Saved | null> {
  const { host, store, input, now } = turn;
  const startedAt = Date.now();
  const { context } = loaded;
  const known = new Map<number, TurnRecord>(context.opened.map(entry => [entry.row.seq, entry.turn]));
  const lastRow = context.rows[context.rows.length - 1];
  let seq = lastRow?.seq ?? 0;
  let previousCiphertext: string | null = lastRow?.ciphertext ?? null;
  let conversation = context.conversation;
  let personTurnId: string | undefined;
  const cancelled = () => input.signal?.aborted === true;
  // Once memory was off for some of it, the conversation stays marked (recaps and edits keep the mark)
  const marked = (value: AiConversation): AiConversation => (input.withoutMemory ? { ...value, memoryOff: true } : value);
  let replySaved = false;
  let headProblem: unknown = null;
  try {
    if (!conversation) {
      conversation = await store.putConversation(built.conversationId, 1, marked({ title: '', app: host.app, summary: '', editedByPerson: false }), {
        startedAt: now.toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null,
      });
    }
    const personTurn = input.regenerate ? null : { role: 'person' as const, content: input.message, memoryChanges: [] };
    if (personTurn) personTurnId = newId();
    if (cancelled()) {
      // Cancelled before the reply: the person's message alone, as its own request
      if (personTurn && personTurnId) {
        seq++;
        previousCiphertext = await store.appendTurn(built.conversationId, personTurnId, seq, personTurn, previousCiphertext);
        known.set(seq, { ...personTurn, previousTurnHash: '' });
      }
    } else {
      // The message, the reply and the conversation's head in one request (each request costs database operations)
      const assistantTurn = {
        role: 'assistant' as const, content: outcome.text, model: outcome.model, memoryChanges, usage: turnUsage(turn.info, outcome),
        sent: await sentRecord(host, outcome, sent),
      };
      const turns: ExchangeTurn[] = [];
      if (personTurn && personTurnId) turns.push({ id: personTurnId, seq: seq + 1, turn: personTurn });
      turns.push({ id: assistantTurnId, seq: seq + turns.length + 1, turn: assistantTurn });
      // A recap that held the replaced reply is cleared, to be written again
      const exchange = built.resetRecap
        ? await store.saveExchange(conversation, turns, previousCiphertext, marked({ ...conversation.value, summary: '' }), { summarizedThroughSeq: 0, summaryUpdatedAt: null })
        : await store.saveExchange(conversation, turns, previousCiphertext, marked(conversation.value));
      for (const { turn: saved } of turns) known.set(++seq, { ...saved, previousTurnHash: '' });
      previousCiphertext = exchange.ciphertexts[exchange.ciphertexts.length - 1];
      replySaved = true;
      if (exchange.conversation) conversation = exchange.conversation;
      else headProblem = exchange.conversationError ?? new Error('the conversation wasn\'t saved');
    }
  } catch (error) {
    // Nothing of this reply stays half-kept: its memory changes go back (the reply it would have replaced keeps its own)
    await built.memories.undoWritten(memoryChanges).catch(() => 0);
    yield* stopAt('save', startedAt, error, 'The reply couldn\'t be saved');
    return null;
  }

  if (!replySaved) {
    // Cancelled before the reply was saved: the person's message stays (its head sealed), the reply and its memory changes don't
    await built.memories.undoWritten(memoryChanges).catch(() => 0);
    const kept = personTurnId && previousCiphertext ? `their message kept as turn ${seq}` : 'nothing kept';
    let headNote = '';
    if (personTurnId && previousCiphertext) {
      try {
        await store.updateConversation(conversation, marked(conversation.value), {}, await store.headOf(seq, previousCiphertext));
      } catch (error) {
        headNote = `; the conversation's head couldn't be sealed: ${errorMessage(error)}`;
      }
    }
    yield stepEvent('save', startedAt, false, `the turn was cancelled before its reply was saved: the reply isn't kept; ${kept}${headNote}`);
    return null;
  }

  const notes = [`turns saved through ${seq}`];
  const problems: string[] = [];
  // The conversation's head, sealed with the turns (and a recap that held the replaced reply cleared, to be written again)
  if (headProblem !== null) {
    problems.push(`the conversation's head couldn't be sealed${built.resetRecap ? ' (and the recap holding the replaced reply wasn\'t cleared)' : ''}: ${errorMessage(headProblem)}`);
  }
  if (built.replacing) {
    const replaced = built.replacing.turn.memoryChanges.length;
    try {
      const undone = await built.memories.undoReplaced(memoryChanges);
      if (replaced) notes.push(`undid ${undone} of ${plural(replaced, 'earlier change')}`);
    } catch (error) {
      problems.push(`the replaced reply's memory changes couldn't be undone: ${errorMessage(error)}`);
    }
  }
  yield stepEvent('save', startedAt, problems.length === 0, [...notes, ...problems].join('; '));
  return { seq, ...(personTurnId ? { personTurnId } : {}), conversation, known };
}

/** The recap, every RECAP_EVERY_TURNS turns. Answers the conversation as now saved. */
async function* recapStep(turn: ExtendedTurn, built: Built, saved: Saved): AsyncGenerator<TurnEvent, OpenedConversation> {
  if (saved.seq - built.recapCovers < RECAP_EVERY_TURNS) return saved.conversation;
  const startedAt = Date.now();
  const usage: RecordedUsage[] = [];
  const current: OpenedConversation = { ...saved.conversation, row: { ...saved.conversation.row, lastTurnAt: saved.conversation.row.lastTurnAt ?? turn.now.toISOString() } };
  try {
    const recap = await recapConversation({
      host: turn.host, info: turn.info, store: turn.store, names: turn.names, conversation: current, known: saved.known,
      onUsage: recorded => usage.push(recorded), signal: turn.input.signal,
    });
    yield* usageEvents(usage, 'recap');
    yield stepEvent('recap', startedAt, true, recap.detail);
    return recap.conversation;
  } catch (error) {
    yield* usageEvents(usage, 'recap');
    yield stepEvent('recap', startedAt, false, errorMessage(error));
    return saved.conversation;
  }
}

/** A title as soon as there is an exchange, so no saved conversation waits for the daily run without one. */
async function* titleStep(
  turn: ExtendedTurn, conversationId: string, conversation: OpenedConversation, row: AiConversationRow | undefined, known: Map<number, TurnRecord>,
): AsyncGenerator<TurnEvent> {
  if (conversation.value.title.trim()) return;
  const startedAt = Date.now();
  const usage: RecordedUsage[] = [];
  try {
    const title = await titleConversation({
      host: turn.host, info: turn.info, store: turn.store, names: turn.names, conversationId, ...(row ? { row } : {}), known,
      onUsage: recorded => usage.push(recorded), signal: turn.input.signal,
    });
    yield* usageEvents(usage, 'title');
    yield stepEvent('title', startedAt, true, title ? `titled "${title}"` : 'already titled');
  } catch (error) {
    yield* usageEvents(usage, 'title');
    yield stepEvent('title', startedAt, false, `${errorMessage(error)}; the daily run tries again`);
  }
}

// ---------------------------------------------------------------------------------------------

export async function* runTurn(host: SamHost, input: TurnInput): AsyncGenerator<TurnEvent> {
  try {
    const hold = await host.aiHold();
    if (hold) {
      yield { type: 'error', message: hold, retryable: false };
      return;
    }
    // Read on every turn, never kept between calls
    const settings = await host.assistant();
    const info = await host.provider();
    if (settings.mode === 'extended') {
      const names = namesFor(settings.name, (await host.personName()) ?? undefined);
      yield* extendedTurn(host, input, info, names, settings);
    } else {
      yield* standardTurn(host, input, info);
    }
  } catch (error) {
    yield errorEvent(error);
  }
}
