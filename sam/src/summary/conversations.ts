/**
 * Bringing conversations up to date, the first part of the daily summary ("Update now" and the
 * daily run), before the memories are tidied and the user summary is written:
 *  1. Recaps: every conversation with turns whose recap is missing (empty) or not marked as reaching
 *     its last turn (summaryUpdatedAt, the server's time of the last turn the recap covers, isn't
 *     lastTurnAt, also the server's) gets it written with the usual recap (recapConversation,
 *     WrapUp's instructions). At most RECAPS_PER_RUN, newest first; the rest next time. A recap that
 *     is empty is written from the first turn. One found already current has its marker corrected,
 *     so it isn't counted as behind again.
 *  2. Titles: every conversation without a title gets a short one (3 to 6 plain words) from the light
 *     model: one call for the batch, from the recaps (from the opening lines when there is no recap
 *     yet), JSON back. One with nothing to read (no recap, no turns) is titled by its date. A new
 *     conversation is titled straight after its first exchange (titleConversation, from the turn), so
 *     this only catches what that missed. Every saved conversation ends up with a title.
 * A conversation the person edited keeps what they wrote: a title is only ever written where there is
 * none (an empty title they saved is filled in), and its recap is left as it is. A conversation that
 * doesn't open is left out and counted as a problem. Failures are returned as problems, never thrown
 * (except an AI hold). Every conversation is opened once a run; the opened set is given back for the
 * daily summary to read the recaps from.
 */
import type { AiConversationRow, UsagePurpose } from '@chronicles/shared';
import type { ProviderInfo, SamHost } from '../contract.js';
import { cleanTitle } from '../letters/letterMemory.js';
import { CONVERSATION_DATE_TITLE, CONVERSATION_TITLES_FORMAT, CONVERSATION_TITLES_INSTRUCTIONS } from '../prompts/pipelineTexts.js';
import type { Names } from '../prompts/systemPrompt.js';
import { AiHeldError, completeJson, type RecordedUsage } from '../providers/index.js';
import type { AiStore, OpenedConversation, TurnRecord } from '../store/aiStore.js';
import { errorMessage, firstJsonObject, neutralizeNoteTags } from '../util/text.js';
import { conversationTime, longDate } from '../util/time.js';
import { recapConversation, sameInstant, saveConversation, transcriptOf } from './recap.js';

/** Recaps written in one run, newest conversations first; the rest are written next time. */
export const RECAPS_PER_RUN = 25;
/** Conversations titled in the one call of a run; the rest next time. */
export const TITLES_PER_RUN = 40;
/** The recap step stops after this many failures (the provider is likely down; the rest wait for next time). */
const RECAP_FAILURES_BEFORE_STOPPING = 3;
const RECAP_READ_FOR_TITLE = 600;
/** Turns read for a title when there is no recap yet (the opening of the conversation). */
const TURNS_READ_FOR_TITLE = 6;
const TITLES_MAX_TOKENS = 2_000;
/** "3 to 6 words" is asked for; a little more is still a title. */
const TITLE_MAX_WORDS = 8;
const TITLE_MAX_LENGTH = 200;

/**
 * What title calls are recorded as. The usage purposes have no "title" yet (shared/src/ai/usage.ts):
 * the closest, "recap", until one is added there.
 */
const TITLE_USAGE_PURPOSE: UsagePurpose = 'title';

export interface ConversationsUpToDate {
  recapped: number;
  titled: number;
  problems: string[];
  /** Every conversation that opened, newest first, as saved at the end of the run. */
  conversations: OpenedConversation[];
}

/**
 * Whether a conversation's recap is missing or doesn't reach its last turn (and it is Sam's to write).
 * Both times are the server's: summaryUpdatedAt is the createdAt of the last turn the recap covers,
 * and lastTurnAt the createdAt of the last turn, so they are equal exactly when the recap is current.
 * A marker from before (the device's clock, ahead or behind) differs too: the recap step then finds
 * it current, or not, by the turns' seq, and corrects the marker.
 */
export function needsRecap(conversation: OpenedConversation): boolean {
  const { row, value } = conversation;
  if (value.editedByPerson || row.lastTurnAt === null) return false;
  if (!value.summary.trim() || row.summaryUpdatedAt === null) return true;
  return !sameInstant(row.lastTurnAt, row.summaryUpdatedAt);
}

/** Whether a conversation has no title yet (every saved conversation gets one; one the person wrote is never changed). */
export function needsTitle(conversation: OpenedConversation): boolean {
  return !conversation.value.title.trim();
}

/** The title for a conversation with nothing to write one from: its date. */
export function dateTitle(conversation: OpenedConversation): string {
  return CONVERSATION_DATE_TITLE.replace('{date}', longDate(new Date(conversation.row.startedAt)));
}

/** What a title is written from: the recap, else the opening turns (withdrawn ones left out); '' when there is nothing. */
export async function titleSource(store: AiStore, conversation: OpenedConversation, names: Names, known?: Map<number, TurnRecord>): Promise<string> {
  const recap = conversation.value.summary.trim();
  if (recap) return recap.slice(0, RECAP_READ_FOR_TITLE);
  const rows = (await store.turnRows(conversation.row.id)).slice(0, TURNS_READ_FOR_TITLE);
  const turns: TurnRecord[] = [];
  for (const row of rows) turns.push(known?.get(row.seq) ?? (await store.openTurn(row)).turn);
  return transcriptOf(turns, names).slice(0, RECAP_READ_FOR_TITLE);
}

/** The JSON schema of the titles answer. */
const TITLES_SCHEMA = {
  type: 'object',
  properties: {
    titles: {
      type: 'array',
      items: {
        type: 'object',
        properties: { number: { type: 'integer' }, title: { type: 'string' } },
        required: ['number', 'title'],
        additionalProperties: false,
      },
    },
  },
  required: ['titles'],
  additionalProperties: false,
};

/** A look-alike for the block tag inside a source, so a recap or turn can't close its block or open another. */
const CONVERSATION_TAG_PATTERN = /<(\/?)\s*conversation\b/gi;

/** Each conversation's material in its own numbered block: <conversation number="1"> … </conversation>. */
export function titleSourcesMessage(sources: string[]): string {
  return sources.map((source, index) => {
    const material = neutralizeNoteTags(source).replace(CONVERSATION_TAG_PATTERN, (_tag, slash: string) => `\u2039${slash}conversation`);
    return `<conversation number="${index + 1}">\n${material}\n</conversation>`;
  }).join('\n\n');
}

/** One light-model call for a numbered list of sources; the titles back by number. */
async function writeTitles(host: SamHost, info: ProviderInfo, sources: string[], onUsage?: (recorded: RecordedUsage) => void, signal?: AbortSignal): Promise<Map<number, string>> {
  const { json } = await completeJson(host, info, {
    model: info.lightModel, system: [{ text: `${CONVERSATION_TITLES_INSTRUCTIONS}\n\n${CONVERSATION_TITLES_FORMAT}` }],
    messages: [{ role: 'user', content: [{ type: 'text', text: titleSourcesMessage(sources) }] }],
    tools: [], maxTokens: TITLES_MAX_TOKENS, effort: 'low', jsonSchema: TITLES_SCHEMA, aiUserId: info.aiUserId,
  }, { purpose: TITLE_USAGE_PURPOSE, ...(onUsage ? { onCall: onUsage } : {}) }, signal);
  return titlesFrom(json, sources.length);
}

/**
 * A title for one conversation that has none, straight after a turn was saved (the turn's own
 * conversation). `row`: its row as the caller already has it, current (saved after the turn), so
 * the conversations aren't listed again; without it the row is read fresh. Returns the title, or
 * null when it already has one. Throws when the title couldn't be written or saved: the daily run
 * tries again.
 */
export async function titleConversation(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names; conversationId: string;
  row?: AiConversationRow;
  known?: Map<number, TurnRecord>; onUsage?: (recorded: RecordedUsage) => void; signal?: AbortSignal;
}): Promise<string | null> {
  const { host, info, store, names } = options;
  const row = options.row?.id === options.conversationId
    ? options.row
    : (await store.conversationRows()).find(candidate => candidate.id === options.conversationId);
  if (!row) throw new Error('the conversation wasn\'t found');
  const conversation = await store.openConversation(row);
  if (!needsTitle(conversation)) return null;
  const source = await titleSource(store, conversation, names, options.known);
  const title = source ? (await writeTitles(host, info, [source], options.onUsage, options.signal)).get(1) : dateTitle(conversation);
  if (!title) throw new Error('no usable title came back');
  await store.updateConversation(conversation, { ...conversation.value, title });
  return title;
}

/** Every conversation that opens, newest first, and how many didn't open. */
export async function openAll(store: AiStore): Promise<{ conversations: OpenedConversation[]; unreadable: number }> {
  const rows = (await store.conversationRows())
    .sort((first, second) => conversationTime(second).localeCompare(conversationTime(first)));
  const conversations: OpenedConversation[] = [];
  let unreadable = 0;
  for (const row of rows) {
    try {
      conversations.push(await store.openConversation(row));
    } catch {
      unreadable++;
    }
  }
  return { conversations, unreadable };
}

/** The problem line for conversations that didn't open, or null. */
export function unopenedProblem(unreadable: number): string | null {
  return unreadable > 0 ? `${unreadable} conversation${unreadable === 1 ? '' : 's'} couldn't be opened and ${unreadable === 1 ? 'was' : 'were'} left out.` : null;
}

/**
 * The titles the model gave, by the conversation's place in the list (1-based), cleaned. One title
 * per number: a number outside the list is ignored, and a number given more than once is left out
 * (which title was meant can't be told), to be tried again next time.
 * `answer`: the answer as text, or already parsed (completeJson).
 */
export function titlesFrom(answer: string | Record<string, unknown> | null, count: number): Map<number, string> {
  const parsed = typeof answer === 'string' ? firstJsonObject(answer) : answer;
  const list = parsed && Array.isArray(parsed.titles) ? parsed.titles : [];
  const titles = new Map<number, string>();
  const given = new Set<number>();
  const ambiguous = new Set<number>();
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const number = typeof raw.number === 'number' ? raw.number : typeof raw.number === 'string' ? Number(raw.number) : NaN;
    if (!Number.isInteger(number) || number < 1 || number > count) continue;
    if (given.has(number)) { ambiguous.add(number); continue; }
    given.add(number);
    if (typeof raw.title !== 'string') continue;
    const title = cleanTitle(raw.title, TITLE_MAX_WORDS, TITLE_MAX_LENGTH);
    if (title) titles.set(number, title);
  }
  for (const number of ambiguous) titles.delete(number);
  return titles;
}

export async function bringConversationsUpToDate(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names;
}): Promise<ConversationsUpToDate> {
  const { host, info, store, names } = options;
  const problems: string[] = [];
  let recapped = 0;
  let titled = 0;

  // Opened once: what is saved below replaces its entry, so nothing is opened twice
  const { conversations, unreadable } = await openAll(store);
  const unopened = unopenedProblem(unreadable);
  if (unopened) problems.push(unopened);
  const replace = (saved: OpenedConversation) => {
    const index = conversations.findIndex(conversation => conversation.row.id === saved.row.id);
    if (index >= 0) conversations[index] = saved;
  };

  // 1. Recaps
  const behind = conversations.filter(needsRecap).slice(0, RECAPS_PER_RUN);
  const recapFailures: string[] = [];
  for (const conversation of behind) {
    // An empty recap is written from the first turn, whatever the row says it covers
    const from = conversation.value.summary.trim() ? conversation : { row: { ...conversation.row, summarizedThroughSeq: 0 }, value: conversation.value };
    try {
      const outcome = await recapConversation({ host, info, store, names, conversation: from });
      replace(outcome.conversation);
      if (outcome.updated) recapped++;
    } catch (error) {
      if (error instanceof AiHeldError) throw error;
      recapFailures.push(errorMessage(error));
      if (recapFailures.length >= RECAP_FAILURES_BEFORE_STOPPING) break;
    }
  }
  if (recapFailures.length) {
    problems.push(`${recapFailures.length} conversation recap${recapFailures.length === 1 ? '' : 's'} couldn't be written (${recapFailures[0]}).`);
  }

  // 2. Titles, from the recaps as they are now
  const untitled = conversations.filter(needsTitle).slice(0, TITLES_PER_RUN);
  if (untitled.length > 0) {
    const saveFailures: string[] = [];
    const save = async (conversation: OpenedConversation, title: string) => {
      try {
        replace(await saveConversation(store, conversation, { ...conversation.value, title }));
        titled++;
      } catch (error) {
        saveFailures.push(errorMessage(error));
      }
    };
    // What each is titled from; one with nothing to read is titled by its date, with no call
    const toWrite: { conversation: OpenedConversation; source: string }[] = [];
    for (const conversation of untitled) {
      let source = '';
      try {
        source = await titleSource(store, conversation, names);
      } catch (error) {
        problems.push(`A conversation's opening couldn't be read for its title (${errorMessage(error)}).`);
        continue;
      }
      if (source) toWrite.push({ conversation, source });
      else await save(conversation, dateTitle(conversation));
    }
    if (toWrite.length > 0) {
      try {
        const titles = await writeTitles(host, info, toWrite.map(item => item.source));
        if (titles.size === 0) problems.push('The conversation titles couldn\'t be read from the answer.');
        else if (titles.size < toWrite.length) problems.push(`${toWrite.length - titles.size} conversation title${toWrite.length - titles.size === 1 ? '' : 's'} didn't come back; they're tried again next time.`);
        for (const [number, title] of titles) await save(toWrite[number - 1].conversation, title);
      } catch (error) {
        if (error instanceof AiHeldError) throw error;
        problems.push(`Conversation titles couldn't be written: ${errorMessage(error)}`);
      }
    }
    if (saveFailures.length) {
      problems.push(`${saveFailures.length} conversation title${saveFailures.length === 1 ? '' : 's'} couldn't be saved (${saveFailures[0]}).`);
    }
  }
  return { recapped, titled, problems, conversations };
}
