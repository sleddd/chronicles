/**
 * Sam's contract: what a host (an app) gives Sam, and what Sam gives back.
 *
 * Sam is plain TypeScript with no browser, Node or iOS APIs. Everything platform-specific comes
 * through the host. Sam never holds a URL, a session token, a provider key or the encryption key:
 *  - it asks for a *destination* ("chronicles" or "provider"); the host adds the address and the
 *    credentials, so the only two places Sam can reach are the ones the host maps (the allowlist
 *    holds by construction);
 *  - it asks the host to seal and open records; the key stays with the host. The AI store is sealed
 *    with the AI data key (made on the device, kept sealed with the master key: a password change
 *    re-encrypting the journal re-wraps that one key); Sam never sees either key.
 * Hosts: the browser (chronicles/client), Node (tests, synthetic accounts only), Swift (later).
 * Plan: docs/SAM_HARNESS_PLAN.md.
 */
import type {
  AiApp, AiConversation, AiLetter, AiMemory, AiMemoryChange, AiStoreStatus, AiTable, AiUserSummary, AssistantSettings, ModelCallUsage, ModelPrice,
  AboutYouAnswers, LetterWriter, SaveTargets, TokenCounts, UserSummarySection,
} from '@chronicles/shared';

// ---------------------------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------------------------

/** Where a request may go. Nothing else can be named. */
export type Destination = 'chronicles' | 'provider';

export interface HostRequest {
  destination: Destination;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** For "chronicles": the API path ("/api/ai/memories?since=…"). For "provider": the provider's own path ("/v1/messages"); the host prefixes its endpoint. */
  path: string;
  body?: unknown;
  /** Stream the response (server-sent events). */
  stream?: boolean;
  signal?: AbortSignal;
}

export interface HostResponse {
  status: number;
  json(): Promise<unknown>;
  /** The body line by line, as it arrives (for streams). */
  lines(): AsyncIterable<string>;
}

/** The selected provider and models, as the host's AI settings hold them (no key). */
export interface ProviderInfo {
  provider: 'anthropic' | 'openai' | 'bedrock';
  /** The model for replies. */
  model: string;
  /** The smaller model for summaries and tidying. */
  lightModel: string;
  /** The account's anonymous AI user id (Anthropic metadata.user_id, OpenAI safety_identifier). */
  aiUserId: string;
}

/** Names, contacts, places and organisations swapped for placeholders before anything goes to the provider, and back after. */
export interface PrivacyShield {
  redact(text: string): string;
  restore(text: string): string;
}

/** A record sealed by the host (AES-GCM with `aad`: the AI data key, or the master key for a record sealed before that key existed). */
export interface Sealed { ciphertext: string; iv: string }

/** A record opened, and whether it was under the AI data key (false: still under the master key, from before that key). */
export interface OpenedWithKey { plaintext: string; underAiKey: boolean }

/** Why the AI may not be used right now (no consent, paused after declined requests, blocked), or null. */
export type AiHold = string | null;

/**
 * Chronicles' own information, read by the host from what the app has already opened, with
 * "Don't share with AI" applied. Only given in Extended mode; null in Standard.
 */
export interface ChroniclesReader {
  topics(): Promise<{ id: number; name: string }[]>;
  /** Entries newest first, text only (no hidden topics). */
  recentEntries(options: { days: number; limit: number }): Promise<ChroniclesEntry[]>;
  searchEntries(query: string, options?: { topic?: string; from?: string; to?: string; limit?: number }): Promise<ChroniclesEntry[]>;
  /** Today: events, tasks due and overdue, priorities, habits, as plain text. */
  today(): Promise<string>;
  /** Goals and milestones with where each stands, as plain text. */
  goals(): Promise<string>;
  /** Health: conditions, medications, allergies, recent days (sleep, steps, water, mood), as plain text. */
  health(): Promise<string>;
  /** Their vision (the areas of life and what they want in each, the "Vision" page), as plain text; "" when none or hidden from AI ("Your vision and goal categories"). Optional: the daily summary reads it when the host gives it. */
  vision?(): Promise<string>;
}

export interface ChroniclesEntry {
  id: number;
  topic: string;
  /** yyyy-MM-dd */
  date: string;
  text: string;
}

export interface SamHost {
  /** Which app is calling (recorded on conversations). */
  app: AiApp;
  now(): Date;
  /** The account's user id (uuid), for binding sealed records to the account. */
  accountUserId(): string;
  /** "What {assistant} knows about you": the questionnaire answers (interests, rather-not subjects, likes, dislikes); null when never answered. */
  aboutYou(): Promise<AboutYouAnswers | null>;
  /** "Notes for the AI": what the person wrote for the assistant about themselves and how they like to be spoken to ("" when none). */
  chatNotes(): Promise<string>;
  /** The person's display name from their Chronicles settings, or null (prompts then say "the person"). */
  personName(): Promise<string | null>;
  /** The assistant's settings (name, look, voice, mode). Standard unless the person chose Extended. */
  assistant(): Promise<AssistantSettings>;
  /** Checked before every turn and every model call. */
  aiHold(): Promise<AiHold>;
  provider(): Promise<ProviderInfo>;
  request(request: HostRequest): Promise<HostResponse>;
  /**
   * Seal a record of the AI store with the AI data key and the given associated data (`aiRecordAad`, `aiTurnAad`).
   * The key is the host's own (it makes it the first time it is needed) and never enters Sam. Sam seals and opens
   * nothing but AI store records with these.
   */
  seal(plaintext: string, aad: string): Promise<Sealed>;
  /** Open a record of the AI store: with the AI data key, else (a record sealed before that key existed) the master key. Rejects as WebCrypto does (OperationError) when neither opens it. */
  open(sealed: Sealed, aad: string): Promise<string>;
  /** As open, also saying which key the record was under: for the one-time move to the AI data key (`moveToAiKey`). A host without it has nothing to move. */
  openWithKeyKind?(sealed: Sealed, aad: string): Promise<OpenedWithKey>;
  /** SHA-256 of a string, base64 (turn hash chain). */
  sha256(text: string): Promise<string>;
  shield: PrivacyShield;
  /** Chronicles reads: Extended mode only (null in Standard; the host also refuses them in Standard). */
  chronicles: ChroniclesReader | null;
  /** Reported when a model declines for safety reasons (counted per account, never the content). */
  reportRefusal(): Promise<void>;
  /** Prices per million tokens by model id (defaults with the person's overrides), for the cost estimate. */
  prices(): Promise<Record<string, ModelPrice>>;
  /** Called after every model call, in Standard and Extended alike (chat, recap, daily summary, tidying, letters): the host adds it to the month's totals (sealed setting aiUsage). */
  recordUsage(call: ModelCallUsage): Promise<void>;
}

/** What the AI store itself uses of the host: the move to the AI data key runs on just this (a re-encryption has no full host). */
export type StoreHost = Pick<SamHost, 'request' | 'now' | 'accountUserId' | 'seal' | 'open' | 'openWithKeyKind' | 'sha256'>;

// ---------------------------------------------------------------------------------------------
// What Sam gives back
// ---------------------------------------------------------------------------------------------

/** How far the move to the AI data key has got: records looked at, of all there are. */
export interface AiKeyMoveProgress { done: number; total: number }

/** What the move to the AI data key did. */
export interface AiKeyMoveResult {
  /** Every record that opens is under the AI data key now: the host can note the move done. */
  complete: boolean;
  /** Records sealed again with the AI data key, by table. */
  moved: Record<AiTable, number>;
  /** Records neither key opens (they didn't open before the move either): left as they are, never a reason the move is incomplete. */
  unreadable: number;
  /** What it found or left: a record that kept changing while it moved (then `complete` is false), a turn whose chain was already broken (kept broken, so it is still reported). */
  problems: string[];
}

export type TurnStep = 'conversation' | 'load' | 'build' | 'infer' | 'remember' | 'save' | 'recap' | 'title';

export type TurnEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; status: 'started' | 'done' | 'failed'; detail?: string }
  /** Each step's outcome and time, for the developer panel. A failed step is always reported, never skipped silently. */
  | { type: 'step'; step: TurnStep; ok: boolean; ms: number; detail?: string }
  | { type: 'error'; message: string; retryable: boolean }
  /** After each model call in the turn (the reply, and any tool rounds): its tokens and estimated cost. For the host's records, never shown in the chat. */
  | { type: 'usage'; call: ModelCallUsage }
  | { type: 'done'; turn: TurnResult };

export interface TurnInput {
  message: string;
  /** The conversation picked in the app; otherwise the last one if recent, else a new one (Extended), or the open chat (Standard). */
  conversationId?: string;
  /** Write the last reply again (Extended: its memory changes are undone once the new reply is saved). */
  regenerate?: boolean;
  /** "Edit my message" (Extended): the last exchange is withdrawn first, then this message is answered in its place. Standard: the app just leaves the old exchange out of openChat. */
  replacesLast?: boolean;
  /** Standard (required there): Chronicles' own assistant prompt, built by the app exactly as it always has been (client/src/utils/chatSave.ts
   *  chatSystemPrompt: persona, topics and save formats, /log rules, notes, medical, age, safe and eating rules). Standard sends
   *  it as the whole system prompt, unchanged, with no tools, and keeps Chronicles' house style on the reply
   *  (shared/src/ai/chatStyle.ts: one rewrite without banned phrases, then removal, and the emoji cap). A Standard turn without
   *  it stops with an error. */
  standardSystemPrompt?: string;
  /** Extended: the topics a save may go to (shared with AI) and their save formats, for the save instructions
   *  (shared/src/ai/saveCommands.ts). Saving is the person's: the model only suggests `/save` commands. */
  saveTargets?: SaveTargets;
  /** Extended, "Use memory here" switched off for this chat: the reply is written without the summary of the person, the last
   *  conversation's recap, or a search of memories or earlier conversations, and it makes no memory changes. The conversation
   *  is marked (AiConversation.memoryOff), for good: its recap goes into no other chat, search or summary. The subjects they
   *  would rather not talk about still apply. */
  withoutMemory?: boolean;
  /** The reply will be read aloud (the voice is on): Smith's voice-cue instructions go with it. */
  spoken?: boolean;
  /** Emoji reactions the person put on (or took off) the assistant's replies since their last message; they go with this message, as Smith sent them. */
  reactions?: ReactionChange[];
  /** The app's safety screening found risk in this message (stricter rules; see chatSafety). */
  touchesRisk?: boolean;
  /** The app's screening flagged an eating concern in this conversation: Chronicles' eating rules go on top of the safe rules. */
  eatingConcern?: boolean;
  /** Standard mode: the open chat so far (nothing is stored in Standard). */
  openChat?: { role: 'person' | 'assistant'; content: string }[];
  /** Cancels the turn. Extended: aborted before its reply is saved, the reply isn't stored (nor its memory changes); the person's
   *  message is, and the turn ends without `done`. */
  signal?: AbortSignal;
}

/** A reaction put on (emoji) or taken off (emoji null, was the old one) one of the assistant's replies. */
export interface ReactionChange {
  /** The reply's text (quoted, shortened). */
  reply: string;
  emoji: string | null;
  was?: string | null;
}

export interface TurnResult {
  /** Extended: the stored conversation. Standard: undefined (nothing stored). */
  conversationId?: string;
  personTurnId?: string;
  assistantTurnId?: string;
  text: string;
  model: string;
  /** Exactly what was sent (shield applied, as JSON), for the developer panel and "What was sent". Only in this result, for
   *  the session that got it: the stored turn keeps a small record of it (model, SHA-256 of the request, its size), never the request. */
  sent: string;
  memoryChanges: AiMemoryChange[];
  /** The whole turn's tokens and estimated cost (all its model calls). Saved on the turn in Extended; never shown in the chat (usage lives in settings). */
  usage: { tokens: TokenCounts; costUsd: number | null; provider: string; model: string };
}

export interface ConversationListItem {
  id: string;
  title: string;
  recap: string;
  app: AiApp;
  startedAt: string;
  lastTurnAt: string | null;
}

export interface ConversationDetail extends ConversationListItem {
  /** Some of it was had with "Use memory here" off. */
  memoryOff: boolean;
  turns: { id: string; seq: number; role: 'person' | 'assistant'; content: string; createdAt: string }[];
}

export interface DailySummaryResult {
  ok: boolean;
  /** Why it failed (the last good summary stays). */
  problem?: string;
  compiledAt?: string;
  sections?: Partial<Record<UserSummarySection, string>>;
  /** What the tidying changed, in words, for the view. */
  tidied: string[];
  /** Conversations whose recap was missing or behind their last turn and was written this run (Sam always gives it; 0 when it didn't get that far). */
  recapped?: number;
  /** Conversations without a title that were given one this run (Sam always gives it; 0 when it didn't get that far). */
  titled?: number;
}

/** A record from the AI store, opened: its id, version and timestamps beside what it holds. */
export interface Stored<Value> {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  value: Value;
}

/**
 * The AI store, for the assistant's view (and Sam itself). Extended only: every method rejects
 * with AI_STORE_NOT_ENABLED when the account has no AI tables. Saving bumps the version and
 * seals with the associated data; an edit made here is marked editedByPerson.
 */
export interface AiStoreApi {
  /** `enabled`: there and switched on; `exists`: there at all, on or off (where the server says). */
  status(): Promise<AiStoreStatus>;
  /** Turning Extended on: creates the account's AI tables (the server's POST /api/ai/enable). */
  enable(): Promise<void>;
  /** Turning Extended off: keep the data for later, or delete every AI table now. */
  disable(options: { keep: boolean }): Promise<void>;

  memories(): Promise<Stored<AiMemory>[]>;
  saveMemory(memory: AiMemory, existing?: { id: string; version: number }): Promise<Stored<AiMemory>>;
  deleteMemory(id: string): Promise<void>;

  letters(): Promise<Stored<AiLetter>[]>;
  saveLetter(letter: AiLetter, existing?: { id: string; version: number }): Promise<Stored<AiLetter>>;
  deleteLetter(id: string): Promise<void>;

  userSummary(): Promise<(Stored<AiUserSummary> & { compiledAt: string }) | null>;
  /** The person's edit of one section: kept as written until they clear it (text null). */
  editUserSummarySection(section: UserSummarySection, text: string | null): Promise<void>;

  /** Title or recap edited by the person. */
  editConversation(id: string, change: { title?: string; summary?: string }): Promise<void>;
  /** Deletes the conversation and its turns; with `withMemories`, the memories it produced too. */
  deleteConversation(id: string, options: { withMemories: boolean }): Promise<void>;

  /**
   * The one-time move of what was kept before the AI store (Smith's "AI Memory" and older topics, saved chats):
   * records already read and shaped by the app, written under the ids given, so running it again finds what is
   * already there (a create the server refuses as a version conflict) and skips it. A conversation already there
   * with fewer turns than given gets the rest appended. Never throws for one record: each failure is listed.
   */
  importLegacy(batch: LegacyImportBatch): Promise<LegacyImportResult>;
}

/** One record to move in, with the Chronicles entry it came from (for the failures list). */
export interface LegacyMemoryItem { id: string; entryId: number; memory: AiMemory }
export interface LegacyLetterItem { id: string; entryId: number; letter: AiLetter }
export interface LegacyConversationItem {
  id: string;
  entryId: number;
  conversation: AiConversation;
  startedAt: string;
  endedAt: string;
  /** A saved chat's turns, in order (none for a conversation kept only as a summary). */
  turns?: { role: 'person' | 'assistant'; content: string }[];
}
export interface LegacyImportBatch {
  memories: LegacyMemoryItem[];
  letters: LegacyLetterItem[];
  conversations: LegacyConversationItem[];
}
export interface LegacyImportCounts {
  added: number;
  alreadyThere: number;
  failed: { id: string; entryId: number; problem: string }[];
}
export interface LegacyImportResult {
  memories: LegacyImportCounts;
  letters: LegacyImportCounts;
  conversations: LegacyImportCounts;
}

/** The assistant: one instance per host. Holds no session; every call reads what it needs. */
export interface Sam {
  store: AiStoreApi;
  /** Ask for a letter (Extended): written as the writer (Smith's letters: checked, rewritten when it slips, titled), saved to the letters table with the writer's id. */
  writeLetter(request: {
    /** The writer (character) it comes from, as the person set them up; none = the assistant itself, with the default kind. */
    writer?: LetterWriter;
    /** What they wrote to ask for it ("yourMessage" in Smith), if anything. */
    prompt: string;
    title?: string;
    /** The app's safety screening (as for chat messages) found a sign of risk in what they asked for: Smith's letter safe rules go with it.
     *  A likely minor is never sent: the app refuses and locks, as Smith did. */
    touchesRisk?: boolean;
  }): Promise<Stored<AiLetter>>;
  turn(input: TurnInput): AsyncIterable<TurnEvent>;
  /** Extended only (empty in Standard). */
  conversations(): Promise<ConversationListItem[]>;
  conversation(id: string): Promise<ConversationDetail | null>;
  /** Bring conversations up to date (missing or stale recaps, missing titles), tidy memories and write the user summary. Runs when due (once a day) unless `force`. Extended only. */
  dailySummary(options?: { force?: boolean }): Promise<DailySummaryResult>;
  /**
   * Drops every section of the user summary Sam wrote when it was written with Chronicles material
   * (the person's own sections stay), so nothing hidden since stays in it; the next dailySummary
   * writes it again. Call it when what is hidden from AI changes, or Chronicles access is turned
   * off. Needs no model call. Answers whether anything was dropped.
   */
  forgetChroniclesInSummary(): Promise<boolean>;
  /** Ends a conversation: its final recap. */
  endConversation(conversationId: string): Promise<void>;
  /** Delete the last exchange of a stored conversation (Extended): withdrawn by a marker turn, its memories undone. */
  deleteLastExchange(conversationId: string): Promise<void>;
  /**
   * The one-time move to the AI data key: every record of the AI store still sealed with the master key (from before
   * the key existed) sealed again with it — memories, letters, conversations and the user summary saved as their next
   * version; turns sealed again in place, in order, each one's previous-turn hash worked out afresh from the turn
   * before as now sealed, and then the conversation's sealed head. Associated data as ever. The host runs it while its
   * key says the move isn't done (and before a re-encryption), and notes it done when `complete`. Safe to stop part way
   * and run again: what is already under the AI data key is left as it is. Works in either mode (it is upkeep of what
   * is stored, never a model call). While it moves a conversation, a turn or withdrawal in this instance waits, and the
   * move waits (briefly) for one under way.
   */
  moveToAiKey(options?: { onProgress?: (progress: AiKeyMoveProgress) => void }): Promise<AiKeyMoveResult>;
  /** "Output the full system prompt" (Extended): what the next message would send (system prompt in its two parts, and the tools), built by the
   *  same functions a turn uses. `message`: the message it would answer, when known (who leads the reply depends on it). No model call,
   *  nothing saved. Standard sends the app's own prompt (standardSystemPrompt): the app shows that itself. */
  systemPrompt(options?: { conversationId?: string; touchesRisk?: boolean; eatingConcern?: boolean; spoken?: boolean; withoutMemory?: boolean; saveTargets?: SaveTargets; message?: string }): Promise<string>;
}

// Re-exported for hosts and apps
export type { AiConversation, AiLetter, AiMemory, AiMemoryChange, AiTable, AiUserSummary, AssistantSettings };
