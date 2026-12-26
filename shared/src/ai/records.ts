/**
 * The assistant's AI store: what each record holds once opened on the device.
 * The server never sees these shapes — it stores only the sealed form (wire.ts).
 * Extended assistant only: an account in Standard mode has no AI tables at all.
 * Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';
import { tokenCountsSchema } from './usage.js';
import { AI_SEALED_MAX } from './wire.js';

const ISO_DATE = z.string().datetime({ offset: true });
const UUID = z.string().uuid();

/** Where a record moved in from: the Chronicles entry it was kept in before the AI store (Smith's "AI Memory", its
 *  letters and conversation summaries, and saved chats; client/src/services/legacyAiMove.ts). */
export const aiMovedFromSchema = z.object({ entryId: z.number().int().positive() });
export type AiMovedFrom = z.infer<typeof aiMovedFromSchema>;

/** A memory: a fact, event, topic or critical piece of data pulled from a conversation. */
export const MEMORY_KINDS = ['fact', 'event', 'topic', 'critical'] as const;
export const MEMORY_STATES = ['current', 'superseded', 'historical'] as const;
/** Where a memory came from: said in a conversation, or written or edited by the person in the assistant's view. */
export const MEMORY_SOURCES = ['conversation', 'person'] as const;

export const aiMemorySchema = z.object({
  text: z.string().trim().min(1).max(2_000),
  kind: z.enum(MEMORY_KINDS),
  /** Who or what it is about, in a few words ("their sister", "the move"). */
  subject: z.string().max(200).optional(),
  tags: z.array(z.string().max(60)).max(20).default([]),
  /** When it happened, when that is known (not when it was saved). */
  occurredAt: ISO_DATE.optional(),
  state: z.enum(MEMORY_STATES).default('current'),
  relatedIds: z.array(UUID).max(20).default([]),
  supersedesId: UUID.optional(),
  source: z.enum(MEMORY_SOURCES),
  /** The conversation it came from (source "conversation"). */
  conversationId: UUID.optional(),
  /** The person edited it: the daily summary's tidying never changes it. */
  editedByPerson: z.boolean().default(false),
  /** When it was first saved, for one that moved in from elsewhere (the row's createdAt is when it moved). */
  savedAt: ISO_DATE.optional(),
  movedFrom: aiMovedFromSchema.optional(),
});
export type AiMemory = z.infer<typeof aiMemorySchema>;

/** A conversation's sealed part: its title, which app it was had in, and its rolling recap. */
export const AI_APPS = ['chronicles-web', 'chronicles-desktop', 'ios', 'mac'] as const;
export type AiApp = typeof AI_APPS[number];
export const aiConversationSchema = z.object({
  title: z.string().max(200).default(''),
  app: z.enum(AI_APPS),
  /** The rolling recap of the turns up to the row's summarizedThroughSeq: what the person said, decided and wanted. */
  summary: z.string().max(8_000).default(''),
  /** The person edited the title or recap: kept as written. */
  editedByPerson: z.boolean().default(false),
  /** "Use memory here" was off for some of it: nothing from it is carried into other chats, searches or the user summary. */
  memoryOff: z.boolean().optional(),
  movedFrom: aiMovedFromSchema.optional(),
});
export type AiConversation = z.infer<typeof aiConversationSchema>;

/** One memory change a turn made, so a regenerated reply can undo it. */
export const aiMemoryChangeSchema = z.object({
  op: z.enum(['add', 'update', 'retire']),
  memoryId: UUID,
  before: aiMemorySchema.nullable(),
  after: aiMemorySchema.nullable(),
});
export type AiMemoryChange = z.infer<typeof aiMemoryChangeSchema>;

/** The most memory changes one turn may record. */
export const AI_TURN_MAX_MEMORY_CHANGES = 50;

/**
 * The most a turn may take once written out, in UTF-8 bytes of its JSON — what the server takes sealed:
 *
 *   AI_SEALED_MAX.turns base64 characters       1,500,000
 *   hold 3 bytes for every 4 characters     →   1,125,000 bytes of ciphertext
 *   less AES-GCM's 16-byte tag              →   1,124,984 bytes of JSON
 *
 * The field caps below count characters, and a character is up to 3 bytes in UTF-8 (up to 6 in JSON for
 * a control character written as \u0000), so a turn within every field cap can still be too big sealed:
 * content (200,000) + sent (400,000) + 50 memory changes (each two memories of about 5,000 characters)
 * is about 1.1 million characters, which in Chinese or Japanese text is over 3 million bytes. The whole
 * turn is checked against this too, so a turn the schema accepts always fits the server's limit.
 */
export const AI_TURN_MAX_BYTES = Math.floor(AI_SEALED_MAX.turns / 4) * 3 - 16;

/** The length in UTF-8 bytes of a string (counted without encoding it). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit < 0x80) bytes += 1;
    else if (codeUnit < 0x800) bytes += 2;
    else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      // A surrogate pair: one character outside the Basic Multilingual Plane, 4 bytes
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

/** A turn: the record, verbatim and never rewritten. */
export const aiTurnSchema = z.object({
  role: z.enum(['person', 'assistant']),
  content: z.string().max(200_000),
  /** The model that wrote an assistant turn. */
  model: z.string().max(120).optional(),
  memoryChanges: z.array(aiMemoryChangeSchema).max(AI_TURN_MAX_MEMORY_CHANGES).default([]),
  /** Tokens and estimated cost of the model calls that made an assistant turn. */
  usage: z.object({ tokens: tokenCountsSchema, costUsd: z.number().nullable(), provider: z.string(), model: z.string() }).optional(),
  /** What was sent, in brief (model, hash, size) for an assistant turn (the developer panel and "what was sent"). */
  sent: z.string().max(400_000).optional(),
  /** A marker, not a message: the person deleted (or edited) the exchange before it. Turns are never rewritten, so the exchange stays
   *  stored but is left out of the assistant's context, the conversation view and the recap from here on. */
  withdrawsLast: z.boolean().optional(),
  /** SHA-256 (base64) of the previous turn's ciphertext; "" for the first. A missing or reordered turn breaks the chain. */
  previousTurnHash: z.string().max(64),
}).superRefine((turn, context) => {
  // The whole turn, as it is sealed (JSON, UTF-8): within what the server takes (AI_TURN_MAX_BYTES)
  if (utf8ByteLength(JSON.stringify(turn)) > AI_TURN_MAX_BYTES) {
    context.addIssue({ code: 'custom', message: 'This turn is too large to save' });
  }
});
export type AiTurn = z.infer<typeof aiTurnSchema>;

/** A letter the assistant wrote, kept apart from memories and the journal. */
export const aiLetterSchema = z.object({
  title: z.string().max(200),
  body: z.string().max(100_000),
  /** Who it is written as. */
  character: z.string().max(120).optional(),
  /** The writer (shared/src/ai/letters.ts LetterWriter id) who wrote it; none for the assistant itself. */
  writerId: z.string().uuid().optional(),
  wallpaper: z.string().max(500).optional(),
  conversationId: UUID.optional(),
  editedByPerson: z.boolean().default(false),
  /** When it was written, for one that moved in from elsewhere (the row's createdAt is when it moved). */
  writtenAt: ISO_DATE.optional(),
  /** What the person wrote that it answers. */
  yourMessage: z.string().max(20_000).optional(),
  /** Marked as a favourite. */
  favorite: z.boolean().optional(),
  movedFrom: aiMovedFromSchema.optional(),
});
export type AiLetter = z.infer<typeof aiLetterSchema>;

/** The daily summary of the person: written once a day (with the memory tidying), or on demand. */
export const USER_SUMMARY_SECTIONS = [
  'whereThingsStand', 'recentDays', 'goals', 'health', 'people', 'interestsAndBackground', 'comingUp', 'recentConversations',
] as const;
export type UserSummarySection = typeof USER_SUMMARY_SECTIONS[number];
export const aiUserSummarySchema = z.object({
  sections: z.partialRecord(z.enum(USER_SUMMARY_SECTIONS), z.string().max(8_000)),
  /** Sections the person edited: kept as written until they clear them. */
  editedSections: z.array(z.enum(USER_SUMMARY_SECTIONS)).default([]),
  /** Built with Chronicles material (Extended with access) or from the AI store only. */
  usedChronicles: z.boolean(),
});
export type AiUserSummary = z.infer<typeof aiUserSummarySchema>;
