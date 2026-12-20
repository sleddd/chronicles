/**
 * The daily summary (Extended only): due when the stored summary was compiled on an earlier local
 * day (or there is none), or when forced ("Update now").
 *  0. Brings conversations up to date (summary/conversations.ts): recaps that are missing or behind
 *     the last turn are written (at most 25 a run, newest first), and conversations without a
 *     title get one from the light model. Never a conversation the person edited.
 *  1. Tidies memories with the light model (Smith's MemoryDreaming / MemoryMaintenance: merge
 *     duplicates, retire what is outdated, correct what changed). The model proposes; every
 *     proposal is checked here, and a memory the person wrote or edited is never changed.
 *  2. Writes the user summary's sections (Smith's MemorySummary: all of Chronicles is the
 *     assistant's memory, the saved memories only what it wrote down) from what they told the
 *     assistant in Settings (the questionnaire), every current memory, the last 10 conversation
 *     recaps and, only when the host gives Chronicles access, their entries from the last 14 days
 *     (spread across topics, capped), today, goals and vision, health and the list of their topics.
 *     interestsAndBackground is a lasting profile of who they are; their interests, likes and
 *     dislikes from Settings are then added to it by the code, as they gave them (never left to the
 *     model). Sections the person edited are kept exactly as they are.
 * If writing the summary fails, the last good one stays and the problem is returned. A part that
 * failed while the summary was still written (a recap or title, tidying, a Chronicles read) is
 * returned as the problem too, with ok false; what the other parts did stands.
 */
import {
  AI_STORE_NOT_ENABLED, AI_VERSION_CONFLICT, aboutThemFrom, isAboutThemEmpty, USER_SUMMARY_SECTIONS, type AboutThem, type AiMemory,
  type AiUserSummary, type UserSummarySection,
} from '@chronicles/shared';
import type { ChroniclesEntry, DailySummaryResult, ProviderInfo, SamHost, Stored } from '../contract.js';
import { completeText } from '../providers/index.js';
import {
  SUMMARY_ABOUT_YOU_HEADING, SUMMARY_BACKGROUND_INSTRUCTION, SUMMARY_CHOSEN_LABELS, SUMMARY_CONVERSATIONS_HEADING, SUMMARY_ENTRIES_HEADING,
  SUMMARY_FORMAT, SUMMARY_GOALS_HEADING, SUMMARY_HEALTH_HEADING, SUMMARY_INSTRUCTIONS, SUMMARY_KEPT_HEADING, SUMMARY_MEMORIES_HEADING,
  SUMMARY_SETTINGS_APPENDED, SUMMARY_TODAY_HEADING, SUMMARY_TOPICS_HEADING, SUMMARY_VISION_HEADING, TIDY_CONVERSATIONS_HEADING,
  ABOUT_YOU_LABELS,
  TIDY_FORMAT, TIDY_INSTRUCTIONS, TIDY_LIKELY_SAME_HEADING, TIDY_WRITTEN_BY_PERSON, USER_SUMMARY_SECTION_TITLES,
} from '../prompts/pipelineTexts.js';
import { namesFor, type Names } from '../prompts/systemPrompt.js';
import { isRatherNot } from '../prompts/extendedPrompt.js';
import { AiStore, SealError, StoreError } from '../store/aiStore.js';
import { resolveShortId, shortId } from '../util/ids.js';
import { errorMessage, fillNames, firstJsonObject, neutralizeNoteTags, wordOverlap } from '../util/text.js';
import { conversationTime, localDayKey, longDate } from '../util/time.js';
import { AiHeldError } from '../providers/index.js';
import { bringConversationsUpToDate } from './conversations.js';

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

export function isSummaryDue(compiledAt: string | null | undefined, now: Date): boolean {
  if (!compiledAt) return true;
  const compiled = new Date(compiledAt);
  if (Number.isNaN(compiled.getTime())) return true;
  return localDayKey(compiled) < localDayKey(now);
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

function tidyOperations(answer: string): TidyOperation[] {
  const parsed = firstJsonObject(answer);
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

/** Applies checked tidying operations to one batch; returns what changed, in words, and how many were turned down. */
async function applyTidy(store: AiStore, batch: Stored<AiMemory>[], operations: TidyOperation[]): Promise<{ tidied: string[]; declined: number }> {
  const byId = new Map(batch.map(memory => [memory.id, memory]));
  const tidied: string[] = [];
  let declined = 0;
  const save = async (memory: Stored<AiMemory>, value: AiMemory) => {
    const saved = await store.putMemory(memory.id, memory.version + 1, value);
    byId.set(saved.id, saved);
  };
  for (const operation of operations) {
    const ids = operation.ids.map(id => resolveShortId(id, byId.keys()));
    const targets = ids.map(id => (id ? byId.get(id) : undefined));
    if (targets.some(target => !target) || new Set(ids).size !== ids.length) { declined++; continue; }
    const memories = targets as Stored<AiMemory>[];
    // Never a memory the person wrote or edited, nor a subject they turned down (only their own words retire one)
    if (memories.some(memory => memory.value.editedByPerson || memory.value.source === 'person' || isRatherNot(memory.value.tags))) { declined++; continue; }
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
    } else if (operation.op === 'historical' || operation.op === 'superseded') {
      for (const memory of memories) await save(memory, { ...memory.value, state: operation.op });
      const label = operation.op === 'historical' ? 'Kept as history' : 'Marked as replaced';
      tidied.push(`${label}: ${memories.map(memory => quoted(memory.value.text)).join(', ')}${reason}`);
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

async function tidyMemories(options: {
  host: SamHost; info: ProviderInfo; store: AiStore; names: Names; memories: Stored<AiMemory>[]; recaps: { day: string; text: string }[];
}): Promise<{ tidied: string[]; problem?: string }> {
  const { host, info, store, names } = options;
  const available = options.memories.filter(memory => memory.value.state === 'current');
  if (available.length < 2) return { tidied: [] };
  // Each kind together, newest first within it (MemoryDreaming.batches)
  const ordered = [...available].sort((first, second) =>
    first.value.kind.localeCompare(second.value.kind) || second.updatedAt.localeCompare(first.updatedAt));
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
    const batch = ordered.slice(start, start + TIDY_BATCH_SIZE);
    if (batch.length < 2) continue;
    const parts = [batch.map(tidyLine).join('\n')];
    const pairs = likelySame(batch);
    if (pairs.length) parts.push(`${TIDY_LIKELY_SAME_HEADING}\n${pairs.join('\n')}`);
    if (conversations) parts.push(`${TIDY_CONVERSATIONS_HEADING}\n${conversations}`);
    try {
      const { text } = await completeText(host, info, {
        model: info.lightModel, system: [{ text: system }],
        messages: [{ role: 'user', content: [{ type: 'text', text: parts.join('\n\n') }] }],
        tools: [], maxTokens: TIDY_MAX_TOKENS, effort: 'low', aiUserId: info.aiUserId,
      }, { purpose: 'tidy' });
      const applied = await applyTidy(store, batch, tidyOperations(text));
      tidied.push(...applied.tidied);
      declined += applied.declined;
    } catch (error) {
      problems.push(errorMessage(error));
    }
  }
  if (declined > 0) tidied.push(`${declined} proposed change${declined === 1 ? '' : 's'} didn't pass the checks.`);
  return { tidied, ...(problems.length ? { problem: `Tidying memories failed: ${problems.join('; ')}` } : {}) };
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
function alreadyNamed(text: string, item: string): boolean {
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

/** The questionnaire's answers as the writer reads them, a line each (MemorySummary.Chosen.forWriter, with what they'd rather not talk about). */
function aboutYouForWriter(about: AboutThem): string[] {
  return (Object.keys(ABOUT_YOU_LABELS) as (keyof typeof ABOUT_YOU_LABELS)[])
    .filter(part => about[part].length)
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
  const { text } = await completeText(host, info, {
    model: info.model, system: [{ text: system }],
    messages: [{ role: 'user', content: [{ type: 'text', text: parts.join('\n\n') }] }],
    tools: [], maxTokens: SUMMARY_MAX_TOKENS, effort: 'low', jsonSchema: schema, aiUserId: info.aiUserId,
  }, { purpose: 'dailySummary' });
  const parsed = firstJsonObject(text);
  if (!parsed) throw new Error('the summary the model wrote couldn\'t be read');
  const sections: Partial<Record<UserSummarySection, string>> = {};
  for (const section of options.toWrite) {
    const value = parsed[section];
    if (typeof value === 'string' && value.trim()) sections[section] = value.trim().slice(0, SECTION_MAX_LENGTH);
  }
  return sections;
}

export async function runDailySummary(host: SamHost, options: { force?: boolean } = {}): Promise<DailySummaryResult> {
  const settings = await host.assistant();
  if (settings.mode !== 'extended') return { ok: false, problem: AI_STORE_NOT_ENABLED, tidied: [], recapped: 0, titled: 0 };
  const now = host.now();
  const store = new AiStore(host);
  let existing: Awaited<ReturnType<AiStore['userSummary']>>;
  const problems: string[] = [];
  let unreadableVersion = 0;
  try {
    existing = await store.userSummary();
  } catch (error) {
    if (!(error instanceof SealError)) return { ok: false, problem: `The summary couldn't be read: ${errorMessage(error)}`, tidied: [], recapped: 0, titled: 0 };
    // A summary that doesn't open can't be trusted or kept: a new one is written in its place
    existing = null;
    unreadableVersion = await store.userSummaryVersion();
    problems.push(`The last summary couldn't be opened and was replaced (${error.message}).`);
  }
  if (!options.force && existing && !isSummaryDue(existing.compiledAt, now)) {
    return { ok: true, compiledAt: existing.compiledAt, sections: existing.value.sections, tidied: [], recapped: 0, titled: 0 };
  }
  const hold = await host.aiHold();
  if (hold) return { ok: false, problem: hold, tidied: [], recapped: 0, titled: 0 };

  let recapped = 0;
  let titled = 0;
  try {
    const info = await host.provider();
    const names = namesFor(settings.name, (await host.personName()) ?? undefined);

    // 0. Conversations up to date: recaps, then titles
    try {
      const upToDate = await bringConversationsUpToDate({ host, info, store, names });
      ({ recapped, titled } = upToDate);
      problems.push(...upToDate.problems);
    } catch (error) {
      if (error instanceof AiHeldError) return { ok: false, problem: error.message, tidied: [], recapped, titled };
      problems.push(`Conversations couldn't be brought up to date: ${errorMessage(error)}`);
    }

    // The last conversations' recaps, newest first
    const rows = (await store.conversationRows())
      .sort((first, second) => conversationTime(second).localeCompare(conversationTime(first)));
    const recaps: { day: string; text: string }[] = [];
    for (const row of rows) {
      if (recaps.length >= TIDY_CONVERSATIONS_READ) break;
      try {
        const opened = await store.openConversation(row);
        if (opened.value.summary.trim()) recaps.push({ day: conversationTime(row).slice(0, 10), text: opened.value.summary.trim() });
      } catch { /* a conversation that doesn't open is left out */ }
    }

    // 1. Tidy
    const { memories: before } = await store.memories();
    const tidy = await tidyMemories({ host, info, store, names, memories: before, recaps });
    if (tidy.problem) problems.push(tidy.problem);
    const { memories } = await store.memories();
    const current = memories.filter(memory => memory.value.state === 'current');

    // 2. The material: what they told Sam in Settings, every current memory, the recent conversations, and their Chronicles
    const material: string[] = [];
    let about: AboutThem | null = null;
    try {
      const answers = await host.aboutYou();
      about = answers ? aboutThemFrom(answers) : null;
      if (about && isAboutThemEmpty(about)) about = null;
    } catch (error) {
      problems.push(`Written without what they told ${names.companion} about themselves (couldn't read it: ${errorMessage(error)})`);
    }
    if (about) material.push(`${fillNames(SUMMARY_ABOUT_YOU_HEADING, names.companion, names.person)}\n${aboutYouForWriter(about).join('\n')}`);
    if (current.length) {
      const newestFirst = [...current].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt)).slice(0, SUMMARY_MEMORY_LIMIT);
      material.push(`${fillNames(SUMMARY_MEMORIES_HEADING, names.companion, names.person)}\n${newestFirst.map(memory =>
        `- (${memory.value.kind}${memory.value.subject ? `; ${memory.value.subject}` : ''}${memory.value.occurredAt ? `; ${memory.value.occurredAt.slice(0, 10)}` : ''}) ${neutralizeNoteTags(memory.value.text)}`).join('\n')}`);
    }
    const recentRecaps = recaps.slice(0, SUMMARY_CONVERSATIONS_READ);
    if (recentRecaps.length) {
      material.push(`${fillNames(SUMMARY_CONVERSATIONS_HEADING, names.companion, names.person)}\n${recentRecaps.map(recap => `- ${recap.day}: ${neutralizeNoteTags(recap.text)}`).join('\n')}`);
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

    // 3. Write, keeping the person's sections as they are
    const edited = existing?.value.editedSections ?? [];
    const kept: Partial<Record<UserSummarySection, string>> = {};
    for (const section of edited) {
      const text = existing?.value.sections[section];
      if (text !== undefined) kept[section] = text;
    }
    const toWrite = USER_SUMMARY_SECTIONS.filter(section => !edited.includes(section));
    let written: Partial<Record<UserSummarySection, string>> = {};
    if (material.length > 0 && toWrite.length > 0) {
      try {
        const chosenAppended = !!about && (about.interests.length + about.likes.length + about.dislikes.length) > 0
          && toWrite.includes('interestsAndBackground');
        written = await writeSections({ host, info, names, now, toWrite, kept, material, chosenAppended });
      } catch (error) {
        return { ok: false, problem: `The summary couldn't be written: ${errorMessage(error)}${problems.length ? ` ${problems.join(' ')}` : ''}`, tidied: tidy.tidied, recapped, titled };
      }
    }
    // What they chose in Settings, after the model's text, as they gave it (not when they wrote the section themselves)
    if (toWrite.includes('interestsAndBackground')) {
      const background = withChosenInSettings(written.interestsAndBackground, about);
      if (background) written.interestsAndBackground = background;
    }
    const compiledAt = now.toISOString();
    const save = async (base: typeof existing) => {
      const baseEdited = base?.value.editedSections ?? [];
      const sections: AiUserSummary['sections'] = { ...written };
      for (const section of baseEdited) {
        const text = base?.value.sections[section];
        if (text !== undefined) sections[section] = text;
        else delete sections[section];
      }
      const summary: AiUserSummary = { sections, editedSections: baseEdited, usedChronicles };
      await store.putUserSummary((base?.version ?? unreadableVersion) + 1, summary, compiledAt);
      return sections;
    };
    let sections: AiUserSummary['sections'];
    try {
      sections = await save(existing);
    } catch (error) {
      // The person edited a section meanwhile: their edit is kept, on the version there now
      if (!(error instanceof StoreError && error.code === AI_VERSION_CONFLICT)) throw error;
      sections = await save(await store.userSummary());
    }
    return {
      ok: problems.length === 0,
      ...(problems.length ? { problem: problems.join(' ') } : {}),
      compiledAt,
      sections,
      tidied: tidy.tidied,
      recapped,
      titled,
    };
  } catch (error) {
    return { ok: false, problem: `The summary couldn't be written: ${errorMessage(error)}${problems.length ? ` ${problems.join(' ')}` : ''}`, tidied: [], recapped, titled };
  }
}
