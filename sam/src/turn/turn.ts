/**
 * A turn, in fixed order. The mode is read from the host on every turn.
 *
 * Standard (the default): no AI store and no Chronicles at all. Build (core identity, voice, the
 * plain "no memory, no access" note) → infer (the open chat as context; only express and react)
 * → done. Nothing is saved.
 *
 * Extended:
 *  1. conversation — the one picked; else the most recent if its last turn was within 3 hours
 *     (and it wasn't ended); else a new one (created when the turn is saved).
 *  2. load — the user summary (the reply never goes without it when one exists: a summary that
 *     can't be read stops the turn); the conversation's recap and its turns after
 *     summarizedThroughSeq (hash chain checked: a break is reported); for a new or still
 *     unrecapped conversation, the previous conversation's recap, brought up to date first.
 *  3. build — the stable system prompt (cached) and this turn's part; the last 20 turns as messages.
 *  4. infer — the model with tools; proposals come out as events.
 *  5. remember — a regenerated reply's memory changes undone; the memory note applied.
 *  6. save — both turns sealed and chained; every RECAP_EVERY_TURNS turns, the recap.
 */
import { findBanned, limitEmojis, rewriteInstruction, scrubBanned } from '@chronicles/shared';
import { withoutBanned } from '../util/neverSay.js';
import { ReplyGuard } from '../util/replyGuard.js';
import { aboutThemFrom, isAboutThemEmpty, type AboutThem, type AiTurnRow, type AssistantSettings } from '@chronicles/shared';
import type { ApprovalOutcome, ProviderInfo, SamHost, TurnEvent, TurnInput, TurnResult, TurnStep, WriteProposal } from '../contract.js';
import { applyMemoryOperations, revertMemoryChanges } from '../memory/applyMemory.js';
import { parseMemoryNote } from '../memory/memoryNote.js';
import {
  completeText,
  AiHeldError, alternating, ProviderError, RefusalError, sumUsage, type ModelMessage, type ModelRequest, type RecordedUsage,
} from '../providers/index.js';
import { APPROVAL_DECLINED, APPROVAL_FAILED, APPROVAL_SAVED, withReactions } from '../prompts/pipelineTexts.js';
import { withdrawLastExchange } from './withdraw.js';
import { PII_PLACEHOLDER_NOTE } from '../prompts/safetyTexts.js';
import { namesFor, ratherNotSubjects, stableSystemPrompt, turnSystemPrompt, type Names } from '../prompts/systemPrompt.js';
import { AiStore, type OpenedConversation, type OpenedTurn, type TurnRecord } from '../store/aiStore.js';
import { RECAP_EVERY_TURNS, recapConversation, standingTurns } from '../summary/recap.js';
import { titleConversation } from '../summary/conversations.js';
import { toolsFor, type ToolContext } from '../tools/tools.js';
import { newId } from '../util/ids.js';
import { errorMessage, matchScore, neutralizeNoteTags } from '../util/text.js';
import { conversationTime, describeWhen, localDayKey, longDate } from '../util/time.js';
import { givesLittle } from '../prompts/respondTexts.js';
import { inferWithTools, type InferOutcome } from './infer.js';

/** A conversation continues when its last turn was this recent. */
export const CONTINUE_WITHIN_MS = 3 * 60 * 60 * 1000;
/** Turns sent verbatim; older ones are covered by the recap. */
export const VERBATIM_TURNS = 20;
const REPLY_MAX_TOKENS = 16_000;
const SENT_MAX_LENGTH = 400_000;
const MAX_CONVERSATION_MATCHES = 3;

const stepEvent = (step: TurnStep, startedAt: number, ok: boolean, detail?: string): TurnEvent =>
  ({ type: 'step', step, ok, ms: Date.now() - startedAt, ...(detail ? { detail } : {}) });

const textMessage = (role: 'user' | 'assistant', text: string): ModelMessage =>
  ({ role, content: [{ type: 'text', text: neutralizeNoteTags(text) }] });

function errorEvent(error: unknown): TurnEvent {
  if (error instanceof AiHeldError) return { type: 'error', message: error.message, retryable: false };
  if (error instanceof ProviderError) return { type: 'error', message: error.message, retryable: error.retryable };
  return { type: 'error', message: errorMessage(error), retryable: true };
}

const timeOf = (row: { endedAt?: string | null; lastTurnAt: string | null; startedAt: string }): number => new Date(conversationTime(row)).getTime();

function sentText(body: Record<string, unknown>): string {
  const text = JSON.stringify(body);
  return text.length > SENT_MAX_LENGTH ? text.slice(0, SENT_MAX_LENGTH) : text;
}

/** Whether the shield changes any of these texts (then the model is told about placeholders). */
function shieldChangesAny(host: SamHost, texts: string[]): boolean {
  return texts.some(text => text && host.shield.redact(text) !== text);
}

function approvalLines(approvals: ApprovalOutcome[] | undefined, proposals: WriteProposal[]): string[] {
  if (!approvals?.length) return [];
  return approvals.map(approval => {
    const proposal = proposals.find(candidate => candidate.id === approval.proposalId);
    const what = proposal ? `${proposal.kind} to ${proposal.topic} ("${proposal.preview}")` : `proposal ${approval.proposalId}`;
    const outcome = !approval.approved ? APPROVAL_DECLINED : approval.result === 'failed' ? APPROVAL_FAILED : APPROVAL_SAVED;
    return `${what}: ${outcome}`;
  });
}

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
      yield stepEvent('infer', startedAt, false, 'the model declined (safety)');
      yield { type: 'error', message: new RefusalError().message, retryable: false };
      return null;
    }
    const detail = [`${outcome.model}`, `${outcome.modelCalls} model call${outcome.modelCalls === 1 ? '' : 's'}`];
    if (outcome.stopReason === 'max_tokens') detail.push('cut short at the length limit');
    yield stepEvent('infer', startedAt, outcome.stopReason !== 'max_tokens', detail.join('; '));
    return outcome;
  } catch (error) {
    yield stepEvent('infer', startedAt, false, errorMessage(error));
    yield errorEvent(error);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Standard
// ---------------------------------------------------------------------------------------------

async function* standardTurn(host: SamHost, input: TurnInput, info: ProviderInfo, names: Names, settings: AssistantSettings): AsyncGenerator<TurnEvent> {
  const buildStarted = Date.now();
  const chat = [...(input.openChat ?? [])];
  if (input.regenerate) {
    while (chat.length && chat[chat.length - 1].role === 'assistant') chat.pop();
    if (!chat.length) {
      yield stepEvent('build', buildStarted, false, 'no message to answer again');
      yield { type: 'error', message: 'There is no reply to write again.', retryable: false };
      return;
    }
  } else {
    chat.push({ role: 'person', content: withReactions(input.message, input.reactions) });
  }
  const messages = alternating(chat.map(entry => textMessage(entry.role === 'person' ? 'user' : 'assistant', entry.content)));
  const now = host.now();
  // Chronicles' own assistant, as it always was: its prompt as the app built it, no tools, its house style on the reply
  if (input.standardSystemPrompt) {
    yield* chroniclesAssistantTurn(host, input, info, messages, chat.map(entry => entry.content), input.standardSystemPrompt, buildStarted);
    return;
  }
  const system = {
    stable: stableSystemPrompt({
      names, mode: 'standard', chatNotes: await host.chatNotes(), chroniclesTools: false, summary: null,
      voice: { voiceStyle: settings.voiceStyle, spoken: input.spoken },
    }),
    turn: turnSystemPrompt({ names, now, touchesRisk: input.touchesRisk, eatingConcern: input.eatingConcern }),
  };
  if (shieldChangesAny(host, [system.stable, system.turn, ...chat.map(entry => entry.content)])) system.turn += `\n\n${PII_PLACEHOLDER_NOTE}`;
  const tools = toolsFor({ mode: 'standard', chronicles: false });
  yield stepEvent('build', buildStarted, true, `${messages.length} messages; standard`);

  const outcome = yield* inferStep(host, {
    host, info, request: replyRequest(info, system, messages), tools, toolContext: { names, now, chronicles: null },
    // Nothing is stored in Standard: the id only groups this turn's calls in the usage records
    turnId: newId(), signal: input.signal,
  });
  if (!outcome) return;
  const turn: TurnResult = {
    text: outcome.text, model: outcome.model, sent: sentText(outcome.sent), memoryChanges: [], proposals: [], usage: turnUsage(info, outcome),
  };
  yield { type: 'done', turn };
}

// ---------------------------------------------------------------------------------------------
// Extended
// ---------------------------------------------------------------------------------------------

async function* extendedTurn(host: SamHost, input: TurnInput, info: ProviderInfo, names: Names, settings: AssistantSettings): AsyncGenerator<TurnEvent> {
  const store = new AiStore(host);
  const now = host.now();

  // "Edit my message": the last exchange is withdrawn first, then this message is answered in its place
  if (input.replacesLast && input.conversationId) {
    const started = Date.now();
    try {
      const withdrawn = await withdrawLastExchange(host, input.conversationId, store);
      yield stepEvent('conversation', started, true, withdrawn.withdrawn ? `last exchange withdrawn${withdrawn.undone ? `; ${withdrawn.undone} memory change${withdrawn.undone === 1 ? '' : 's'} undone` : ''}` : 'nothing to withdraw');
    } catch (error) {
      yield stepEvent('conversation', started, false, `the last exchange couldn't be withdrawn: ${errorMessage(error)}`);
      yield errorEvent(error);
      return;
    }
  }

  // 1. Which conversation
  let stepStarted = Date.now();
  let rows;
  try {
    rows = await store.conversationRows();
  } catch (error) {
    yield stepEvent('conversation', stepStarted, false, errorMessage(error));
    yield errorEvent(error);
    return;
  }
  const byRecent = [...rows].sort((first, second) => timeOf(second) - timeOf(first));
  let chosenRow = null as (typeof rows)[number] | null;
  if (input.conversationId) {
    chosenRow = rows.find(row => row.id === input.conversationId) ?? null;
    if (!chosenRow) {
      yield stepEvent('conversation', stepStarted, false, 'the conversation picked is no longer there');
      yield { type: 'error', message: 'That conversation is no longer there.', retryable: false };
      return;
    }
  } else {
    const latest = byRecent[0];
    if (latest && !latest.endedAt && now.getTime() - timeOf(latest) <= CONTINUE_WITHIN_MS) chosenRow = latest;
  }
  const isNew = chosenRow === null;
  if (isNew && input.regenerate) {
    yield stepEvent('conversation', stepStarted, false, 'no conversation to write a reply again in');
    yield { type: 'error', message: 'There is no reply to write again.', retryable: false };
    return;
  }
  const conversationId = chosenRow?.id ?? newId();
  const previousRow = isNew
    ? byRecent[0] ?? null
    : byRecent.find(row => row.id !== conversationId && row.startedAt < chosenRow!.startedAt) ?? null;
  yield stepEvent('conversation', stepStarted, true, isNew ? 'new conversation' : input.conversationId ? 'picked conversation' : 'continuing the recent conversation');

  // 2. Load
  stepStarted = Date.now();
  const loadNotes: string[] = [];
  const loadProblems: string[] = [];
  let summary;
  let conversation: OpenedConversation | null = null;
  const opened: OpenedTurn[] = [];
  let loadedRows: AiTurnRow[] = [];
  try {
    summary = await store.userSummary();
    loadNotes.push(summary ? 'user summary' : 'no user summary yet');
    if (chosenRow) {
      conversation = await store.openConversation(chosenRow);
      const covered = chosenRow.summarizedThroughSeq;
      // From the last turn the recap covers (the chain's anchor), so every turn after it can be checked
      loadedRows = await store.turnRows(conversationId, Math.max(0, covered - 1));
      const records = new Map<string, TurnRecord>();
      for (const row of loadedRows) {
        try {
          const turn = await store.openTurn(row);
          opened.push(turn);
          records.set(row.id, turn.turn);
        } catch (error) {
          loadProblems.push(errorMessage(error));
        }
      }
      const chain = await store.verifyChain(loadedRows, records, covered > 0 ? covered : 1);
      if (!chain.ok) loadProblems.push(`turn chain broken: ${chain.problem}`);
      loadNotes.push(`${opened.filter(turn => turn.row.seq > covered).length} turns since the recap${conversation.value.summary ? ' + recap' : ''}`);
    }
  } catch (error) {
    yield stepEvent('load', stepStarted, false, errorMessage(error));
    yield errorEvent(error);
    return;
  }
  let lastConversation: { recap: string; when: string } | null = null;
  const loadUsage: RecordedUsage[] = [];
  const young = isNew || (conversation !== null && conversation.row.summarizedThroughSeq === 0);
  if (previousRow && young) {
    try {
      const previous = await store.openConversation(previousRow);
      let recap = previous.value.summary;
      const stale = previousRow.lastTurnAt !== null
        && (previousRow.summaryUpdatedAt === null || new Date(previousRow.lastTurnAt).getTime() > new Date(previousRow.summaryUpdatedAt).getTime());
      if (stale && !previous.value.editedByPerson) {
        try {
          recap = (await recapConversation({ host, info, store, names, conversation: previous, onUsage: recorded => loadUsage.push(recorded), signal: input.signal })).recap;
          loadNotes.push('previous conversation recapped now');
        } catch (error) {
          if (error instanceof AiHeldError) throw error;
          loadProblems.push(`previous conversation's recap not brought up to date: ${errorMessage(error)}`);
        }
      }
      if (recap.trim()) {
        lastConversation = { recap, when: describeWhen(new Date(conversationTime(previousRow)), now) };
        loadNotes.push('previous conversation\'s recap');
      }
    } catch (error) {
      if (error instanceof AiHeldError) {
        yield* usageEvents(loadUsage, 'load');
        yield stepEvent('load', stepStarted, false, error.message);
        yield errorEvent(error);
        return;
      }
      loadProblems.push(`previous conversation couldn't be read: ${errorMessage(error)}`);
    }
  }
  // A new conversation after one earlier today: not a first hello
  const talkedToday = isNew && previousRow && localDayKey(new Date(conversationTime(previousRow))) === localDayKey(now)
    ? (lastConversation ? 'withRecap' as const : 'withoutRecap' as const)
    : undefined;
  yield* usageEvents(loadUsage, 'load');
  yield stepEvent('load', stepStarted, loadProblems.length === 0, [...loadNotes, ...loadProblems].join('; '));

  // 3. Build
  stepStarted = Date.now();
  const covered = conversation?.row.summarizedThroughSeq ?? 0;
  let recentTurns = opened.filter(turn => turn.row.seq > covered).slice(-VERBATIM_TURNS);
  let undo: TurnRecord | null = null;
  if (input.regenerate) {
    const lastTurn = opened[opened.length - 1]?.turn;
    if (lastTurn?.role === 'assistant') undo = lastTurn;
    while (recentTurns.length && recentTurns[recentTurns.length - 1].turn.role === 'assistant') recentTurns = recentTurns.slice(0, -1);
    if (!recentTurns.length) {
      yield stepEvent('build', stepStarted, false, 'no message to answer again');
      yield { type: 'error', message: 'There is no reply to write again.', retryable: false };
      return;
    }
  }
  const standing = standingTurns(recentTurns.map(turn => turn.turn));
  const messages = alternating([
    ...standing.map(turn => textMessage(turn.role === 'person' ? 'user' : 'assistant', turn.content)),
    ...(input.regenerate ? [] : [textMessage('user', withReactions(input.message, input.reactions))]),
  ]);
  const earlierProposals = [...opened].reverse().find(turn => turn.turn.proposals?.length)?.turn.proposals ?? [];
  const chroniclesTools = host.chronicles !== null;
  const aboutYou = await readAboutThem(host);
  // The memories are read once a turn: the subjects they turned down go in the prompt, and memory_search reads the same list
  const memoriesCache: ReturnType<AiStore['memories']> = store.memories();
  let ratherNot: string[] = [];
  let ratherNotProblem: string | undefined;
  try { ratherNot = ratherNotSubjects((await memoriesCache).memories); } catch (error) { ratherNotProblem = `the memories couldn't be read (${errorMessage(error)})`; }
  const system = {
    stable: stableSystemPrompt({ saveTargets: input.saveTargets, today: now,
      names, mode: 'extended', chatNotes: await host.chatNotes(), chroniclesTools, summary: summary?.value ?? null,
      voice: { voiceStyle: settings.voiceStyle, spoken: input.spoken }, aboutYou: aboutYou.about, ratherNot,
    }),
    turn: turnSystemPrompt({
      names, now, voiceStyle: settings.voiceStyle,
      lastConversation,
      conversationRecap: conversation?.value.summary,
      approvals: approvalLines(input.approvals, earlierProposals),
      touchesRisk: input.touchesRisk, eatingConcern: input.eatingConcern,
      // How to respond, this turn: the date, earlier today, and who leads (the message, or the last one when writing again)
      respond: { today: longDate(now), talkedToday, lastWord: givesLittle(lastPersonText(input, standing)) ? 'lead' : 'keepGoing' },
    }),
  };
  if (shieldChangesAny(host, [system.stable, system.turn, input.message, ...standing.map(turn => turn.content)])) system.turn += `\n\n${PII_PLACEHOLDER_NOTE}`;
  const tools = toolsFor({ mode: 'extended', chronicles: chroniclesTools });
  yield stepEvent('build', stepStarted, aboutYou.problem === undefined && ratherNotProblem === undefined,
    `${messages.length} messages; ${tools.length} tools${chroniclesTools ? '' : ' (no Chronicles access)'}${aboutYou.problem ? `; ${aboutYou.problem}` : ''}${ratherNotProblem ? `; ${ratherNotProblem}` : ''}`);

  // 4. Infer
  const toolContext: ToolContext = {
    names, now, chronicles: host.chronicles,
    memories: async () => (await memoriesCache).memories,
    conversations: {
      async search(query) {
        const matches: { id: string; when: string; title: string; recap: string; score: number }[] = [];
        for (const row of byRecent) {
          if (row.id === conversationId) continue;
          try {
            const { value } = await store.openConversation(row);
            const score = query.trim() ? matchScore(query, `${value.title} ${value.summary}`) : 1;
            if (score > 0) matches.push({ id: row.id, when: describeWhen(new Date(conversationTime(row)), now), title: value.title, recap: value.summary, score });
          } catch { /* a conversation that doesn't open isn't offered */ }
        }
        return matches.sort((first, second) => second.score - first.score).slice(0, MAX_CONVERSATION_MATCHES);
      },
      async turns(id) {
        if (!rows.some(row => row.id === id)) return null;
        const turnRows = await store.turnRows(id, 0);
        const turns: { role: 'person' | 'assistant'; content: string }[] = [];
        for (const row of turnRows) {
          try { turns.push((await store.openTurn(row)).turn); } catch { /* left out */ }
        }
        return standingTurns(turns).map(turn => ({ role: turn.role, content: turn.content }));
      },
    },
  };
  const assistantTurnId = newId();
  const replyGuard = new ReplyGuard(names.companion);
  const outcome = yield* inferStep(host, {
    // Presence announcements dropped, banned words out, one emoji at most (the owner, 19 December 2026)
    replyGuard,
    host, info, request: replyRequest(info, system, messages), tools, toolContext, turnId: assistantTurnId, signal: input.signal,
  });
  if (!outcome) return;
  const usage = turnUsage(info, outcome);

  // 5. Remember
  stepStarted = Date.now();
  const rememberNotes: string[] = [];
  let rememberOk = true;
  let memoryChanges: TurnRecord['memoryChanges'] = [];
  try {
    if (undo?.memoryChanges.length) {
      const undone = await revertMemoryChanges(store, undo.memoryChanges);
      rememberNotes.push(`undid ${undone} of ${undo.memoryChanges.length} earlier change${undo.memoryChanges.length === 1 ? '' : 's'}`);
    }
    const operations = parseMemoryNote(outcome.hidden);
    if (operations.length) {
      const personWords = [...standing.filter(turn => turn.role === 'person').map(turn => turn.content), ...(input.regenerate ? [] : [input.message])].join('\n');
      const { memories } = await store.memories();
      const applied = await applyMemoryOperations({ store, memories, operations, personWords, conversationId });
      memoryChanges = applied.changes;
      rememberNotes.push(`${applied.changes.length} memory change${applied.changes.length === 1 ? '' : 's'}`);
      if (applied.declined.length) rememberNotes.push(`not applied: ${applied.declined.join('; ')}`);
      if (applied.declined.some(reason => reason.includes('failed ('))) rememberOk = false;
    } else {
      rememberNotes.push(outcome.hidden.includes('<<memory>>') ? 'no memory changes' : 'no memory note');
    }
  } catch (error) {
    rememberOk = false;
    rememberNotes.push(errorMessage(error));
  }
  yield stepEvent('remember', stepStarted, rememberOk, rememberNotes.join('; '));

  // 6. Save
  stepStarted = Date.now();
  const sent = sentText(outcome.sent);
  const lastRow = loadedRows[loadedRows.length - 1];
  let seq = lastRow?.seq ?? 0;
  let previousCiphertext: string | null = lastRow?.ciphertext ?? null;
  const known = new Map<number, TurnRecord>(opened.map(turn => [turn.row.seq, turn.turn]));
  let personTurnId: string | undefined;
  try {
    if (isNew) {
      await store.putConversation(conversationId, 1, { title: '', app: host.app, summary: '', editedByPerson: false }, {
        startedAt: now.toISOString(), endedAt: null, summarizedThroughSeq: 0, summaryUpdatedAt: null,
      });
    }
    if (!input.regenerate) {
      personTurnId = newId();
      seq++;
      const personTurn = { role: 'person' as const, content: input.message, memoryChanges: [] };
      previousCiphertext = await store.appendTurn(conversationId, personTurnId, seq, personTurn, previousCiphertext);
      known.set(seq, { ...personTurn, previousTurnHash: '' });
    }
    seq++;
    const assistantTurn = {
      role: 'assistant' as const, content: outcome.text, model: outcome.model, memoryChanges, usage, sent,
      ...(outcome.proposals.length ? { proposals: outcome.proposals } : {}),
    };
    await store.appendTurn(conversationId, assistantTurnId, seq, assistantTurn, previousCiphertext);
    known.set(seq, { ...assistantTurn, previousTurnHash: '' });
  } catch (error) {
    // Nothing of this reply stays half-kept: its memory changes go back
    if (memoryChanges.length) await revertMemoryChanges(store, memoryChanges).catch(() => 0);
    yield stepEvent('save', stepStarted, false, errorMessage(error));
    yield { type: 'error', message: `The reply couldn't be saved: ${errorMessage(error)}`, retryable: true };
    return;
  }
  yield stepEvent('save', stepStarted, true, `turns saved through ${seq}`);

  // The recap, every RECAP_EVERY_TURNS turns
  if (seq - covered >= RECAP_EVERY_TURNS) {
    stepStarted = Date.now();
    const baseRow = conversation?.row ?? {
      id: conversationId, ciphertext: null, iv: null, version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(),
      startedAt: now.toISOString(), endedAt: null, lastTurnAt: now.toISOString(), summarizedThroughSeq: 0, summaryUpdatedAt: null,
    };
    const current: OpenedConversation = {
      row: { ...baseRow, lastTurnAt: now.toISOString() },
      value: conversation?.value ?? { title: '', app: host.app, summary: '', editedByPerson: false },
    };
    const recapUsage: RecordedUsage[] = [];
    try {
      const recap = await recapConversation({ host, info, store, names, conversation: current, known, onUsage: recorded => recapUsage.push(recorded), signal: input.signal });
      yield* usageEvents(recapUsage, 'recap');
      yield stepEvent('recap', stepStarted, true, recap.detail);
    } catch (error) {
      yield* usageEvents(recapUsage, 'recap');
      yield stepEvent('recap', stepStarted, false, errorMessage(error));
    }
  }

  // A title as soon as there is an exchange, so no saved conversation waits for the daily run without one
  if (!conversation?.value.title.trim()) {
    stepStarted = Date.now();
    const titleUsage: RecordedUsage[] = [];
    try {
      const title = await titleConversation({ host, info, store, names, conversationId, known, onUsage: recorded => titleUsage.push(recorded), signal: input.signal });
      yield* usageEvents(titleUsage, 'recap');
      yield stepEvent('title', stepStarted, true, title ? `titled "${title}"` : 'already titled');
    } catch (error) {
      yield* usageEvents(titleUsage, 'recap');
      yield stepEvent('title', stepStarted, false, `${errorMessage(error)}; the daily run tries again`);
    }
  }

  const turn: TurnResult = {
    conversationId, ...(personTurnId ? { personTurnId } : {}), assistantTurnId,
    text: outcome.text, model: outcome.model, sent, memoryChanges, proposals: outcome.proposals, usage,
  };
  yield { type: 'done', turn };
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
    const names = namesFor(settings.name, (await host.personName()) ?? undefined);
    if (settings.mode === 'extended') yield* extendedTurn(host, input, info, names, settings);
    else yield* standardTurn(host, input, info, names, settings);
  } catch (error) {
    yield errorEvent(error);
  }
}

/** "What {companion} knows about you" (the questionnaire), for the Extended prompt; one that can't be read is left out and reported. */
export async function readAboutThem(host: SamHost): Promise<{ about: AboutThem | null; problem?: string }> {
  try {
    const answers = await host.aboutYou();
    const about = answers ? aboutThemFrom(answers) : null;
    return { about: about && !isAboutThemEmpty(about) ? about : null };
  } catch (error) {
    return { about: null, problem: `what they told the assistant about themselves couldn't be read: ${errorMessage(error)}` };
  }
}

/** The message this reply answers: the new one, or (writing a reply again) the last one that stands. */
function lastPersonText(input: TurnInput, standing: { role: 'person' | 'assistant'; content: string }[]): string {
  if (!input.regenerate) return input.message;
  return [...standing].reverse().find(turn => turn.role === 'person')?.content ?? '';
}

/**
 * Standard, as Chronicles' assistant always was: the prompt the app built (chatSystemPrompt), sent unchanged
 * with no tools; the reply held until it is final, then Chronicles' house style (shared/src/ai/chatStyle.ts):
 * one rewrite without the banned phrases it used, then any left removed, and the emoji cap. Shown once.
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
  const turn: TurnResult = {
    text: reply, model: outcome.model, sent: sentText(outcome.sent), memoryChanges: [], proposals: [], usage: turnUsage(info, outcome),
  };
  yield { type: 'done', turn };
}
