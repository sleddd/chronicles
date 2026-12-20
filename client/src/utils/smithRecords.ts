/**
 * Reading what Smith (the Swift app the assistant came from) kept in Chronicles, for the one-time move into the
 * AI store (services/legacyAiMove.ts). Pure: entries in, records out; nothing is read or written here.
 *
 * A port of Smith's own reader, kept faithful so a record reads here as it did there
 * (smith/Packages/SmithCore/Sources/SmithCore/Chronicles/SmithRecords.swift: `SmithTopics`, `MemoryTags`,
 * `SmithRecord.from(content:metadata:topic:entryID:updatedAt:)`, `text(fromHTML:)`, `UUID.fromEntry`;
 * Journal/EntryTags.swift; Memory/MemoryMetadata.swift), then shaped into the AI store's records
 * (shared/src/ai/records.ts). Saved chats are read from either transcript format: Smith's
 * ("Me: …" / "<assistant's name>: …" lines, Chronicles/ChroniclesTools.swift `SaveConversationTool.format`) and
 * Chronicles' own retired "/save chat" (utils/chatSave.ts `chatTranscriptHtml`: bold "You" / "AI" lines).
 */
import {
  aiConversationSchema, aiLetterSchema, aiMemorySchema,
  type AiConversation, type AiLetter, type AiMemory,
} from '@chronicles/shared';

// ---------------------------------------------------------------------------------------------
// Topics (SmithTopics)
// ---------------------------------------------------------------------------------------------

export const SMITH_TOPICS = {
  aiMemory: 'AI Memory',
  memories: 'Smith memories',
  letters: 'Smith letters',
  conversations: 'Smith conversations',
  changes: 'Smith changes',
  reminders: 'Smith reminders',
  /** What the letters topic was first called: only entries Smith made there (with smithKind) are its. */
  legacyLetters: 'Letters',
  /** Where every closed chat was saved (Smith), and Chronicles' own "/save chat". */
  savedChats: 'Saved Chats',
} as const;

const SMITH_TOPIC_NAMES = [
  SMITH_TOPICS.aiMemory, SMITH_TOPICS.memories, SMITH_TOPICS.letters, SMITH_TOPICS.conversations, SMITH_TOPICS.changes, SMITH_TOPICS.reminders,
];

const topicKey = (name: string | null | undefined): string | null => (name == null ? null : name.trim().toLowerCase());

/** Which of Smith's own topics this is (its canonical name), if any (SmithTopics.which). */
export function whichSmithTopic(name: string | null | undefined): string | null {
  const key = topicKey(name);
  if (key === null) return null;
  return SMITH_TOPIC_NAMES.find(candidate => candidate.toLowerCase() === key) ?? null;
}

export const isLegacyLettersTopic = (name: string | null | undefined): boolean => topicKey(name) === SMITH_TOPICS.legacyLetters.toLowerCase();
export const isSavedChatsTopic = (name: string | null | undefined): boolean => topicKey(name) === SMITH_TOPICS.savedChats.toLowerCase();
export const isJournalTopic = (name: string | null | undefined): boolean => topicKey(name) === 'journal';

// ---------------------------------------------------------------------------------------------
// Tags (EntryTags, MemoryTags)
// ---------------------------------------------------------------------------------------------

const TAG_MAX_LENGTH = 40;
const TAGS_PER_ENTRY = 20;

// Control characters become spaces (EntryTags.clean)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/** A tag as typed, made tidy: one line, single spaces, at most 40 characters. */
export function cleanTag(raw: string): string {
  return [...raw.replace(CONTROL_CHARACTERS, ' ').split(/\s+/).filter(Boolean).join(' ')].slice(0, TAG_MAX_LENGTH).join('');
}

export const sameTag = (first: string, second: string): boolean => first.trim().toLowerCase() === second.trim().toLowerCase();

/** `tags` with `tag` added at the end (unchanged when it's blank, already there, or the list is full). */
export function addingTag(tag: string, tags: string[]): string[] {
  const cleaned = cleanTag(tag);
  if (!cleaned || tags.some(existing => sameTag(existing, cleaned)) || tags.length >= TAGS_PER_ENTRY) return tags;
  return [...tags, cleaned];
}

/** The tags in an entry's custom fields: names only, each once, in order, at most 20 (EntryTags.of). */
export function entryTags(customFields: Record<string, unknown>): string[] {
  const tags: string[] = [];
  const list = Array.isArray(customFields.tags) ? customFields.tags : [];
  for (const value of list) {
    if (typeof value !== 'string') continue;
    const tag = cleanTag(value);
    if (tag && !tags.some(existing => sameTag(existing, tag))) tags.push(tag);
    if (tags.length >= TAGS_PER_ENTRY) break;
  }
  return tags;
}

/** A memory's tags as kept: lower case, tidy, each once (MemoryTags.clean). */
export const cleanMemoryTags = (tags: string[]): string[] => tags.reduce<string[]>((kept, tag) => addingTag(tag.toLowerCase(), kept), []);

export const FACT_CATEGORIES = ['aboutYou', 'people', 'likes', 'dislikes', 'routines', 'style', 'updates', 'sensitive', 'smith'] as const;
export type FactCategory = typeof FACT_CATEGORIES[number];
export const FACT_SOURCES = ['saidInChat', 'noticed', 'addedByYou', 'editedByYou'] as const;
export type FactSource = typeof FACT_SOURCES[number];

/** The tag a kind of note gives (MemoryTags.from). */
export function categoryTag(category: FactCategory): string | null {
  switch (category) {
    case 'aboutYou': return 'background';
    case 'people': return 'people';
    case 'likes': case 'dislikes': return 'preference';
    case 'routines': return 'routine';
    case 'style': return 'interaction';
    case 'updates': return 'event';
    case 'sensitive': return 'private';
    case 'smith': return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Text, dates and ids
// ---------------------------------------------------------------------------------------------

const NAMED_ENTITIES: [string, string][] = [['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'], ['&#39;', '\''], ['&#x27;', '\''], ['&apos;', '\''], ['&nbsp;', ' ']];

/** Tags off, entities back (ExportParser.withoutTags; numeric entities too). "&amp;" last, so "&amp;lt;" stays "&lt;". */
function withoutTags(html: string): string {
  let text = html.replace(/<[^>]+>/g, '');
  for (const [entity, character] of NAMED_ENTITIES) text = text.split(entity).join(character);
  text = text.replace(/&#(\d+);/g, (whole, code: string) => codePoint(Number(code)) ?? whole)
    .replace(/&#x([0-9a-f]+);/gi, (whole, code: string) => codePoint(parseInt(code, 16)) ?? whole);
  return text.split('&amp;').join('&');
}

const codePoint = (code: number): string | null => (Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null);

/** HTML back to text, paragraphs kept apart by a blank line (SmithRecord.text(fromHTML:)). */
export function textFromHtml(html: string): string {
  let text = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li)>/gi, '\n\n');
  text = withoutTags(text).replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

/** Swift's Date as JSONEncoder writes it by default: seconds since 1 January 2001. */
const SWIFT_REFERENCE_EPOCH_SECONDS = 978_307_200;

/** An ISO time (with or without fractional seconds), or Swift's encoded Date, as an ISO string; null when it isn't one. */
export function isoTime(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date((value + SWIFT_REFERENCE_EPOCH_SECONDS) * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** yyyy-MM-dd of a time, on this device's calendar (Day.key(for:in: .current)). */
export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** A day (yyyy-MM-dd) at 12:00 on this device's clock, as an ISO time; null for anything else. */
export function noonOf(day: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date.toISOString() : null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID as the AI store keeps it (lower case), or null. */
export function uuidOf(value: unknown): string | null {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value.trim())) return null;
  const id = value.trim().toLowerCase();
  return aiMemorySchema.shape.supersedesId.safeParse(id).success ? id : null;
}

const hex = (bytes: number[]): string => {
  const digits = bytes.map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20)}`;
};

const int64BigEndian = (value: number): number[] => {
  const bytes: number[] = [];
  let remaining = BigInt.asUintN(64, BigInt(value));
  for (let index = 0; index < 8; index++) {
    bytes.unshift(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return bytes;
};

/** The id prefixes: "SM" is Smith's own (an entry the person added), "SC" a saved chat moved in. */
export const ENTRY_ID_PREFIX = { smith: [0x53, 0x4d], savedChat: [0x53, 0x43] } as const;

/** A stable id from an entry's id (UUID.fromEntry): two prefix bytes, the entry id in the last eight, version 8. */
export function uuidFromEntry(entryId: number, prefix: readonly [number, number] = ENTRY_ID_PREFIX.smith): string {
  const bytes = new Array<number>(16).fill(0);
  bytes[0] = prefix[0];
  bytes[1] = prefix[1];
  int64BigEndian(entryId).forEach((byte, index) => { bytes[8 + index] = byte; });
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return hex(bytes);
}

/**
 * The AI store's id for a memory the person wrote in Chronicles themselves (no smithId: Smith knew it as
 * `uuidFromEntry`). Sam names memories to the model by their first eight characters, and every `uuidFromEntry`
 * id starts "534d0000", so these lead with the entry id instead; still stable, so a second move finds them.
 */
export function memoryIdFromEntry(entryId: number): string {
  const bytes = new Array<number>(16).fill(0);
  const entryBytes = int64BigEndian(entryId);
  entryBytes.slice(4).forEach((byte, index) => { bytes[index] = byte; });
  bytes[4] = ENTRY_ID_PREFIX.smith[0];
  bytes[5] = ENTRY_ID_PREFIX.smith[1];
  entryBytes.forEach((byte, index) => { bytes[8 + index] = byte; });
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return hex(bytes);
}

// ---------------------------------------------------------------------------------------------
// Smith's records (SmithRecord.from)
// ---------------------------------------------------------------------------------------------

/** Smith's MemoryMetadata as stored (every field optional; unknown values are left out). */
export interface MemoryMetadata {
  subject?: 'user' | 'companion' | 'shared' | 'topic';
  kinds?: string[];
  evidence?: string;
  occurredAt?: string;
  significance?: string;
  state?: 'active' | 'historical' | 'superseded' | 'unresolved';
  relatedIds?: string[];
  supersedesId?: string;
  mergedIds?: string[];
}

export interface SmithFact {
  kind: 'fact';
  id: string;
  /** The id was the entry's own (no smithId): the person wrote it in Chronicles. */
  idFromEntry: boolean;
  text: string;
  category: FactCategory;
  source: FactSource;
  confirmed: boolean;
  createdAt: string;
  updatedAt: string;
  section?: string;
  metadata?: MemoryMetadata;
  /** Its own tags (set when the entry carries tags), as Fact.tags. */
  tags?: string[];
}
export interface SmithDontLearn { kind: 'dontLearn'; id: string; idFromEntry: boolean; marker: string; createdAt: string }
export interface SmithLetter {
  kind: 'letter'; id: string; idFromEntry: boolean; date: string; yourMessage?: string; text: string; favorite: boolean;
  writerId?: string; title?: string; updatedAt: string;
}
export interface SmithConversationSummary { kind: 'conversation'; id: string; idFromEntry: boolean; day: string; text: string; updatedAt: string; noteIds?: string[] }
export interface SmithReminder { kind: 'reminder'; id: string; idFromEntry: boolean; text: string }
export type SmithRecord = SmithFact | SmithDontLearn | SmithLetter | SmithConversationSummary | SmithReminder;

/** What an entry in one of Smith's topics is: a record, a change record (only ever for reading in Chronicles), or nothing (no text). */
export type SmithEntryReading = SmithRecord | { kind: 'change' } | { kind: 'empty' };

export interface SmithEntryInput {
  /** The entry's HTML. */
  content: string;
  metadata: Record<string, unknown>;
  /** The entry's topic name. */
  topic: string;
  entryId: number;
  updatedAt: Date;
}

const asObject = (value: unknown): Record<string, unknown> =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const METADATA_SUBJECTS = ['user', 'companion', 'shared', 'topic'] as const;
const METADATA_STATES = ['active', 'historical', 'superseded', 'unresolved'] as const;

/** Smith's MemoryMetadata JSON, field by field (a field that doesn't read is left out, as Codable's optionals). */
export function readMemoryMetadata(value: unknown): MemoryMetadata | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const metadata: MemoryMetadata = {};
  const subject = asString(raw.subject);
  if (subject && (METADATA_SUBJECTS as readonly string[]).includes(subject)) metadata.subject = subject as MemoryMetadata['subject'];
  if (Array.isArray(raw.kinds)) metadata.kinds = raw.kinds.filter((kind): kind is string => typeof kind === 'string');
  if (typeof raw.evidence === 'string') metadata.evidence = raw.evidence;
  const occurredAt = isoTime(raw.occurredAt);
  if (occurredAt) metadata.occurredAt = occurredAt;
  if (typeof raw.significance === 'string') metadata.significance = raw.significance;
  const state = asString(raw.state);
  if (state && (METADATA_STATES as readonly string[]).includes(state)) metadata.state = state as MemoryMetadata['state'];
  const ids = (list: unknown) => (Array.isArray(list) ? list.map(uuidOf).filter((id): id is string => id !== null) : undefined);
  const related = ids(raw.relatedIDs);
  if (related) metadata.relatedIds = related;
  const supersedes = uuidOf(raw.supersedesID);
  if (supersedes) metadata.supersedesId = supersedes;
  const merged = ids(raw.mergedIDs);
  if (merged) metadata.mergedIds = merged;
  return metadata;
}

/**
 * What an entry in one of Smith's topics is, from where it is and its fields alone (its text isn't read):
 * 'change' for a change record, else Smith's own kind, or — for one the person wrote — what its topic or tags say.
 */
export function smithEntryKind(topicName: string, customFields: Record<string, unknown>): string {
  const tags = entryTags(customFields);
  const tagged = (tag: string) => tags.some(existing => sameTag(existing, tag));
  const smithKind = asString(customFields.smithKind);
  const topic = whichSmithTopic(topicName) ?? topicName;
  // Smith's change records are for reading in Chronicles; they are not kept
  if (topic === SMITH_TOPICS.changes || smithKind === 'planChange' || tagged('change')) return 'change';
  // One they wrote themselves: in AI Memory its tags say what it is; in an old topic, the topic
  let byTopic: string;
  switch (topic) {
    case SMITH_TOPICS.letters: byTopic = 'letter'; break;
    case SMITH_TOPICS.conversations: byTopic = 'conversation'; break;
    case SMITH_TOPICS.reminders: byTopic = 'reminder'; break;
    case SMITH_TOPICS.aiMemory:
      byTopic = tagged('letter') ? 'letter' : tagged('reminder') ? 'reminder' : tagged('conversation') && tagged('summary') ? 'conversation' : 'fact';
      break;
    default: byTopic = 'fact';
  }
  return smithKind ?? byTopic;
}

/** Reads an entry from one of Smith's topics (SmithRecord.from). Entries the person added themselves (no smithKind) are typed by topic and tags. */
export function readSmithEntry(input: SmithEntryInput): SmithEntryReading {
  const customFields = asObject(input.metadata._customFields);
  const text = textFromHtml(input.content);
  if (!text) return { kind: 'empty' };
  const smithId = uuidOf(customFields.smithId);
  const id = smithId ?? uuidFromEntry(input.entryId);
  const idFromEntry = smithId === null;
  const updatedAt = input.updatedAt.toISOString();
  const created = isoTime(customFields.createdAt) ?? updatedAt;
  const tags = entryTags(customFields);
  const smithKind = asString(customFields.smithKind);

  const kind = smithEntryKind(input.topic, customFields);
  if (kind === 'change') return { kind: 'change' };

  switch (kind) {
    case 'reminder':
      return { kind: 'reminder', id, idFromEntry, text: text.split(/\r?\n/).filter(Boolean).join(' ') };
    case 'dontLearn':
      return { kind: 'dontLearn', id, idFromEntry, marker: text, createdAt: created };
    case 'letter': {
      const title = asString(customFields.title);
      const writerId = uuidOf(customFields.writerId);
      return {
        kind: 'letter', id, idFromEntry, date: isoTime(customFields.date) ?? created, text, updatedAt,
        favorite: customFields.favorite === true,
        ...(asString(customFields.yourMessage) !== undefined ? { yourMessage: asString(customFields.yourMessage) } : {}),
        ...(writerId ? { writerId } : {}),
        ...(title !== undefined ? { title: [...title].slice(0, LETTER_TITLE_MAX).join('') } : {}),
      };
    }
    case 'conversation': {
      const day = asString(customFields.day) ?? localDayKey(new Date(created));
      const noteIds = Array.isArray(customFields.noteIds) ? customFields.noteIds.map(uuidOf).filter((noteId): noteId is string => noteId !== null) : undefined;
      return { kind: 'conversation', id, idFromEntry, day, text, updatedAt, ...(noteIds ? { noteIds } : {}) };
    }
    default: {
      // Where a memory came from, and whether they confirmed it, is believed only from one Smith saved itself
      const savedBySmith = smithKind !== undefined;
      const rawSource = asString(customFields.source);
      const knownSource = rawSource && (FACT_SOURCES as readonly string[]).includes(rawSource) ? rawSource as FactSource : undefined;
      const source: FactSource = savedBySmith ? knownSource ?? 'addedByYou' : 'noticed';
      const confirmed = savedBySmith ? (typeof customFields.confirmed === 'boolean' ? customFields.confirmed : true) : false;
      const rawCategory = asString(customFields.category);
      const category = rawCategory && (FACT_CATEGORIES as readonly string[]).includes(rawCategory) ? rawCategory as FactCategory : 'aboutYou';
      const section = asString(customFields.section);
      const metadata = readMemoryMetadata(customFields.memoryMetadata);
      const fact: SmithFact = {
        kind: 'fact', id, idFromEntry, text, category, source, confirmed, createdAt: created, updatedAt,
        ...(section ? { section } : {}),
        ...(metadata ? { metadata } : {}),
      };
      // Its tags as they are in Chronicles, where they may have been changed
      if (customFields.tags !== undefined) fact.tags = cleanMemoryTags(tags);
      return fact;
    }
  }
}

/** Fact.allTags: its own tags, or for a note from before tags, one from its kind and section. */
export function factTags(fact: SmithFact): string[] {
  if (fact.tags && fact.tags.length) return fact.tags;
  let derived: string[] = [];
  const fromCategory = categoryTag(fact.category);
  if (fromCategory) derived.push(fromCategory);
  if (fact.section) derived = addingTag(fact.section.toLowerCase(), derived);
  return derived;
}

const LETTER_TITLE_MAX = 60;

// ---------------------------------------------------------------------------------------------
// Into the AI store's records
// ---------------------------------------------------------------------------------------------

/** What the AI store holds for a fact. `idFor` maps an id Smith knew (relatedIDs, supersedesID) to the one it is stored under. */
export function memoryFromFact(fact: SmithFact, entryId: number, idFor: (id: string) => string = id => id): AiMemory {
  const metadata = fact.metadata ?? {};
  const kinds = (metadata.kinds ?? []).map(kind => kind.toLowerCase());
  const allTags = factTags(fact);
  // Smith's own test for an event (MemoryMaintenance.isEvent), and an open thread (MemoryDigest)
  const isEvent = fact.category === 'updates' || kinds.includes('episodic') || kinds.includes('event') || allTags.some(tag => sameTag(tag, 'event'));
  const isTopic = metadata.state === 'unresolved' || kinds.includes('prospective');
  const kind: AiMemory['kind'] = isEvent ? 'event' : isTopic ? 'topic' : 'fact';

  let tags = [...allTags];
  const fromCategory = categoryTag(fact.category);
  if (fromCategory) {
    tags = addingTag(fromCategory, tags);
    // Private stays private, even on a full list
    if (fact.category === 'sensitive' && !tags.some(tag => sameTag(tag, 'private'))) tags = [...tags.slice(0, TAGS_PER_ENTRY - 1), 'private'];
  }

  const subject = metadata.subject === 'companion' || (fact.category === 'smith' && !metadata.subject) ? 'the assistant'
    : metadata.subject === 'shared' ? 'the two of them' : undefined;
  const state: AiMemory['state'] = metadata.state === 'superseded' || metadata.state === 'historical' ? metadata.state : 'current';
  const byPerson = fact.source === 'addedByYou' || fact.source === 'editedByYou';
  const relatedIds = [...new Set((metadata.relatedIds ?? []).map(idFor))].filter(related => related !== idFor(fact.id)).slice(0, 20);
  return {
    text: fact.text,
    kind,
    ...(subject ? { subject } : {}),
    tags,
    ...(metadata.occurredAt ? { occurredAt: metadata.occurredAt } : {}),
    state,
    relatedIds,
    ...(metadata.supersedesId ? { supersedesId: idFor(metadata.supersedesId) } : {}),
    source: byPerson ? 'person' : 'conversation',
    editedByPerson: byPerson,
    savedAt: fact.createdAt,
    movedFrom: { entryId },
  };
}

/** An old "won't learn again" marker: kept as a critical memory, the person's own. */
export function memoryFromDontLearn(record: SmithDontLearn, entryId: number): AiMemory {
  return {
    text: record.marker, kind: 'critical', tags: ['dont-learn'], state: 'current', relatedIds: [], source: 'person', editedByPerson: true,
    savedAt: record.createdAt, movedFrom: { entryId },
  };
}

export function letterFromSmith(record: SmithLetter, entryId: number): AiLetter {
  return {
    title: record.title ?? '',
    body: record.text,
    editedByPerson: false,
    writtenAt: record.date,
    ...(record.yourMessage !== undefined ? { yourMessage: record.yourMessage } : {}),
    favorite: record.favorite,
    movedFrom: { entryId },
  };
}

/** A conversation kept only as its summary: a conversation with that recap and no turns, on its day at noon. */
export function conversationFromSummary(record: SmithConversationSummary, entryId: number): { conversation: AiConversation; startedAt: string; endedAt: string } {
  const at = noonOf(record.day) ?? noonOf(localDayKey(new Date(record.updatedAt))) ?? record.updatedAt;
  return {
    conversation: { title: '', app: 'mac', summary: record.text, editedByPerson: false, movedFrom: { entryId } },
    startedAt: at,
    endedAt: at,
  };
}

/** Why a shaped record won't go into the AI store (too long, say), or null. */
export function problemWith(kind: 'memory' | 'letter' | 'conversation', value: unknown): string | null {
  const schema = kind === 'memory' ? aiMemorySchema : kind === 'letter' ? aiLetterSchema : aiConversationSchema;
  const parsed = schema.safeParse(value);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (issue.code === 'too_big') return `too long for the AI store (${issue.path.join('.') || 'text'})`;
  return `doesn’t fit the AI store (${issue.path.join('.') || 'record'}: ${issue.message})`;
}

// ---------------------------------------------------------------------------------------------
// Saved chats: the transcript formats
// ---------------------------------------------------------------------------------------------

export interface TranscriptTurn { role: 'person' | 'assistant'; content: string }
export type TranscriptFormat = 'smith' | 'chronicles';
export interface Transcript { format: TranscriptFormat; turns: TranscriptTurn[] }

/** Chronicles' "/save chat": a bold "You" or "AI" paragraph before each turn's paragraphs. */
const CHRONICLES_HEADER = /<p[^>]*>\s*<(strong|b)>\s*(You|AI)\s*<\/\1>\s*<\/p>/gi;

export function parseChroniclesTranscript(html: string): Transcript | null {
  const headers = [...html.matchAll(CHRONICLES_HEADER)];
  if (headers.length === 0) return null;
  // Nothing may come before the first header: that would be text no one is known to have said
  if (textFromHtml(html.slice(0, headers[0].index)).length > 0) return null;
  const turns: TranscriptTurn[] = [];
  headers.forEach((header, position) => {
    const start = header.index! + header[0].length;
    const end = position + 1 < headers.length ? headers[position + 1].index! : html.length;
    const content = textFromHtml(html.slice(start, end));
    if (content) turns.push({ role: header[2].toLowerCase() === 'you' ? 'person' : 'assistant', content });
  });
  return turns.length ? { format: 'chronicles', turns } : null;
}

/** The person's label in Smith's transcripts. */
const SMITH_PERSON_LABEL = 'Me';
/** What the assistant was called in Smith before a name was chosen. */
export const SMITH_ASSISTANT_NAMES = ['Sam', 'Smith'];

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Smith's transcript: "Me: …" and "<assistant's name>: …" lines, one turn after another; a message that ran over
 * several lines continues on the lines after it, without a label. `assistantNames`: the names the assistant may
 * have had (the setting's name, "Sam", "Smith"). Read only when it starts with a label and both people spoke,
 * so a transcript under another name is never taken as one long message of theirs.
 */
export function parseSmithTranscript(html: string, assistantNames: readonly string[]): Transcript | null {
  const names = [...new Set(assistantNames.map(name => name.trim()).filter(name => name && name !== SMITH_PERSON_LABEL))];
  const lines = textFromHtml(html).split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const labels = [SMITH_PERSON_LABEL, ...names].sort((first, second) => second.length - first.length).map(escapeRegExp);
  const labelled = new RegExp(`^(${labels.join('|')}):(?:\\s+|$)(.*)$`);
  const turns: TranscriptTurn[] = [];
  for (const line of lines) {
    const match = labelled.exec(line);
    if (match) {
      turns.push({ role: match[1] === SMITH_PERSON_LABEL ? 'person' : 'assistant', content: match[2] });
    } else if (turns.length === 0) {
      return null;
    } else {
      const last = turns[turns.length - 1];
      last.content = last.content ? `${last.content}\n${line}` : line;
    }
  }
  const kept = turns.filter(turn => turn.content.trim());
  if (!kept.some(turn => turn.role === 'person') || !kept.some(turn => turn.role === 'assistant')) return null;
  return { format: 'smith', turns: kept };
}

/** A saved chat in either format, or null when it reads as neither. */
export function parseSavedChat(html: string, assistantNames: readonly string[]): Transcript | null {
  return parseChroniclesTranscript(html) ?? parseSmithTranscript(html, assistantNames);
}
