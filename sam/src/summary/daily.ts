/**
 * The daily summary (Extended only): due when the stored summary was compiled on an earlier local
 * day (or there is none), when it must be written again whatever the day (summaryNeedsRewrite: it
 * was written with Chronicles and the host now gives no access, or its Chronicles sections were
 * dropped), or when forced ("Update now").
 *  0. Brings conversations up to date (summary/conversations.ts): recaps that are missing or behind
 *     the last turn are written (at most 25 a run, newest first), and conversations without a
 *     title get one from the light model. Never a conversation the person edited.
 *  1. Tidies memories with the light model (Smith's MemoryDreaming / MemoryMaintenance: merge
 *     duplicates, retire what is outdated, correct what changed). The model proposes; every
 *     proposal is checked here: a memory the person wrote or edited, a subject they turned down and
 *     a critical memory are never changed, and a memory is only marked replaced by one that exists
 *     and is current. Skipped when no memory changed since the summary was last saved.
 *  2. Writes the user summary's sections (Smith's MemorySummary: all of Chronicles is the
 *     assistant's memory, the saved memories only what it wrote down) from what they told the
 *     assistant in Settings (the questionnaire, without what they would rather not talk about),
 *     every current memory (not the subjects they turned down), the last 10 conversation recaps
 *     and, only when the host gives Chronicles access, their entries from the last 14 days (spread
 *     across topics, capped), today, goals and vision, health and the list of their topics.
 *     interestsAndBackground is a lasting profile of who they are; their interests, likes and
 *     dislikes from Settings are then added to it by the code, as they gave them (never left to the
 *     model). Sections the person edited are kept exactly as they are. A section the model left out
 *     or empty keeps its previous text (unless that text may hold Chronicles material the host no
 *     longer gives).
 * If writing the summary fails, or nothing was written, the last good one stays and the problem is
 * returned. A part that failed while the summary was still written (a recap or title, tidying, a
 * Chronicles read, a memory or conversation that didn't open) is returned as the problem too, with
 * ok false; what the other parts did stands.
 */
import {
  AI_STORE_NOT_ENABLED, AI_VERSION_CONFLICT, aboutThemFrom, isAboutThemEmpty, USER_SUMMARY_SECTIONS, type AboutThem, type AiMemory,
  type AiUserSummary, type UserSummarySection,
} from '@chronicles/shared';
import type { ChroniclesEntry, DailySummaryResult, ProviderInfo, SamHost, Stored } from '../contract.js';
import { AiHeldError, completeJson } from '../providers/index.js';
import {
  SUMMARY_ABOUT_YOU_HEADING, SUMMARY_BACKGROUND_INSTRUCTION, SUMMARY_CHOSEN_LABELS, SUMMARY_CONVERSATIONS_HEADING, SUMMARY_ENTRIES_HEADING,
  SUMMARY_FORMAT, SUMMARY_GOALS_HEADING, SUMMARY_HEALTH_HEADING, SUMMARY_INSTRUCTIONS, SUMMARY_KEPT_HEADING, SUMMARY_MEMORIES_HEADING,
  SUMMARY_SETTINGS_APPENDED, SUMMARY_TODAY_HEADING, SUMMARY_TOPICS_HEADING, SUMMARY_VISION_HEADING, TIDY_CONVERSATIONS_HEADING,
  ABOUT_YOU_LABELS,
  TIDY_FORMAT, TIDY_INSTRUCTIONS, TIDY_LIKELY_SAME_HEADING, TIDY_WRITTEN_BY_PERSON, USER_SUMMARY_SECTION_TITLES,
} from '../prompts/pipelineTexts.js';
import { namesFor, type Names } from '../prompts/systemPrompt.js';
import { isRatherNot } from '../prompts/extendedPrompt.js';
import { AiStore, SealError, StoreError, type OpenedConversation } from '../store/aiStore.js';
import { resolveShortId, shortId } from '../util/ids.js';
import { errorMessage, fillNames, firstJsonObject, neutralizeNoteTags, wordOverlap } from '../util/text.js';
import { conversationTime, localDayKey, longDate } from '../util/time.js';
import { bringConversationsUpToDate, openAll, unopenedProblem } from './conversations.js';

/** Memories read in one tidying request (MemoryDreaming.batchSize). */
const TIDY_BATCH_SIZE = 60;
const TIDY_MAX_OPERATIONS = 20;
const LIKELY_SAME_OVERLAP = 0.5;
const LIKELY_SAME_MAX_PAIRS = 40;
const TIDY_CONVERSATIONS_READ = 10;
/** Recaps of the most recent conversations given to the summary writer (MemorySummary.recentConversationLimit). */
const SUMMARY_CONVERSATIONS_READ = 10;
/** Their entries from this many days are read, at most SUMMARY_ENTRY_READ of them, newest first ... */
export const SUMMARY_ENTRY_DAYS = 14;
const SUMMARY_ENTRY_READ = 300;
/** ... and at most this many go to the writer, no topic taking more than its share (MemorySummary.spread), each cut at a sentence end. */
export const SUMMARY_ENTRY_LIMIT = 40;
export const SUMMARY_ENTRIES_PER_TOPIC = 5;
const SUMMARY_ENTRY_EXCERPT = 600;
/** The most current memories given to the writer, newest first. */
const SUMMARY_MEMORY_LIMIT = 300;
const SUMMARY_TOPIC_LIMIT = 80;
/** A section's longest text (the store's limit). */
const SECTION_MAX_LENGTH = 8_000;
const SUMMARY_MAX_TOKENS = 12_000;
const TIDY_MAX_TOKENS = 4_000;
/** Attempts at saving the summary (or dropping its Chronicles sections) when the person edits a section meanwhile. */
const SAVE_ATTEMPTS = 2;

export function isSummaryDue(compiledAt: string | null | undefined, now: Date): boolean {
  if (!compiledAt) return true;
  const compiled = new Date(compiledAt);
  if (Number.isNaN(compiled.getTime())) return true;
  return localDayKey(compiled) < localDayKey(now);
}

/** The sections Sam writes: every section the person hasn't written themselves. */
const samsSections = (summary: AiUserSummary): UserSummarySection[] =>
  USER_SUMMARY_SECTIONS.filter(section => !summary.editedSections.includes(section));

/**
 * Whether a stored summary is written again whatever the day: it was written with Chronicles
 * material and the host gives no Chronicles access now, or none of Sam's sections has text (its
 * Chronicles sections were dropped by forgetChroniclesInSummary).
 */
export function summaryNeedsRewrite(summary: AiUserSummary, chroniclesAccess: boolean): boolean {
  if (summary.usedChronicles && !chroniclesAccess) return true;
  const sections = samsSections(summary);
  return sections.length > 0 && sections.every(section => !summary.sections[section]?.trim());
}

// ---------------------------------------------------------------------------------------------
// Tidying
// ---------------------------------------------------------------------------------------------

function tidyLine(memory: Stored<AiMemory>): string {
  const value = memory.value;
  const meta = [`kind: ${value.kind}`];
  if (value.subject) meta.push(`subject: ${value.subject}`);
  if (value.tags.length) meta.push(`tags: ${value.tags.join(', ')}`);
  meta.push(`state: ${value.state}`);
  if (value.occurredAt) meta.push(`occurred: ${value.occurredAt.slice(0, 10)}`);
  meta.push(`updated: ${memory.updatedAt.slice(0, 10)}`);
  if (value.editedByPerson || value.source === 'person') meta.push(TIDY_WRITTEN_BY_PERSON);
  return `[${shortId(memory.id)}] ${neutralizeNoteTags(value.text.slice(0, 500))} (${meta.join('; ')})`;
}

function likelySame(batch: Stored<AiMemory>[]): string[] {
  const pairs: string[] = [];
  for (let first = 0; first < batch.length; first++) {
    for (let second = first + 1; second < batch.length; second++) {
      if (wordOverlap(batch[first].value.text, batch[second].value.text) >= LIKELY_SAME_OVERLAP) {
        pairs.push(`[${shortId(batch[first].id)}] and [${shortId(batch[second].id)}]`);
      }
    }
  }
  return pairs.slice(0, LIKELY_SAME_MAX_PAIRS);
}

interface TidyOperation { op: string; ids: string[]; by?: string; text?: string; reason?: string }

/** The operations in the tidying answer (as text, or already parsed by completeJson). */
function tidyOperations(answer: string | Record<string, unknown> | null): TidyOperation[] {
  const parsed = typeof answer === 'string' ? firstJsonObject(answer) : answer;
  const list = parsed && Array.isArray(parsed.operations) ? parsed.operations : [];
  return list.flatMap((item): TidyOperation[] => {
    if (item === null || typeof item !== 'object') return [];
    const raw = item as Record<string, unknown>;
    const ids = Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === 'string') : [];
    if (typeof raw.op !== 'string' || ids.length === 0) return [];
    return [{
      op: raw.op, ids,
      ...(typeof raw.by === 'string' ? { by: raw.by } : {}),
      ...(typeof raw.text === 'string' && raw.text.trim() ? { text: raw.text.trim().slice(0, 2_000) } : {}),
      ...(typeof raw.reason === 'string' ? { reason: raw.reason.trim().slice(0, 200) } : {}),
    }];
  }).slice(0, TIDY_MAX_OPERATIONS);
}

const quoted = (text: string): string => `"${text.length > 80 ? `${text.slice(0, 77)}…` : text}"`;

/** A memory tidying never changes: one the person wrote or edited, a subject they turned down (only their own words retire one), or a critical one. */
function untouchable(memory: Stored<AiMemory>): boolean {
  return memory.value.editedByPerson || memory.value.source === 'person' || isRatherNot(memory.value.tags) || memory.value.kind === 'critical';
}

/**
 * Applies checked tidying operations to one batch; returns what changed, in words, and how many
 * were turned down. `all`: every memory by id, kept up to date as memories are saved (the "by" of
 * a superseded operation may name one outside the batch).
 */
async function applyTidy(
  store: AiStore, batch: Stored<AiMemory>[], operations: TidyOperation[], all: Map<string, Stored<AiMemory>>,
): Promise<{ tidied: string[]; declined: number }> {
  const batchIds = batch.map(memory => memory.id);
  const tidied: string[] = [];
  let declined = 0;
  const save = async (memory: Stored<AiMemory>, value: AiMemory) => {
    const saved = await store.putMemory(memory.id, memory.version + 1, value);
    all.set(saved.id, saved);
  };
  for (const operation of operations) {
    const ids = operation.ids.map(id => resolveShortId(id, batchIds));
    const targets = ids.map(id => (id ? all.get(id) : undefined));
    if (targets.some(target => !target) || new Set(ids).size !== ids.length) { declined++; continue; }
    const memories = targets as Stored<AiMemory>[];
    if (memories.some(untouchable)) { declined++; continue; }
    const reason = operation.reason ? ` (${operation.reason})` : '';
    if (operation.op === 'merge') {
      if (memories.length < 2 || memories.some(memory => memory.value.kind === 'event')) { declined++; continue; }
      const [kept, ...merged] = memories;
      await save(kept, {
        ...kept.value,
        ...(operation.text ? { text: operation.text } : {}),
        relatedIds: [...new Set([...kept.value.relatedIds, ...merged.map(memory => memory.id)])].slice(0, 20),
      });
      for (const memory of merged) {
        await save(memory, { ...memory.value, state: 'superseded', relatedIds: [...new Set([...memory.value.relatedIds, kept.id])].slice(0, 20) });
      }
      tidied.push(`Merged ${merged.length} duplicate${merged.length === 1 ? '' : 's'} into ${quoted(kept.value.text)}${reason}`);
    } else if (operation.op === 'historical') {
      for (const memory of memories) await save(memory, { ...memory.value, state: 'historical' });
      tidied.push(`Kept as history: ${memories.map(memory => quoted(memory.value.text)).join(', ')}${reason}`);
    } else if (operation.op === 'superseded') {
      // Only by a memory that is there and current, and not one of those it replaces; linked to it
      const replacementId = operation.by ? resolveShortId(operation.by, all.keys()) : null;
      const replacement = replacementId ? all.get(replacementId) : undefined;
      if (!replacement || replacement.value.state !== 'current' || ids.includes(replacement.id)) { declined++; continue; }
      for (const memory of memories) {
        await save(memory, { ...memory.value, state: 'superseded', relatedIds: [...new Set([...memory.value.relatedIds, replacement.id])].slice(0, 20) });
      }
      tidied.push(`Marked as replaced: ${memories.map(memory => quoted(memory.value.text)).join(', ')}${reason}`);
    } else if (operation.op === 'update') {
      const [memory] = memories;
      if (memories.length !== 1 || !operation.text || memory.value.kind === 'event') { declined++; continue; }
      await save(memory, { ...memory.value, text: operation.text });
      tidied.push(`Updated ${quoted(memory.value.text)} to ${quoted(operation.text)}${reason}`);
    } else {
      declined++;
    }
  }
  return { tidied, declined };
}

/**
 * The current memories in tidying order: by subject (any case; those without one last), then kind,
 * newest first within it, so memories about the same thing land in the same batch even when there
 * are more than one batch holds (MemoryDreaming.batches went by kind alone).
 */
export function tidyOrder(memories: Stored<AiMemory>[]): Stored<AiMemory>[] {
  const subjectOf = (memory: Stored<AiMemory>) => memory.value.subject?.trim().toLowerCase() ?? '';
  return [...memories].sort((first, second) => {
    const firstSubject = subjectOf(first);
    const secondSubject = subjectOf(second);
    if (!firstSubject !== !secondSubject) return firstSubject ? -1 : 1;
    return firstSubject.localeCompare(secondSubject)
      || first.value.kind.localeCompare(second.value.kind)
      || second.updatedAt.localeCompare(first.updatedAt);
  });
}

/** Whether any memory was saved after the given time (both the server's: the rows' updatedAt). */
export function memoriesChangedSince(memories: Stored<AiMemory>[], since: string | null | undefined): boolean {
  if (!since) return true;
  const sinceTime = new Date(since).getTime();
  if (Number.isNaN(sinceTime)) return true;
  return memories.some(memory => new Date(memory.updatedAt).getTime() > sinceTime);
}

/** Tidies the memories; answers what changed, in words, and every memory as it is now (no second read). */
async function tidyMemories(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names; memories: Stored<AiMemory>[]; recaps: { day: string; text: string }[];
}): Promise<{ tidied: string[]; memories: Stored<AiMemory>[]; problem?: string }> {
  const { host, info, store, names } = options;
  const all = new Map(options.memories.map(memory => [memory.id, memory]));
  const available = options.memories.filter(memory => memory.value.state === 'current');
  if (available.length < 2) return { tidied: [], memories: options.memories };
  const ordered = tidyOrder(available);
  const system = [
    fillNames(TIDY_INSTRUCTIONS, names.companion, names.person).replace('{maximum}', String(TIDY_MAX_OPERATIONS)),
    TIDY_FORMAT,
  ].join('\n\n');
  const conversations = options.recaps.slice(0, TIDY_CONVERSATIONS_READ)
    .map(recap => `- ${recap.day}: ${neutralizeNoteTags(recap.text.slice(0, 400))}`).join('\n');
  const tidied: string[] = [];
  const problems: string[] = [];
  let declined = 0;
  for (let start = 0; start < ordered.length; start += TIDY_BATCH_SIZE) {
    // As saved so far: an earlier batch may have changed a memory this one holds
    const batch = ordered.slice(start, start + TIDY_BATCH_SIZE).map(memory => all.get(memory.id) ?? memory)
      .filter(memory => memory.value.state === 'current');
    if (batch.length < 2) continue;
    const parts = [batch.map(tidyLine).join('\n')];
    const pairs = likelySame(batch);
    if (pairs.length) parts.push(`${TIDY_LIKELY_SAME_HEADING}\n${pairs.join('\n')}`);
    if (conversations) parts.push(`${TIDY_CONVERSATIONS_HEADING}\n${conversations}`);
    try {
      const { json } = await completeJson(host, info, {
        model: info.lightModel, system: [{ text: system }],
        messages: [{ role: 'user', content: [{ type: 'text', text: parts.join('\n\n') }] }],
        tools: [], maxTokens: TIDY_MAX_TOKENS, effort: 'low', aiUserId: info.aiUserId,
      }, { purpose: 'tidy' });
      const applied = await applyTidy(store, batch, tidyOperations(json), all);
      tidied.push(...applied.tidied);
      declined += applied.declined;
    } catch (error) {
      if (error instanceof AiHeldError) throw error;
      problems.push(errorMessage(error));
    }
  }
  if (declined > 0) tidied.push(`${declined} proposed change${declined === 1 ? '' : 's'} didn't pass the checks.`);
  return { tidied, memories: [...all.values()], ...(problems.length ? { problem: `Tidying memories failed: ${problems.join('; ')}` } : {}) };
}

// ---------------------------------------------------------------------------------------------
// The user summary
// ---------------------------------------------------------------------------------------------

/** The most recent entries, newest first, with no topic taking more than its share (Smith's MemorySummary.spread). */
export function spreadEntries(entries: ChroniclesEntry[], limit = SUMMARY_ENTRY_LIMIT, perTopic = SUMMARY_ENTRIES_PER_TOPIC): ChroniclesEntry[] {
  const taken = new Map<string, number>();
  const chosen: ChroniclesEntry[] = [];
  for (const entry of [...entries].sort((first, second) => second.date.localeCompare(first.date))) {
    if (chosen.length >= limit) break;
    const count = taken.get(entry.topic) ?? 0;
    if (count >= perTopic) continue;
    taken.set(entry.topic, count + 1);
    chosen.push(entry);
  }
  return chosen;
}

/** Text cut to at most `limit` characters, at the end of a sentence where there is one (MemoryDigest.endedAtSentence). */
function excerpt(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > limit / 2 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether the text already names this item as a whole word or phrase (any case). */
export function alreadyNamed(text: string, item: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeForPattern(item)}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * interestsAndBackground with what they chose in Settings added after the model's text, as they
 * gave it (Smith's MemorySummary.Chosen.lines): an "Interests, from Settings" line, then "Likes"
 * and "Dislikes". An item the model's text already names is not repeated; a list with nothing left
 * is left out. Never paraphrased: the items are aboutThemFrom's, word for word.
 */
export function withChosenInSettings(text: string | undefined, about: AboutThem | null): string | undefined {
  if (!about) return text;
  const written = (text ?? '').trim();
  const lines = (Object.keys(SUMMARY_CHOSEN_LABELS) as (keyof typeof SUMMARY_CHOSEN_LABELS)[]).flatMap(part => {
    const fresh = about[part].filter(item => !alreadyNamed(written, item));
    return fresh.length ? [`${SUMMARY_CHOSEN_LABELS[part]}: ${fresh.join(', ')}.`] : [];
  });
  if (!lines.length) return text;
  const chosen = lines.join('\n').slice(0, SECTION_MAX_LENGTH);
  const room = SECTION_MAX_LENGTH - chosen.length - 2;
  const head = written.length > room ? written.slice(0, Math.max(0, room)).trimEnd() : written;
  return head ? `${head}\n\n${chosen}` : chosen;
}

/**
 * The questionnaire's answers as the writer reads them, a line each (MemorySummary.Chosen.forWriter).
 * What they would rather not talk about is never given to the writer: it is shown to the assistant
 * on its own, and has no place in the summary.
 */
function aboutYouForWriter(about: AboutThem): string[] {
  return (Object.keys(ABOUT_YOU_LABELS) as (keyof typeof ABOUT_YOU_LABELS)[])
    .filter(part => part !== 'ratherNotTalkAbout' && about[part].length)
    .map(part => `- ${ABOUT_YOU_LABELS[part]}: ${about[part].map(neutralizeNoteTags).join(', ')}`);
}

async function writeSections(options: {
  host: SamHost; info: ProviderInfo; names: Names; now: Date; toWrite: UserSummarySection[];
  kept: Partial<Record<UserSummarySection, string>>; material: string[];
  /** Their interests, likes or dislikes from Settings will be added to interestsAndBackground after the model's text. */
  chosenAppended: boolean;
}): Promise<Partial<Record<UserSummarySection, string>>> {
  const { host, info, names } = options;
  const fill = (text: string) => fillNames(text, names.companion, names.person);
  const system = [
    fill(SUMMARY_INSTRUCTIONS.replace('{background}', SUMMARY_BACKGROUND_INSTRUCTION)).replace('{today}', longDate(options.now)),
    ...(options.chosenAppended ? [fill(SUMMARY_SETTINGS_APPENDED)] : []),
    SUMMARY_FORMAT.replace('{keys}', options.toWrite.join(', ')),
  ].join('\n\n');
  const keptLines = Object.entries(options.kept).map(([section, text]) =>
    `### ${USER_SUMMARY_SECTION_TITLES[section as UserSummarySection]}\n${neutralizeNoteTags(text ?? '')}`);
  const parts = [...options.material];
  if (keptLines.length) parts.push(`${fillNames(SUMMARY_KEPT_HEADING, names.companion, names.person)}\n${keptLines.join('\n\n')}`);
  const schema = {
    type: 'object',
    properties: Object.fromEntries(options.toWrite.map(section => [section, { type: 'string' }])),
    required: options.toWrite,
    additionalProperties: false,
  };
  const { json } = await completeJson(host, info, {
    model: info.model, system: [{ text: system }],
    messages: [{ role: 'user', content: [{ type: 'text', text: parts.join('\n\n') }] }],
    tools: [], maxTokens: SUMMARY_MAX_TOKENS, effort: 'low', jsonSchema: schema, aiUserId: info.aiUserId,
  }, { purpose: 'dailySummary' });
  if (!json) throw new Error('the summary the model wrote couldn\'t be read');
  const sections: Partial<Record<UserSummarySection, string>> = {};
  for (const section of options.toWrite) {
    const value = json[section];
    if (typeof value === 'string' && value.trim()) sections[section] = value.trim().slice(0, SECTION_MAX_LENGTH);
  }
  return sections;
}

type StoredSummary = Awaited<ReturnType<AiStore['userSummary']>>;
type Recap = { day: string; text: string };

/** What a run that stopped answers. */
const stopped = (problem: string, recapped = 0, titled = 0, tidied: string[] = []): DailySummaryResult =>
  ({ ok: false, problem, tidied, recapped, titled });

/**
 * The stored summary. One that doesn't open with its associated data (the store's SealError: it was
 * tampered with, rolled back or swapped) can't be trusted or kept, and a new one is written in its
 * place. Any other failure to read it (the network, the key not available yet) stops the run, so a
 * summary with sections the person wrote is never replaced because of a passing error.
 */
async function readStoredSummary(store: AiStore, problems: string[]): Promise<
  { existing: StoredSummary; unreadableVersion: number } | { failure: DailySummaryResult }
> {
  try {
    return { existing: await store.userSummary(), unreadableVersion: 0 };
  } catch (error) {
    if (!(error instanceof SealError)) return { failure: stopped(`The summary couldn't be read: ${errorMessage(error)}`) };
    problems.push(`The last summary couldn't be opened and was replaced (${error.message}).`);
    return { existing: null, unreadableVersion: await store.userSummaryVersion() };
  }
}

/** Step 0: conversations brought up to date (recaps, then titles); answers every conversation that opened. */
async function conversationsStep(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names; problems: string[];
}): Promise<{ conversations: OpenedConversation[]; recapped: number; titled: number }> {
  const { store, problems } = options;
  try {
    const upToDate = await bringConversationsUpToDate(options);
    problems.push(...upToDate.problems);
    return upToDate;
  } catch (error) {
    if (error instanceof AiHeldError) throw error;
    problems.push(`Conversations couldn't be brought up to date: ${errorMessage(error)}`);
    const opened = await openAll(store);
    const unopened = unopenedProblem(opened.unreadable);
    if (unopened) problems.push(unopened);
    return { conversations: opened.conversations, recapped: 0, titled: 0 };
  }
}

/** The recaps of the most recent conversations that have one, newest first (none of a chat had with memory off). */
function recentRecaps(conversations: OpenedConversation[]): Recap[] {
  return [...conversations]
    .sort((first, second) => conversationTime(second.row).localeCompare(conversationTime(first.row)))
    .filter(conversation => conversation.value.summary.trim() && !conversation.value.memoryOff)
    .slice(0, Math.max(TIDY_CONVERSATIONS_READ, SUMMARY_CONVERSATIONS_READ))
    .map(conversation => ({ day: conversationTime(conversation.row).slice(0, 10), text: conversation.value.summary.trim() }));
}

/**
 * Step 1: the memories, tidied unless none changed since the summary was last saved (`lastSaved`,
 * the summary row's updatedAt: the server's time, as the memories' are). Answers the current ones.
 */
async function memoriesStep(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names; recaps: Recap[]; lastSaved: string | undefined; problems: string[];
}): Promise<{ current: Stored<AiMemory>[]; tidied: string[] }> {
  const { store, problems } = options;
  const read = await store.memories();
  if (read.unreadable > 0) {
    problems.push(`${read.unreadable} memor${read.unreadable === 1 ? 'y' : 'ies'} couldn't be opened and ${read.unreadable === 1 ? 'was' : 'were'} left out.`);
  }
  let memories = read.memories;
  let tidied: string[] = [];
  if (memoriesChangedSince(memories, options.lastSaved)) {
    const tidy = await tidyMemories({ ...options, memories });
    if (tidy.problem) problems.push(tidy.problem);
    tidied = tidy.tidied;
    memories = tidy.memories;
  }
  return { current: memories.filter(memory => memory.value.state === 'current'), tidied };
}

/** Their questionnaire answers, or null when none (a failure to read them is a problem, not a stop). */
async function readAboutThem(host: SamHost, names: Names, problems: string[]): Promise<AboutThem | null> {
  try {
    const answers = await host.aboutYou();
    const about = answers ? aboutThemFrom(answers) : null;
    return about && !isAboutThemEmpty(about) ? about : null;
  } catch (error) {
    problems.push(`Written without what they told ${names.companion} about themselves (couldn't read it: ${errorMessage(error)})`);
    return null;
  }
}

/**
 * Step 2: what the writer is given: what they told Sam in Settings (not what they'd rather not talk
 * about), every current memory (not a subject they turned down), the recent conversations, and,
 * with access, their Chronicles. `usedChronicles`: whether any Chronicles material went in.
 */
async function materialStep(options: {
  host: SamHost; names: Names; about: AboutThem | null; current: Stored<AiMemory>[]; recaps: Recap[]; problems: string[];
}): Promise<{ material: string[]; usedChronicles: boolean }> {
  const { host, names, about, problems } = options;
  const material: string[] = [];
  const told = about ? aboutYouForWriter(about) : [];
  if (told.length) material.push(`${fillNames(SUMMARY_ABOUT_YOU_HEADING, names.companion, names.person)}\n${told.join('\n')}`);
  const memories = options.current.filter(memory => !isRatherNot(memory.value.tags));
  if (memories.length) {
    const newestFirst = [...memories].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt)).slice(0, SUMMARY_MEMORY_LIMIT);
    material.push(`${fillNames(SUMMARY_MEMORIES_HEADING, names.companion, names.person)}\n${newestFirst.map(memory =>
      `- (${memory.value.kind}${memory.value.subject ? `; ${memory.value.subject}` : ''}${memory.value.occurredAt ? `; ${memory.value.occurredAt.slice(0, 10)}` : ''}) ${neutralizeNoteTags(memory.value.text)}`).join('\n')}`);
  }
  const recaps = options.recaps.slice(0, SUMMARY_CONVERSATIONS_READ);
  if (recaps.length) {
    material.push(`${fillNames(SUMMARY_CONVERSATIONS_HEADING, names.companion, names.person)}\n${recaps.map(recap => `- ${recap.day}: ${neutralizeNoteTags(recap.text)}`).join('\n')}`);
  }
  let usedChronicles = false;
  const chronicles = host.chronicles;
  if (chronicles) {
    const read = async (label: string, heading: string, work: () => Promise<string>) => {
      try {
        const text = (await work()).trim();
        if (text) { material.push(`${heading}\n${neutralizeNoteTags(text)}`); usedChronicles = true; }
      } catch (error) {
        problems.push(`Written without ${label} (couldn't read it: ${errorMessage(error)})`);
      }
    };
    await read('recent entries', SUMMARY_ENTRIES_HEADING, async () =>
      spreadEntries(await chronicles.recentEntries({ days: SUMMARY_ENTRY_DAYS, limit: SUMMARY_ENTRY_READ }))
        .map(entry => `- ${entry.date}${entry.topic ? ` · ${entry.topic}` : ''}: ${excerpt(entry.text, SUMMARY_ENTRY_EXCERPT)}`).join('\n'));
    await read('today', SUMMARY_TODAY_HEADING, () => chronicles.today());
    await read('goals', SUMMARY_GOALS_HEADING, () => chronicles.goals());
    if (chronicles.vision) await read('their vision', SUMMARY_VISION_HEADING, () => chronicles.vision!());
    await read('health', SUMMARY_HEALTH_HEADING, () => chronicles.health());
    await read('their topics', SUMMARY_TOPICS_HEADING, async () =>
      (await chronicles.topics()).slice(0, SUMMARY_TOPIC_LIMIT).map(topic => topic.name).filter(Boolean).join(', '));
  }
  return { material, usedChronicles };
}

/**
 * Step 3: the sections Sam writes, then what they chose in Settings added to interestsAndBackground.
 * Answers a problem instead when there was nothing to write from or the model wrote no section: then
 * nothing is saved and the last summary stays as it is. With nothing to write from while the last
 * summary holds Chronicles material this run didn't read (`dropsChronicles`), nothing is written
 * and the save drops Sam's sections, so what is no longer shared isn't kept.
 */
async function writeStep(options: {
  host: SamHost; info: ProviderInfo; names: Names; now: Date; existing: StoredSummary; material: string[]; about: AboutThem | null;
  dropsChronicles: boolean;
}): Promise<{ written: Partial<Record<UserSummarySection, string>> } | { problem: string } | { nothingYet: true }> {
  const { existing, about } = options;
  const edited = existing?.value.editedSections ?? [];
  const kept: Partial<Record<UserSummarySection, string>> = {};
  for (const section of edited) {
    const text = existing?.value.sections[section];
    if (text !== undefined) kept[section] = text;
  }
  const toWrite = USER_SUMMARY_SECTIONS.filter(section => !edited.includes(section));
  // Every section is the person's: nothing to write, and what is saved is theirs as it is
  if (toWrite.length === 0) return { written: {} };
  if (options.material.length === 0) {
    // A new account: nothing to write from and no summary yet is not a failure
    if (!existing) return { nothingYet: true };
    return options.dropsChronicles ? { written: {} } : { problem: 'There is nothing yet to write the summary from; the last summary is kept.' };
  }
  const chosenAppended = !!about && (about.interests.length + about.likes.length + about.dislikes.length) > 0
    && toWrite.includes('interestsAndBackground');
  let written: Partial<Record<UserSummarySection, string>>;
  try {
    written = await writeSections({ ...options, toWrite, kept, chosenAppended });
  } catch (error) {
    if (error instanceof AiHeldError) throw error;
    return { problem: `The summary couldn't be written: ${errorMessage(error)}` };
  }
  if (Object.keys(written).length === 0) return { problem: 'The summary came back without any section; the last summary is kept.' };
  // What they chose in Settings, after the model's text, as they gave it (not when they wrote the section themselves)
  if (toWrite.includes('interestsAndBackground')) {
    const background = withChosenInSettings(written.interestsAndBackground, about);
    if (background) written.interestsAndBackground = background;
  }
  return { written };
}

/**
 * The sections to save over `base` (the summary as stored now): the previous text of each of Sam's
 * sections (when `carryOver`), what was written in its place, and every section the person wrote
 * exactly as they wrote it.
 */
export function sectionsToSave(base: AiUserSummary | null, written: Partial<Record<UserSummarySection, string>>, carryOver: boolean): AiUserSummary['sections'] {
  const sections: AiUserSummary['sections'] = {};
  if (carryOver && base) {
    for (const section of samsSections(base)) {
      const previous = base.sections[section];
      if (previous?.trim()) sections[section] = previous;
    }
  }
  Object.assign(sections, written);
  for (const section of base?.editedSections ?? []) {
    const text = base?.sections[section];
    if (text !== undefined) sections[section] = text;
    else delete sections[section];
  }
  return sections;
}

/**
 * Step 4: saves the summary on the version there now. The person edited a section meanwhile (a
 * version conflict): their edit is kept, on the version there then. A previous text is carried
 * over only when it can't hold Chronicles material that this run didn't read.
 */
async function saveStep(options: {
  store: AiStore; existing: StoredSummary; unreadableVersion: number; written: Partial<Record<UserSummarySection, string>>;
  usedChronicles: boolean; compiledAt: string;
}): Promise<AiUserSummary['sections']> {
  const { store } = options;
  let base = options.existing;
  for (let attempt = 1; ; attempt++) {
    const carryOver = !(base?.value.usedChronicles && !options.usedChronicles);
    const sections = sectionsToSave(base?.value ?? null, options.written, carryOver);
    const summary: AiUserSummary = { sections, editedSections: base?.value.editedSections ?? [], usedChronicles: options.usedChronicles };
    try {
      await store.putUserSummary((base?.version ?? options.unreadableVersion) + 1, summary, options.compiledAt);
      return sections;
    } catch (error) {
      if (!(error instanceof StoreError && error.code === AI_VERSION_CONFLICT) || attempt >= SAVE_ATTEMPTS) throw error;
      base = await store.userSummary();
    }
  }
}

export async function runDailySummary(host: SamHost, options: { force?: boolean } = {}): Promise<DailySummaryResult> {
  const settings = await host.assistant();
  if (settings.mode !== 'extended') return stopped(AI_STORE_NOT_ENABLED);
  const now = host.now();
  const store = new AiStore(host);
  const problems: string[] = [];
  const stored = await readStoredSummary(store, problems);
  if ('failure' in stored) return stored.failure;
  const { existing, unreadableVersion } = stored;
  if (!options.force && existing && !isSummaryDue(existing.compiledAt, now) && !summaryNeedsRewrite(existing.value, host.chronicles !== null)) {
    return { ok: true, compiledAt: existing.compiledAt, sections: existing.value.sections, tidied: [], recapped: 0, titled: 0 };
  }
  const hold = await host.aiHold();
  if (hold) return stopped(hold);

  let recapped = 0;
  let titled = 0;
  let tidied: string[] = [];
  const withProblems = (problem: string) => `${problem}${problems.length ? ` ${problems.join(' ')}` : ''}`;
  try {
    const info = await host.provider();
    const names = namesFor(settings.name, (await host.personName()) ?? undefined);
    const upToDate = await conversationsStep({ host, info, store, names, problems });
    ({ recapped, titled } = upToDate);
    const recaps = recentRecaps(upToDate.conversations);
    const memories = await memoriesStep({ host, info, store, names, recaps, lastSaved: existing?.updatedAt, problems });
    tidied = memories.tidied;
    const about = await readAboutThem(host, names, problems);
    const { material, usedChronicles } = await materialStep({ host, names, about, current: memories.current, recaps, problems });
    const dropsChronicles = !!existing?.value.usedChronicles && !usedChronicles;
    const outcome = await writeStep({ host, info, names, now, existing, material, about, dropsChronicles });
    if ('problem' in outcome) return stopped(withProblems(outcome.problem), recapped, titled, tidied);
    if ('nothingYet' in outcome) return { ok: problems.length === 0, ...(problems.length ? { problem: problems.join(' ') } : {}), tidied, recapped, titled };
    const compiledAt = now.toISOString();
    const sections = await saveStep({ store, existing, unreadableVersion, written: outcome.written, usedChronicles, compiledAt });
    return {
      ok: problems.length === 0,
      ...(problems.length ? { problem: problems.join(' ') } : {}),
      compiledAt,
      sections,
      tidied,
      recapped,
      titled,
    };
  } catch (error) {
    if (error instanceof AiHeldError) return stopped(error.message, recapped, titled, tidied);
    return stopped(withProblems(`The summary couldn't be written: ${errorMessage(error)}`), recapped, titled, tidied);
  }
}

/**
 * Drops what the stored summary may hold from Chronicles: every section Sam wrote, when it was
 * written with Chronicles material. The sections the person wrote stay as they are. The summary is
 * then written again on the next run (summaryNeedsRewrite). For when the person changes what is
 * hidden from AI, or turns Chronicles access off: it needs no model call, so it works whatever the
 * AI hold. Answers whether anything was dropped.
 */
export async function forgetChroniclesInSummary(host: SamHost): Promise<boolean> {
  if ((await host.assistant()).mode !== 'extended') return false;
  const store = new AiStore(host);
  for (let attempt = 1; ; attempt++) {
    const existing = await store.userSummary();
    if (!existing || !existing.value.usedChronicles) return false;
    const sections: AiUserSummary['sections'] = {};
    for (const section of existing.value.editedSections) {
      const text = existing.value.sections[section];
      if (text !== undefined) sections[section] = text;
    }
    try {
      await store.putUserSummary(existing.version + 1, { sections, editedSections: existing.value.editedSections, usedChronicles: false }, existing.compiledAt);
      return true;
    } catch (error) {
      if (!(error instanceof StoreError && error.code === AI_VERSION_CONFLICT) || attempt >= SAVE_ATTEMPTS) throw error;
    }
  }
}
