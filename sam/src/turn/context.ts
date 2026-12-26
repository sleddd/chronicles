/**
 * What an Extended turn starts from, shared by the turn and by "Output the full system prompt"
 * (promptReadout.ts), so the readout shows exactly what a real turn would send:
 *  - which conversation: the one picked; else the most recent if its last turn was within 3 hours
 *    (and it wasn't ended); else a new one;
 *  - its context: the conversation's recap and turns (hash chain and sealed head checked: a
 *    problem is reported, never hidden), and for a new or still unrecapped conversation the
 *    previous conversation's recap (brought up to date first when it is behind, in a turn);
 *  - the system prompt in its two parts and the tools.
 */
import type { AboutThem, AiConversationRow, AiTurnRow, AiUserSummary, AssistantSettings, SaveTargets } from '@chronicles/shared';
import { aboutThemFrom, isAboutThemEmpty } from '@chronicles/shared';
import type { ProviderInfo, SamHost } from '../contract.js';
import type { TurnMemories } from '../memory/turnMemories.js';
import { givesLittle } from '../prompts/respondTexts.js';
import { ratherNotSubjects, stableSystemPrompt, turnSystemPrompt, type Names } from '../prompts/systemPrompt.js';
import { AiHeldError, type RecordedUsage } from '../providers/index.js';
import type { AiStore, OpenedConversation, OpenedTurn, TurnRecord } from '../store/aiStore.js';
import { recapConversation, sameInstant } from '../summary/recap.js';
import { toolsFor, type Tool } from '../tools/tools.js';
import { errorMessage } from '../util/text.js';
import { conversationTime, describeWhen, localDayKey, longDate } from '../util/time.js';

/** A conversation continues when its last turn was this recent. */
export const CONTINUE_WITHIN_MS = 3 * 60 * 60 * 1000;
/** Turns sent verbatim; older ones are covered by the recap. */
export const VERBATIM_TURNS = 20;

/** When a conversation was last had (its last turn, or when it ended or started), in milliseconds. */
export const conversationTimeMs = (row: { endedAt?: string | null; lastTurnAt: string | null; startedAt: string }): number =>
  new Date(conversationTime(row)).getTime();

// ---------------------------------------------------------------------------------------------
// Which conversation
// ---------------------------------------------------------------------------------------------

export interface ConversationChoice {
  /** Every conversation row, newest first. */
  byRecent: AiConversationRow[];
  /** The conversation this turn goes to; null for a new one. */
  chosen: AiConversationRow | null;
  /** The conversation before it (for a new one, the most recent), or null. */
  previous: AiConversationRow | null;
  how: 'picked' | 'continuing' | 'new';
}

/** Picks the conversation; null when the one picked in the app is no longer there. */
export function chooseConversation(rows: AiConversationRow[], pickedId: string | undefined, now: Date): ConversationChoice | null {
  const byRecent = [...rows].sort((first, second) => conversationTimeMs(second) - conversationTimeMs(first));
  let chosen: AiConversationRow | null = null;
  let how: ConversationChoice['how'] = 'new';
  if (pickedId) {
    chosen = rows.find(row => row.id === pickedId) ?? null;
    if (!chosen) return null;
    how = 'picked';
  } else {
    const latest = byRecent[0];
    if (latest && !latest.endedAt && now.getTime() - conversationTimeMs(latest) <= CONTINUE_WITHIN_MS) {
      chosen = latest;
      how = 'continuing';
    }
  }
  const previous = chosen === null
    ? byRecent[0] ?? null
    : byRecent.find(row => row.id !== chosen!.id && row.startedAt < chosen!.startedAt) ?? null;
  return { byRecent, chosen, previous, how };
}

/**
 * The conversation a turn goes to, read from the store. One had with memory off is never carried on
 * by itself: opened again, the chat is empty with memory on, so it starts a new conversation (it can
 * still be picked). Null when the one picked is no longer there.
 */
export async function findConversation(store: AiStore, pickedId: string | undefined, now: Date): Promise<ConversationChoice | null> {
  const choice = chooseConversation(await store.conversationRows(), pickedId, now);
  if (choice?.how !== 'continuing' || !choice.chosen) return choice;
  // One that doesn't open is reported where it is loaded
  const memoryOff = await store.openConversation(choice.chosen).then(opened => opened.value.memoryOff === true, () => false);
  return memoryOff ? { byRecent: choice.byRecent, chosen: null, previous: choice.chosen, how: 'new' } : choice;
}

// ---------------------------------------------------------------------------------------------
// The conversation's context
// ---------------------------------------------------------------------------------------------

export interface ConversationContext {
  conversation: OpenedConversation | null;
  /** The turns read, opened, in seq order (those that didn't open are left out and reported). */
  opened: OpenedTurn[];
  /** The turn rows read, in seq order (the chain's links). */
  rows: AiTurnRow[];
  lastConversation: { recap: string; when: string } | null;
  /** A new conversation after one earlier today: not a first hello. */
  talkedToday?: 'withRecap' | 'withoutRecap';
  /** The previous conversation's recap is behind its last turn and wasn't brought up to date (refreshPreviousRecap off). */
  previousRecapBehind?: boolean;
  notes: string[];
  problems: string[];
}

/**
 * Reads the chosen conversation and the previous one's recap.
 *  - turns 'sinceRecap': from VERBATIM_TURNS before the last turn the recap covers on (the turn before them the chain's
 *    anchor), so every turn after it is checked and the latest turns always go as they were said;
 *    'none': no turns (the readout).
 *  - refreshPreviousRecap: a previous recap that is behind its last turn is written now (a model
 *    call, saved); without it, the recap is used as it stands and a note says so.
 * Throws when the chosen conversation can't be opened, or an AI hold stops a recap; anything else is
 * a problem in the result.
 */
export async function loadConversationContext(options: {
  host: SamHost;
  info: ProviderInfo;
  store: AiStore;
  names: Names;
  choice: ConversationChoice;
  now: Date;
  turns: 'sinceRecap' | 'all' | 'none';
  refreshPreviousRecap: boolean;
  /** Memory is off for this chat: nothing of the previous conversation is read. */
  withoutMemory?: boolean;
  onUsage?: (recorded: RecordedUsage) => void;
  signal?: AbortSignal;
}): Promise<ConversationContext> {
  const { store, choice, now } = options;
  const notes: string[] = [];
  const problems: string[] = [];
  let conversation: OpenedConversation | null = null;
  const opened: OpenedTurn[] = [];
  let rows: AiTurnRow[] = [];
  if (choice.chosen) {
    conversation = await store.openConversation(choice.chosen);
    const covered = choice.chosen.summarizedThroughSeq;
    if (options.turns !== 'none') {
      // The last VERBATIM_TURNS the recap covers are read too: the latest turns always go as they were said
      const readFrom = options.turns === 'all' ? 0 : Math.max(0, covered - VERBATIM_TURNS - 1);
      rows = await store.turnRows(choice.chosen.id, readFrom);
      const records = new Map<string, TurnRecord>();
      for (const row of rows) {
        try {
          const turn = await store.openTurn(row);
          opened.push(turn);
          records.set(row.id, turn.turn);
        } catch (error) {
          problems.push(errorMessage(error));
        }
      }
      const chain = await store.verifyChain(rows, records, readFrom + 1);
      if (!chain.ok) problems.push(`turn chain broken: ${chain.problem}`);
      problems.push(...await store.conversationProblems(conversation, rows));
      notes.push(`${opened.filter(turn => turn.row.seq > covered).length} turns since the recap${conversation.value.summary ? ' + recap' : ''}`);
    }
  }

  let lastConversation: ConversationContext['lastConversation'] = null;
  let previousRecapBehind = false;
  const young = choice.chosen === null || choice.chosen.summarizedThroughSeq === 0;
  const previousRow = choice.previous;
  if (previousRow && young && !options.withoutMemory) {
    try {
      const previous = await store.openConversation(previousRow);
      // One had with memory off is left out: nothing said there is carried into another chat
      const shared = !previous.value.memoryOff;
      let recap = shared ? previous.value.summary : '';
      // (summaryUpdatedAt is the server's time of the last turn the recap covers: behind when it isn't the last turn's)
      const behind = previousRow.lastTurnAt !== null && !sameInstant(previousRow.lastTurnAt, previousRow.summaryUpdatedAt);
      if (shared && behind && !previous.value.editedByPerson) {
        if (options.refreshPreviousRecap) {
          try {
            recap = (await recapConversation({
              host: options.host, info: options.info, store, names: options.names, conversation: previous, onUsage: options.onUsage, signal: options.signal,
            })).recap;
            notes.push('previous conversation recapped now');
          } catch (error) {
            if (error instanceof AiHeldError) throw error;
            problems.push(`previous conversation's recap not brought up to date: ${errorMessage(error)}`);
          }
        } else {
          previousRecapBehind = true;
        }
      }
      if (recap.trim()) {
        lastConversation = { recap, when: describeWhen(new Date(conversationTime(previousRow)), now) };
        notes.push('previous conversation\'s recap');
      }
    } catch (error) {
      if (error instanceof AiHeldError) throw error;
      problems.push(`previous conversation couldn't be read: ${errorMessage(error)}`);
    }
  }
  const talkedToday = choice.chosen === null && previousRow && localDayKey(new Date(conversationTime(previousRow))) === localDayKey(now)
    ? (lastConversation ? 'withRecap' as const : 'withoutRecap' as const)
    : undefined;
  return {
    conversation, opened, rows, lastConversation, ...(talkedToday ? { talkedToday } : {}), ...(previousRecapBehind ? { previousRecapBehind } : {}), notes, problems,
  };
}

// ---------------------------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------------------------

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

export interface ExtendedPrompt {
  system: { stable: string; turn: string };
  tools: Tool[];
  /** What was left out because it couldn't be read. */
  problems: string[];
}

/**
 * The Extended system prompt (the stable part, cached, and this turn's part) and the tools.
 * `lastMessage`: the message this reply answers (the new one, or the last one that stands when
 * writing a reply again); null when it isn't known yet (the readout), as for one that says more
 * than a few words.
 */
export async function buildExtendedPrompt(options: {
  host: SamHost;
  settings: AssistantSettings;
  names: Names;
  now: Date;
  summary: AiUserSummary | null;
  memories: TurnMemories;
  conversationRecap: string | undefined;
  lastConversation: ConversationContext['lastConversation'];
  talkedToday: ConversationContext['talkedToday'];
  lastMessage: string | null;
  /** Earlier turns of this conversation stand before the message (or a recap covers some): a short message carries on, never a fresh hello. */
  underWay?: boolean;
  saveTargets?: SaveTargets;
  spoken?: boolean;
  touchesRisk?: boolean;
  eatingConcern?: boolean;
}): Promise<ExtendedPrompt> {
  const { host, settings, names, now } = options;
  const problems: string[] = [];
  const chroniclesTools = host.chronicles !== null;
  const aboutYou = await readAboutThem(host);
  if (aboutYou.problem) problems.push(aboutYou.problem);
  let ratherNot: string[] = [];
  try {
    ratherNot = ratherNotSubjects(await options.memories.list());
  } catch (error) {
    problems.push(`the memories couldn't be read (${errorMessage(error)})`);
  }
  const system = {
    stable: stableSystemPrompt({
      saveTargets: options.saveTargets, today: now, names, mode: 'extended', chatNotes: await host.chatNotes(), chroniclesTools,
      summary: options.summary, voice: { voiceStyle: settings.voiceStyle, spoken: options.spoken }, aboutYou: aboutYou.about, ratherNot,
    }),
    turn: turnSystemPrompt({
      names, now, voiceStyle: settings.voiceStyle,
      lastConversation: options.lastConversation,
      conversationRecap: options.conversationRecap,
      touchesRisk: options.touchesRisk, eatingConcern: options.eatingConcern,
      // How to respond, this turn: the date, earlier today, and who leads (the message, or the last one when writing again)
      respond: {
        today: longDate(now), talkedToday: options.talkedToday,
        lastWord: options.lastMessage !== null && givesLittle(options.lastMessage) ? (options.underWay ? 'leadUnderWay' : 'lead') : 'keepGoing',
      },
    }),
  };
  return { system, tools: toolsFor({ mode: 'extended', chronicles: chroniclesTools }), problems };
}
