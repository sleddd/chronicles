/**
 * The one-time move of what the assistant kept before its AI store: Smith's "AI Memory" topic (and its older
 * topics, and its letters in a topic called "Letters") and saved chats ("Saved Chats", and older Journal entries
 * tagged "saved chat"), into the AI store (Extended only). Plan: docs/SAM_HARNESS_PLAN.md, "Moving what exists".
 *
 * Three steps, never combined:
 *  1. `planLegacyMove` reads the entries already open in this tab (nothing is fetched) and works out what moves
 *     and what stays, with counts.
 *  2. `runMove` writes the records through Sam (`sam.store.importLegacy`): stable ids, so moving again skips what
 *     is already there and finishes what was cut short.
 *  3. `removeOld` deletes, through the app's own delete paths, only the entries whose record is now in the AI
 *     store (moved, or found already there), then each of their topics left with no entries. Reminders, change
 *     records, anything kept from AI and anything that didn't read stay in Chronicles.
 * Kept from AI: an entry hidden from AI (its own switch, or a topic on the "Don't share with AI" list) is never
 * moved into the assistant's store; it stays, and is counted.
 */
import type { DecryptedPost } from '@shared/crypto/types';
import type { LegacyImportBatch, LegacyImportResult, Sam } from '@chronicles/sam';
import type { Topic } from '../types/topics.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { topics as topicsApi } from './api.js';
import { deleteEntriesWithImages } from '../utils/entryActions.js';
import {
  ENTRY_ID_PREFIX, SMITH_ASSISTANT_NAMES, conversationFromSummary, entryTags, isJournalTopic, isLegacyLettersTopic, isSavedChatsTopic,
  letterFromSmith, memoryFromDontLearn, memoryFromFact, memoryIdFromEntry, parseSavedChat, problemWith, readSmithEntry, sameTag,
  smithEntryKind, uuidFromEntry, whichSmithTopic, type SmithRecord,
} from '../utils/smithRecords.js';

export type MovedKind = 'memory' | 'letter' | 'summary' | 'savedChat';

/** An entry that can't be moved, and why: it stays in Chronicles. */
export interface StayingEntry { entryId: number; detail: string }

export interface LegacyMovePlan {
  /** What goes to sam.store.importLegacy. */
  batch: LegacyImportBatch;
  counts: { memories: number; letters: number; summaries: number; savedChats: number };
  /** What stays in Chronicles: reminders and change records (the AI store has no place for them), entries kept
   *  from AI, and entries that can't be moved (not a transcript, too long, an older copy with other words…). */
  staying: { reminders: number; changes: number; keptFromAi: number; cantMove: StayingEntry[] };
  /** Every entry behind each record moved (a record and its identical copies), by record key (`kind:id`). */
  entriesByRecord: Record<string, number[]>;
  /** The topics the moved entries are in: removed once nothing is left in them (never the Journal). */
  topicIds: number[];
}

export interface PlanInput {
  entries: readonly DecryptedPost[];
  topics: readonly Topic[];
  /** The assistant's name now (its transcripts' label); "Sam" and "Smith" are always read too. */
  assistantName: string;
  /** "Don't share with AI": the entry's own switch or its topic (services/aiPrivacy isHiddenFromAi). */
  hiddenFromAi: (metadata: Record<string, unknown>) => boolean;
}

const topicIdOf = (metadata: Record<string, unknown> | null | undefined): number | null => {
  const raw = metadata?._taxonomyId;
  return typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : null;
};

const asDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

const recordKey = (kind: 'memories' | 'letters' | 'conversations', id: string) => `${kind}:${id}`;

const UNREADABLE_CONTENT = '[Decryption failed]';

/** True for an entry that would be moved as a saved chat (where it is, and what it is), before reading its text. */
function looksLikeSavedChat(entry: DecryptedPost, topicName: string | null): boolean {
  const metadata = entry.metadata ?? {};
  if (isSavedChatsTopic(topicName)) return true;
  if (metadata._widgetType === 'saved-chat') return true;
  const customFields = metadata._customFields && typeof metadata._customFields === 'object' ? metadata._customFields as Record<string, unknown> : {};
  return (topicName === null || isJournalTopic(topicName)) && entryTags(customFields).some(tag => sameTag(tag, 'saved chat'));
}

/** Where an entry stands for the move, from its topic and fields alone: one of Smith's, a saved chat, or neither. */
function legacyEntryPlace(entry: DecryptedPost, topicNames: Map<number, string>): {
  metadata: Record<string, unknown>; topicId: number | null; topicName: string | null; smithTopic: string | null; savedChat: boolean; legacy: boolean;
} {
  const metadata = (entry.metadata ?? {}) as Record<string, unknown>;
  const topicId = topicIdOf(metadata);
  const topicName = topicId !== null ? topicNames.get(topicId) ?? null : null;
  const smithTopic = whichSmithTopic(topicName);
  const customFields = metadata._customFields && typeof metadata._customFields === 'object' ? metadata._customFields as Record<string, unknown> : {};
  const smithMadeLetter = isLegacyLettersTopic(topicName) && typeof customFields.smithKind === 'string';
  const savedChat = !smithTopic && !smithMadeLetter && looksLikeSavedChat(entry, topicName);
  return { metadata, topicId, topicName, smithTopic, savedChat, legacy: !!smithTopic || smithMadeLetter || savedChat };
}

/**
 * Quick, before any planning: how many entries may move (saved chats, and Smith's records that aren't change
 * records or reminders, not hidden from AI). Reads only where each entry is and its fields, never its text, so
 * the card can show itself without working out the whole move (planLegacyMove), which waits until it's opened.
 */
export function legacyMoveCandidates(input: PlanInput): number {
  const topicNames = new Map(input.topics.map(topic => [topic.id, topic.name]));
  let count = 0;
  for (const entry of input.entries) {
    const place = legacyEntryPlace(entry, topicNames);
    if (!place.legacy || input.hiddenFromAi(place.metadata)) continue;
    if (!place.savedChat) {
      const customFields = place.metadata._customFields && typeof place.metadata._customFields === 'object' ? place.metadata._customFields as Record<string, unknown> : {};
      const kind = smithEntryKind(place.smithTopic ?? place.topicName ?? '', customFields);
      if (kind === 'change' || kind === 'reminder') continue;
    }
    count++;
  }
  return count;
}

/** Step 1: what moves and what stays, from the entries open in this tab. Pure. */
export function planLegacyMove(input: PlanInput): LegacyMovePlan {
  const topicNames = new Map(input.topics.map(topic => [topic.id, topic.name]));
  const assistantNames = [input.assistantName, ...SMITH_ASSISTANT_NAMES];
  const plan: LegacyMovePlan = {
    batch: { memories: [], letters: [], conversations: [] },
    counts: { memories: 0, letters: 0, summaries: 0, savedChats: 0 },
    staying: { reminders: 0, changes: 0, keptFromAi: 0, cantMove: [] },
    entriesByRecord: {},
    topicIds: [],
  };
  const topicsUsed = new Set<number>();

  // Smith's records first, each with its entry; then shaped (the ids memories are stored under are needed for links)
  const smithRecords: { record: SmithRecord; entry: DecryptedPost; topicId: number | null }[] = [];
  for (const entry of input.entries) {
    const { metadata, topicId, topicName, smithTopic, savedChat, legacy } = legacyEntryPlace(entry, topicNames);
    if (!legacy) continue;

    if (input.hiddenFromAi(metadata)) { plan.staying.keptFromAi++; continue; }

    if (savedChat) {
      const transcript = parseSavedChat(entry.content, assistantNames);
      if (!transcript) { plan.staying.cantMove.push({ entryId: entry.id, detail: 'not a chat transcript' }); continue; }
      const when = asDate(entry.createdAt).toISOString();
      const id = uuidFromEntry(entry.id, ENTRY_ID_PREFIX.savedChat);
      const conversation = { title: '', app: transcript.format === 'smith' ? 'mac' as const : 'chronicles-web' as const, summary: '', editedByPerson: false, movedFrom: { entryId: entry.id } };
      const tooLong = transcript.turns.some(turn => turn.content.length > 200_000);
      if (tooLong) { plan.staying.cantMove.push({ entryId: entry.id, detail: 'a message too long for the AI store' }); continue; }
      plan.batch.conversations.push({ id, entryId: entry.id, conversation, startedAt: when, endedAt: when, turns: transcript.turns });
      plan.entriesByRecord[recordKey('conversations', id)] = [entry.id];
      plan.counts.savedChats++;
      if (topicId !== null) topicsUsed.add(topicId);
      continue;
    }

    const reading = readSmithEntry({ content: entry.content, metadata, topic: smithTopic ?? topicName ?? '', entryId: entry.id, updatedAt: asDate(entry.updatedAt) });
    if (reading.kind === 'change') { plan.staying.changes++; continue; }
    if (reading.kind === 'reminder') { plan.staying.reminders++; continue; }
    if (reading.kind === 'empty') { plan.staying.cantMove.push({ entryId: entry.id, detail: 'no text' }); continue; }
    smithRecords.push({ record: reading, entry, topicId });
  }

  // The same record in two entries (Smith moving it between topics): the newest is moved; a copy with the same
  // words goes with it, one with other words stays
  const sameRecordKey = (record: SmithRecord) => `${record.kind === 'dontLearn' || record.kind === 'fact' ? 'memory' : record.kind}:${record.id}`;
  const newest = new Map<string, { record: SmithRecord; entry: DecryptedPost; topicId: number | null }>();
  for (const item of smithRecords) {
    const key = sameRecordKey(item.record);
    const known = newest.get(key);
    if (!known || asDate(item.entry.updatedAt).getTime() > asDate(known.entry.updatedAt).getTime()) newest.set(key, item);
  }
  const textOf = (record: SmithRecord) => (record.kind === 'dontLearn' ? record.marker : record.text);

  // A memory the person wrote in Chronicles is stored under an id that leads with its entry's id (memoryIdFromEntry)
  const storedId = new Map<string, string>();
  for (const { record, entry } of newest.values()) {
    if ((record.kind === 'fact' || record.kind === 'dontLearn') && record.idFromEntry) storedId.set(record.id, memoryIdFromEntry(entry.id));
  }
  const idFor = (id: string) => storedId.get(id) ?? id;

  for (const [key, item] of newest) {
    const { record, entry } = item;
    const copies = smithRecords.filter(other => other !== item && sameRecordKey(other.record) === key);
    const sameWords = copies.filter(copy => textOf(copy.record) === textOf(record));
    for (const copy of copies.filter(other => !sameWords.includes(other))) {
      plan.staying.cantMove.push({ entryId: copy.entry.id, detail: 'an older copy of a record, with other words' });
    }
    const entryIds = [entry.id, ...sameWords.map(copy => copy.entry.id)];
    let problem: string | null = null;
    if (record.kind === 'fact' || record.kind === 'dontLearn') {
      const memory = record.kind === 'fact' ? memoryFromFact(record, entry.id, idFor) : memoryFromDontLearn(record, entry.id);
      problem = problemWith('memory', memory);
      if (!problem) {
        const id = idFor(record.id);
        plan.batch.memories.push({ id, entryId: entry.id, memory });
        plan.entriesByRecord[recordKey('memories', id)] = entryIds;
        plan.counts.memories++;
      }
    } else if (record.kind === 'letter') {
      const letter = letterFromSmith(record, entry.id);
      problem = problemWith('letter', letter);
      if (!problem) {
        plan.batch.letters.push({ id: record.id, entryId: entry.id, letter });
        plan.entriesByRecord[recordKey('letters', record.id)] = entryIds;
        plan.counts.letters++;
      }
    } else if (record.kind === 'conversation') {
      const shaped = conversationFromSummary(record, entry.id);
      problem = problemWith('conversation', shaped.conversation);
      if (!problem) {
        plan.batch.conversations.push({ id: record.id, entryId: entry.id, ...shaped });
        plan.entriesByRecord[recordKey('conversations', record.id)] = entryIds;
        plan.counts.summaries++;
      }
    }
    if (problem) {
      for (const entryId of entryIds) plan.staying.cantMove.push({ entryId, detail: problem });
      continue;
    }
    for (const placed of [item, ...sameWords]) if (placed.topicId !== null) topicsUsed.add(placed.topicId);
  }

  plan.topicIds = [...topicsUsed].filter(id => !isJournalTopic(topicNames.get(id)));
  return plan;
}

/** Anything to move? */
export const planHasWork = (plan: LegacyMovePlan): boolean =>
  plan.batch.memories.length + plan.batch.letters.length + plan.batch.conversations.length > 0;

export interface MoveOutcome {
  result: LegacyImportResult;
  /** The entries whose record is now in the AI store (moved now, or already there). */
  movedEntryIds: number[];
  /** What didn't move, by entry. */
  failures: { entryId: number; problem: string }[];
  topicIds: number[];
}

/** Step 2: the records into the AI store. Throws only when the move can't start (Standard, or no AI tables). */
export async function runMove(plan: LegacyMovePlan, sam: Pick<Sam, 'store'>): Promise<MoveOutcome> {
  const result = await sam.store.importLegacy(plan.batch);
  const failed = new Set<string>([
    ...result.memories.failed.map(failure => recordKey('memories', failure.id)),
    ...result.letters.failed.map(failure => recordKey('letters', failure.id)),
    ...result.conversations.failed.map(failure => recordKey('conversations', failure.id)),
  ]);
  const movedEntryIds: number[] = [];
  for (const [key, entryIds] of Object.entries(plan.entriesByRecord)) {
    if (!failed.has(key)) movedEntryIds.push(...entryIds);
  }
  const failures = [...result.memories.failed, ...result.letters.failed, ...result.conversations.failed]
    .map(failure => ({ entryId: failure.entryId, problem: failure.problem }));
  return { result, movedEntryIds, failures, topicIds: plan.topicIds };
}

export interface RemoveOutcome {
  deletedEntries: number;
  /** Entries that couldn't be deleted (they are back in the lists). */
  entriesLeft: number;
  deletedTopics: string[];
  /** Topics kept because something is still in them (or not every entry could be read to tell). */
  keptTopics: string[];
}

/**
 * Step 3: deletes only the moved entries (the app's own delete: deleteEntriesWithImages), then each of their
 * topics with no entries left (the app's own topic delete). A topic is kept while any entry in this tab couldn't
 * be opened, since that entry's topic can't be known. Never the Journal.
 */
export async function removeOld(outcome: Pick<MoveOutcome, 'movedEntryIds' | 'topicIds'>): Promise<RemoveOutcome> {
  const wanted = [...new Set(outcome.movedEntryIds)];
  const deleted = await deleteEntriesWithImages(wanted);
  const state = useEntriesStore.getState();
  const unopened = state.decryptedEntries.some(entry => entry.content === UNREADABLE_CONTENT && Object.keys(entry.metadata ?? {}).length === 0);
  const removal: RemoveOutcome = { deletedEntries: deleted.length, entriesLeft: wanted.length - deleted.length, deletedTopics: [], keptTopics: [] };
  for (const topicId of outcome.topicIds) {
    const topic = useEntriesStore.getState().allTopics.find(candidate => candidate.id === topicId);
    if (!topic || isJournalTopic(topic.name)) continue;
    const inUse = useEntriesStore.getState().decryptedEntries.some(entry => topicIdOf(entry.metadata as Record<string, unknown>) === topicId);
    if (inUse || unopened) { removal.keptTopics.push(topic.name); continue; }
    try {
      await topicsApi.delete(topicId);
      const now = useEntriesStore.getState();
      now.setTopics(now.allTopics.filter(candidate => candidate.id !== topicId));
      removal.deletedTopics.push(topic.name);
    } catch {
      removal.keptTopics.push(topic.name);
    }
  }
  return removal;
}
