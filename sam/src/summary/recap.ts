/**
 * The rolling conversation recap, on the conversation's row with the turn it covers up to
 * (summarizedThroughSeq): updated every RECAP_EVERY_TURNS turns, when a conversation ends, and
 * (read fresh) when a new conversation starts after one with turns its recap doesn't cover yet.
 * Written by the light model with Smith's WrapUp instructions: what the person said, decided and
 * wanted, not the assistant's interpretations or advice. Retried once; a failure is reported.
 * A recap the person edited is kept as written (not rewritten).
 */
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

export function transcriptOf(turns: { role: 'person' | 'assistant'; content: string }[], names: Names): string {
  return standingTurns(turns)
    .filter(turn => turn.content.trim())
    .map(turn => `${turn.role === 'person' ? TRANSCRIPT_PERSON_LABEL : names.companion}: ${neutralizeNoteTags(turn.content.trim())}`)
    .join('\n');
}

/** Asks the light model for the recap: the summary so far (if any) and the turns since. */
export async function writeRecap(options: {
  host: SamHost;
  info: ProviderInfo;
  names: Names;
  previousRecap: string;
  turns: { role: 'person' | 'assistant'; content: string }[];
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
}

/**
 * Brings a conversation's recap up to its last turn: reads the turns after summarizedThroughSeq,
 * writes the recap and saves it on the row (next version). Nothing to write when it is current.
 * `known`: turns already open (by seq), so they aren't read again. Throws when it fails.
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
  const { host, store, conversation } = options;
  const { row, value } = conversation;
  const ending = options.endedAt ? { endedAt: options.endedAt } : {};
  if (value.editedByPerson) {
    if (options.endedAt) await store.updateConversation(conversation, value, ending);
    return { updated: false, detail: 'kept as the person wrote it', recap: value.summary };
  }
  const rows = await store.turnRows(row.id, row.summarizedThroughSeq);
  const turns: { role: 'person' | 'assistant'; content: string }[] = [];
  for (const turnRow of rows) {
    const turn = options.known?.get(turnRow.seq) ?? (await store.openTurn(turnRow)).turn;
    turns.push({ role: turn.role, content: turn.content });
  }
  if (turns.length === 0) {
    if (options.endedAt) await store.updateConversation(conversation, value, ending);
    return { updated: false, detail: 'already current', recap: value.summary };
  }
  const lastSeq = rows[rows.length - 1].seq;
  const recap = await writeRecap({
    host, info: options.info, names: options.names, previousRecap: value.summary, turns,
    conversationDate: new Date(conversationTime(row)), onUsage: options.onUsage, signal: options.signal,
  });
  await store.updateConversation(conversation, { ...value, summary: recap }, {
    summarizedThroughSeq: lastSeq,
    summaryUpdatedAt: host.now().toISOString(),
    ...ending,
  });
  return { updated: true, detail: `through turn ${lastSeq}`, recap };
}
