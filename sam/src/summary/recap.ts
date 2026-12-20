/**
 * The rolling conversation recap, on the conversation's row with the turn it covers up to
 * (summarizedThroughSeq): updated every RECAP_EVERY_TURNS turns, when a conversation ends, and
 * (read fresh) when a new conversation starts after one with turns its recap doesn't cover yet.
 * Written by the light model with Smith's WrapUp instructions: what the person said, decided and
 * wanted, not the assistant's interpretations or advice. Retried once; a failure is reported.
 * A recap the person edited is kept as written (not rewritten).
 */
import type { AiConversation, AiTurnRow } from '@chronicles/shared';
import type { ProviderInfo, SamHost } from '../contract.js';
import { completeText, type RecordedUsage } from '../providers/index.js';
import {
  RECAP_CONTINUES_HEADING, RECAP_CONVERSATION_HEADING, RECAP_DATES_INSTRUCTIONS, RECAP_INSTRUCTIONS, RECAP_ROLLING_NOTE,
  RECAP_SO_FAR_HEADING, TRANSCRIPT_PERSON_LABEL,
} from '../prompts/pipelineTexts.js';
import type { Names } from '../prompts/systemPrompt.js';
import type { AiStore, OpenedConversation, TurnRecord } from '../store/aiStore.js';
import { errorMessage, fillNames, neutralizeNoteTags } from '../util/text.js';
import { conversationTime, longDate } from '../util/time.js';

export const RECAP_EVERY_TURNS = 10;
const RECAP_MAX_TOKENS = 2_000;
const RECAP_ATTEMPTS = 2;

/**
 * The turns that stand: of assistant turns in a row (a regenerated reply), the last; and none of an
 * exchange the person deleted or edited (a withdrawsLast marker takes out the last person turn
 * before it and the replies to it, and is itself no message).
 */
export function standingTurns<Turn extends { role: 'person' | 'assistant'; withdrawsLast?: boolean }>(turns: Turn[]): Turn[] {
  const kept: Turn[] = [];
  for (const turn of turns) {
    if (turn.withdrawsLast) {
      const lastPerson = kept.map(entry => entry.role).lastIndexOf('person');
      if (lastPerson >= 0) kept.splice(lastPerson);
      continue;
    }
    kept.push(turn);
  }
  return kept.filter((turn, index) => !(turn.role === 'assistant' && kept[index + 1]?.role === 'assistant'));
}

/** A turn as the recap reads it: its role and words, and whether it is a withdraw marker. */
type RecapTurn = { role: 'person' | 'assistant'; content: string; withdrawsLast?: boolean };

export function transcriptOf(turns: RecapTurn[], names: Names): string {
  return standingTurns(turns)
    .filter(turn => turn.content.trim())
    .map(turn => `${turn.role === 'person' ? TRANSCRIPT_PERSON_LABEL : names.companion}: ${neutralizeNoteTags(turn.content.trim())}`)
    .join('\n');
}

/**
 * Whether a withdraw marker in these turns (the ones after what the recap covers) takes out an
 * exchange that began before them: one the recap already holds.
 */
export function withdrawsIntoRecap(turns: RecapTurn[]): boolean {
  const kept: RecapTurn[] = [];
  for (const turn of turns) {
    if (turn.withdrawsLast) {
      const lastPerson = kept.map(entry => entry.role).lastIndexOf('person');
      if (lastPerson < 0) return true;
      kept.splice(lastPerson);
      continue;
    }
    kept.push(turn);
  }
  return false;
}

/** Whether two stored times are the same instant (null only matches null). */
export function sameInstant(first: string | null, second: string | null): boolean {
  if (first === null || second === null) return first === second;
  return new Date(first).getTime() === new Date(second).getTime();
}

type RowChange = Partial<{ endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null }>;

/** Saves a conversation (the next version) and answers it as saved, so it can be changed again without opening it again. */
export async function saveConversation(store: AiStore, conversation: OpenedConversation, value: AiConversation, change: RowChange = {}): Promise<OpenedConversation> {
  // The store answers the conversation as now stored: its new version, sealed value and head
  return store.updateConversation(conversation, value, change);
}

/** Asks the light model for the recap: the summary so far (if any) and the turns since. */
export async function writeRecap(options: {
  host: SamHost;
  info: ProviderInfo;
  names: Names;
  previousRecap: string;
  turns: RecapTurn[];
  conversationDate: Date;
  onUsage?: (recorded: RecordedUsage) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const { host, info, names } = options;
  const system = [
    fillNames(RECAP_INSTRUCTIONS, names.companion, names.person),
    RECAP_DATES_INSTRUCTIONS.replace('{date}', longDate(options.conversationDate)),
    RECAP_ROLLING_NOTE,
  ].join('\n\n');
  const transcript = transcriptOf(options.turns, names);
  const message = options.previousRecap.trim()
    ? `${RECAP_SO_FAR_HEADING}\n${neutralizeNoteTags(options.previousRecap.trim())}\n\n${RECAP_CONTINUES_HEADING}\n${transcript}`
    : `${RECAP_CONVERSATION_HEADING}\n${transcript}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < RECAP_ATTEMPTS; attempt++) {
    try {
      const { text } = await completeText(host, info, {
        model: info.lightModel,
        system: [{ text: system }],
        messages: [{ role: 'user', content: [{ type: 'text', text: message }] }],
        tools: [],
        maxTokens: RECAP_MAX_TOKENS,
        effort: 'low',
        aiUserId: info.aiUserId,
      }, { purpose: 'recap', onCall: options.onUsage }, options.signal);
      const recap = text.trim();
      if (!recap) throw new Error('the model wrote an empty recap');
      return recap;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`The conversation recap couldn't be written: ${errorMessage(lastError)}`);
}

export interface RecapOutcome {
  /** Whether a new recap was written. */
  updated: boolean;
  detail: string;
  recap: string;
  /** The conversation as it is now saved (its next version when anything was saved). */
  conversation: OpenedConversation;
}

/**
 * Brings a conversation's recap up to its last turn: reads the turns after summarizedThroughSeq,
 * writes the recap and saves it on the row (next version). Nothing to write when it is current.
 * `known`: turns already open (by seq), so they aren't read again. Throws when it fails.
 *  - summaryUpdatedAt is set to the server's time of the last turn the recap covers (that turn
 *    row's createdAt, the clock lastTurnAt comes from), never the device's clock, so "behind" is
 *    decided on one clock. One already current whose marker differs is brought to its last turn.
 *  - A withdraw marker among the new turns that takes out an exchange the recap already holds:
 *    the recap is written again from the whole conversation as it stands, not added to.
 *  - New turns that all stand withdrawn: nothing to write; the row is moved past them.
 */
export async function recapConversation(options: {
  host: SamHost;
  info: ProviderInfo;
  store: AiStore;
  names: Names;
  conversation: OpenedConversation;
  known?: Map<number, TurnRecord>;
  endedAt?: string;
  onUsage?: (recorded: RecordedUsage) => void;
  signal?: AbortSignal;
}): Promise<RecapOutcome> {
  const { store, conversation } = options;
  const { row, value } = conversation;
  const ending = options.endedAt ? { endedAt: options.endedAt } : {};
  if (value.editedByPerson) {
    const saved = options.endedAt ? await saveConversation(store, conversation, value, ending) : conversation;
    return { updated: false, detail: 'kept as the person wrote it', recap: value.summary, conversation: saved };
  }
  const openTurns = async (turnRows: AiTurnRow[]): Promise<TurnRecord[]> => {
    const turns: TurnRecord[] = [];
    for (const turnRow of turnRows) turns.push(options.known?.get(turnRow.seq) ?? (await store.openTurn(turnRow)).turn);
    return turns;
  };
  const rows = await store.turnRows(row.id, row.summarizedThroughSeq);
  if (rows.length === 0) {
    // Nothing after what the recap covers: its marker is brought to the last turn, so it isn't counted as behind again
    const markerChange = row.lastTurnAt !== null && !sameInstant(row.summaryUpdatedAt, row.lastTurnAt) ? { summaryUpdatedAt: row.lastTurnAt } : {};
    const change = { ...markerChange, ...ending };
    const saved = Object.keys(change).length ? await saveConversation(store, conversation, value, change) : conversation;
    return { updated: false, detail: 'already current', recap: value.summary, conversation: saved };
  }
  const lastRow = rows[rows.length - 1];
  const covered = { summarizedThroughSeq: lastRow.seq, summaryUpdatedAt: lastRow.createdAt, ...ending };
  let turns = await openTurns(rows);
  let previousRecap = value.summary;
  const rewrite = row.summarizedThroughSeq > 0 && withdrawsIntoRecap(turns);
  if (rewrite) {
    // An exchange the recap holds was withdrawn: written again from every turn that stands
    const earlierRows = (await store.turnRows(row.id, 0)).filter(turnRow => turnRow.seq <= row.summarizedThroughSeq);
    turns = [...await openTurns(earlierRows), ...turns];
    previousRecap = '';
  }
  const standing = standingTurns(turns).filter(turn => turn.content.trim());
  if (standing.length === 0) {
    // Nothing stands in what is new (or, rewritten, in the whole conversation): no call, and the row moves past it
    const recap = rewrite ? '' : value.summary;
    const saved = await saveConversation(store, conversation, { ...value, summary: recap }, covered);
    return { updated: recap !== value.summary, detail: 'nothing new stands', recap, conversation: saved };
  }
  const recap = await writeRecap({
    host: options.host, info: options.info, names: options.names, previousRecap, turns,
    conversationDate: new Date(conversationTime(row)), onUsage: options.onUsage, signal: options.signal,
  });
  const saved = await saveConversation(store, conversation, { ...value, summary: recap }, covered);
  return { updated: true, detail: `${rewrite ? 'written again ' : ''}through turn ${lastRow.seq}`, recap, conversation: saved };
}
