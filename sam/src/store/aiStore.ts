/**
 * The AI store over the host: rows go to and from the "chronicles" destination as ciphertext;
 * every record is sealed and opened by the host (the AI data key; records from before it, the
 * master key, until moveToAiKey moves them) with associated data binding it to the account,
 * its table, its id and its version (`aiRecordAad`), so a row swapped between records or
 * accounts, or an older version passed off as current, fails to open.
 *  - Memories, letters, conversations and the user summary: saved with version + 1 (1 creates),
 *    opened with the row's own version.
 *  - Turns: append-only, never otherwise updated (sealed again in place only by the move to the
 *    AI data key, store/moveToAiKey.ts); sealed with `aiTurnAad`, which binds each to its
 *    conversation and seq as well (turns sealed before that, with `aiRecordAad` at version 1, still
 *    open); each carries the SHA-256 of the previous turn's ciphertext (`previousTurnHash`),
 *    checked when turns are read.
 *  - Conversations also seal what the server could otherwise change unseen: the turn the recap
 *    covers through, and the conversation's head (its last turn's seq and the SHA-256 of that turn's
 *    ciphertext), updated whenever turns are appended. A conversation that loads with turns cut
 *    off its end, a different last turn, or a recap boundary that isn't the sealed one is reported
 *    (conversationProblems), never opened as if it were whole.
 *  - The user summary is one row per account, always under AI_USER_SUMMARY_ID.
 * Lists come in pages ({ rows, more }): asked again from the last row (since = its updatedAt;
 * turns: afterSeq = its seq) until there are no more, keeping each record's newest version.
 */
import {
  AI_STORE_FULL, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_USER_SUMMARY_ID, AI_VERSION_CONFLICT, aiConversationSchema, aiLetterSchema, aiMemorySchema,
  aiRecordAad, aiTurnAad, aiTurnSchema, aiUserSummarySchema,
  type AiConversation, type AiConversationRow, type AiLetter, type AiLetterRow, type AiMemory, type AiMemoryRow, type AiTable,
  type AiTurn, type AiTurnRow, type AiUserSummary, type AiUserSummaryRow,
} from '@chronicles/shared';
import type { AiStoreStatus } from '@chronicles/shared';
import type { Sealed, StoreHost, Stored } from '../contract.js';
import { AI_ROUTES } from './routes.js';
import { errorMessage, isPlainObject } from '../util/text.js';

/**
 * The memories and the user summary, kept between chat turns so a turn doesn't download them again
 * (every request costs database operations against the plan's quota). Shared by every AiStore on a
 * host, and only for the account that read them. A read made without `cached` refreshes them; a
 * memory written or deleted here is put in place; any other write that could change them (and any
 * write refused) drops them. Changes made on another device show within CACHE_MS.
 */
export const CACHE_MS = 5 * 60_000;
interface Kept<Value> { account: string; at: number; value: Value }
interface StoreCache {
  memories?: Kept<{ memories: Stored<AiMemory>[]; unreadable: number }>;
  summary?: Kept<(Stored<AiUserSummary> & { compiledAt: string }) | null>;
}
const caches = new WeakMap<object, StoreCache>();
/** Hosts whose server has no POST …/exchange yet (a chat turn is then saved in three requests). */
const noExchangeRoute = new WeakSet<object>();

/** Forget what was kept for this host (the session ended). */
export function clearAiStoreCache(host: object): void {
  caches.delete(host);
}

/** A turn to save in an exchange: its id, its seq and its value (chained when sealed). */
export interface ExchangeTurn {
  id: string;
  seq: number;
  turn: Omit<TurnRecord, 'previousTurnHash'>;
}

export interface ExchangeSaved {
  /** Each turn's ciphertext, in order (the last is the next turn's link). */
  ciphertexts: string[];
  /** The conversation as now stored, or null when it was refused once the turns were saved (`conversationError`). */
  conversation: OpenedConversation | null;
  conversationError?: StoreError;
}

/** Turns are append-only: sealed once. Turns sealed with aiRecordAad (before aiTurnAad) were sealed at this version. */
export const TURN_VERSION = 1;
/** A guard against a server that keeps saying there is more. */
const MAX_PAGES = 1_000;
const TURN_PAGE_SIZE = 1_000;

/** A store request the server refused, with its code (AI_VERSION_CONFLICT, AI_TURN_OUT_OF_ORDER…) or status. */
export class StoreError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'StoreError';
  }
}

/**
 * Whether an error from host.open means the record itself didn't open: authentication failed
 * (WebCrypto's OperationError: tampered, swapped, rolled back, or another account's), or the sealed
 * value couldn't be decoded. Anything else (the key locked or not loaded, the host unavailable)
 * says nothing about the record and is passed on as it is.
 */
export function isSealFailure(error: unknown): boolean {
  if (error instanceof SyntaxError) return true;
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'OperationError' || name === 'InvalidCharacterError' || name === 'DataError';
}

/** A record that didn't open with its associated data (tampered, swapped, rolled back, or another account's), or didn't decode. */
export class SealError extends Error {
  constructor(readonly table: AiTable, readonly id: string, cause: unknown) {
    super(`A ${table} record (${id}) could not be opened: ${errorMessage(cause)}`);
    this.name = 'SealError';
  }
}

/** A stored turn, as sealed. */
export type TurnRecord = AiTurn;

export interface OpenedTurn {
  row: AiTurnRow;
  turn: TurnRecord;
}

/** A conversation's last turn: its seq and the SHA-256 of its ciphertext (as the hash chain takes it). */
export interface ConversationHead {
  seq: number;
  turnHash: string;
}

/** What a conversation seals beside its value, so the server can't change it unseen. */
interface ConversationIntegrity {
  /** The turn the recap covers through, as the row's summarizedThroughSeq was set. */
  summarizedThroughSeq: number;
  /** The last turn when this version was saved (absent: saved before turns were appended, or by an older version). */
  head?: ConversationHead;
}

export interface OpenedConversation {
  row: AiConversationRow;
  value: AiConversation;
  /** What it sealed beside its value (absent on a conversation saved before this was kept). */
  integrity?: ConversationIntegrity;
}

export interface ChainCheck {
  ok: boolean;
  problem?: string;
}

function integrityOf(plain: unknown): ConversationIntegrity | undefined {
  if (!isPlainObject(plain) || !isPlainObject(plain.integrity)) return undefined;
  const { summarizedThroughSeq, head } = plain.integrity;
  if (typeof summarizedThroughSeq !== 'number') return undefined;
  const validHead = isPlainObject(head) && typeof head.seq === 'number' && typeof head.turnHash === 'string'
    ? { seq: head.seq, turnHash: head.turnHash } : undefined;
  return { summarizedThroughSeq, ...(validHead ? { head: validHead } : {}) };
}

export class AiStore {
  constructor(private readonly host: StoreHost) {}

  // ---- what is kept between turns ----

  private get cache(): StoreCache {
    let cache = caches.get(this.host);
    if (!cache) { cache = {}; caches.set(this.host, cache); }
    return cache;
  }

  private fresh<Value>(kept: Kept<Value> | undefined): Value | undefined {
    if (!kept || kept.account !== this.host.accountUserId()) return undefined;
    return this.host.now().getTime() - kept.at <= CACHE_MS ? kept.value : undefined;
  }

  private keep<Value>(value: Value): Kept<Value> {
    return { account: this.host.accountUserId(), at: this.host.now().getTime(), value };
  }

  private dropCache(): void {
    caches.delete(this.host);
  }

  /** The kept memories, changed in place (when there are any, for this account). */
  private changeKeptMemories(change: (memories: Stored<AiMemory>[]) => Stored<AiMemory>[]): void {
    const kept = this.cache.memories;
    if (!kept || kept.account !== this.host.accountUserId()) return;
    kept.value = { ...kept.value, memories: change(kept.value.memories) };
  }

  // ---- the wire ----

  /**
   * `keepsCache`: a write that changes neither the memories nor the summary, or one whose caller
   * puts its result in place; any other write drops what is kept, and so does any write refused.
   */
  async call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, keepsCache = false): Promise<unknown> {
    if (method !== 'GET' && !keepsCache) this.dropCache();
    let response: Awaited<ReturnType<StoreHost['request']>>;
    try {
      response = await this.host.request({ destination: 'chronicles', method, path, ...(body !== undefined ? { body } : {}) });
    } catch (error) {
      if (method !== 'GET') this.dropCache();
      throw error;
    }
    if (method !== 'GET' && (response.status < 200 || response.status >= 300)) this.dropCache();
    let data: unknown = null;
    try { data = await response.json(); } catch { data = null; }
    if (response.status < 200 || response.status >= 300) {
      const record = isPlainObject(data) ? data : {};
      const code = typeof record.code === 'string' ? record.code : typeof record.error === 'string' ? record.error : undefined;
      if (code === AI_STORE_NOT_ENABLED) throw new Error(AI_STORE_NOT_ENABLED);
      if (code === AI_VERSION_CONFLICT || code === AI_TURN_OUT_OF_ORDER) throw new StoreError(code, response.status, code);
      if (code === AI_STORE_FULL) {
        const message = typeof record.message === 'string' && record.message ? record.message : 'The AI store is full.';
        throw new StoreError(message, response.status, code);
      }
      throw new StoreError(`The AI store answered ${response.status}${code ? `: ${code}` : ''}`, response.status, code);
    }
    return data;
  }

  private page<Row>(data: unknown): { rows: Row[]; more: boolean } {
    if (isPlainObject(data) && Array.isArray(data.rows)) return { rows: data.rows as Row[], more: data.more === true };
    return { rows: [], more: false };
  }

  /** Every row of a list (memories, letters, conversations), page by page; each id once, at its newest version. */
  async listAll<Row extends { id: string; version: number; updatedAt: string }>(basePath: string): Promise<Row[]> {
    const byId = new Map<string, Row>();
    let since: string | undefined;
    for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
      const path = since ? `${basePath}?since=${encodeURIComponent(since)}` : basePath;
      const { rows, more } = this.page<Row>(await this.call('GET', path));
      let added = 0;
      for (const row of rows) {
        const known = byId.get(row.id);
        if (!known || known.version < row.version) { byId.set(row.id, row); added++; }
      }
      if (!more || rows.length === 0 || added === 0) break;
      since = rows[rows.length - 1].updatedAt;
    }
    return [...byId.values()];
  }

  private row<Row>(data: unknown): Row | undefined {
    return isPlainObject(data) && isPlainObject(data.row) ? data.row as Row : undefined;
  }

  // ---- sealing ----

  aad(table: AiTable, id: string, version: number): string {
    return aiRecordAad(this.host.accountUserId(), table, id, version);
  }

  async seal(table: AiTable, id: string, version: number, value: unknown): Promise<Sealed> {
    return this.host.seal(JSON.stringify(value), this.aad(table, id, version));
  }

  async open(table: AiTable, id: string, version: number, sealed: { ciphertext: string | null; iv: string | null }): Promise<unknown> {
    if (!sealed.ciphertext || !sealed.iv) throw new SealError(table, id, new Error('no sealed value'));
    try {
      return JSON.parse(await this.host.open({ ciphertext: sealed.ciphertext, iv: sealed.iv }, this.aad(table, id, version)));
    } catch (error) {
      if (!isSealFailure(error)) throw error;
      throw new SealError(table, id, error);
    }
  }

  // ---- status ----

  async status(): Promise<AiStoreStatus> {
    const data = await this.call('GET', AI_ROUTES.enable);
    const record = isPlainObject(data) ? data : {};
    return { enabled: record.enabled === true, ...(typeof record.exists === 'boolean' ? { exists: record.exists } : {}) };
  }

  // ---- memories ----

  /**
   * Every memory that isn't deleted, opened; those that don't open are counted, not returned.
   * `cached`: what was kept, when fresh (a chat turn); otherwise read and kept.
   */
  async memories(options: { cached?: boolean } = {}): Promise<{ memories: Stored<AiMemory>[]; unreadable: number }> {
    const kept = options.cached ? this.fresh(this.cache.memories) : undefined;
    if (kept) return { memories: [...kept.memories], unreadable: kept.unreadable };
    const rows = await this.listAll<AiMemoryRow>(AI_ROUTES.memories);
    const memories: Stored<AiMemory>[] = [];
    let unreadable = 0;
    for (const row of rows) {
      if (row.deletedAt || !row.ciphertext) continue;
      try {
        const value = aiMemorySchema.parse(await this.open('memories', row.id, row.version, row));
        memories.push({ id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, value });
      } catch {
        unreadable++;
      }
    }
    this.cache.memories = this.keep({ memories: [...memories], unreadable });
    return { memories, unreadable };
  }

  async putMemory(id: string, version: number, memory: AiMemory): Promise<Stored<AiMemory>> {
    const value = aiMemorySchema.parse(memory);
    const sealed = await this.seal('memories', id, version, value);
    const row = this.row<AiMemoryRow>(await this.call('PUT', AI_ROUTES.memory(id), { ...sealed, version }, true));
    const saved: Stored<AiMemory> = { id, version, createdAt: row?.createdAt ?? this.host.now().toISOString(), updatedAt: row?.updatedAt ?? this.host.now().toISOString(), value };
    this.changeKeptMemories(memories => [...memories.filter(memory => memory.id !== id), saved]);
    return saved;
  }

  async deleteMemory(id: string): Promise<void> {
    await this.call('DELETE', AI_ROUTES.memory(id), undefined, true);
    this.changeKeptMemories(memories => memories.filter(memory => memory.id !== id));
  }

  // ---- letters ----

  async letters(): Promise<Stored<AiLetter>[]> {
    const rows = await this.listAll<AiLetterRow>(AI_ROUTES.letters);
    const letters: Stored<AiLetter>[] = [];
    for (const row of rows) {
      if (row.deletedAt || !row.ciphertext) continue;
      try {
        const value = aiLetterSchema.parse(await this.open('letters', row.id, row.version, row));
        letters.push({ id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, value });
      } catch { /* a letter that doesn't open isn't shown */ }
    }
    return letters;
  }

  async putLetter(id: string, version: number, letter: AiLetter): Promise<Stored<AiLetter>> {
    const value = aiLetterSchema.parse(letter);
    const sealed = await this.seal('letters', id, version, value);
    const row = this.row<AiLetterRow>(await this.call('PUT', AI_ROUTES.letter(id), { ...sealed, version }));
    return { id, version, createdAt: row?.createdAt ?? this.host.now().toISOString(), updatedAt: row?.updatedAt ?? this.host.now().toISOString(), value };
  }

  async deleteLetter(id: string): Promise<void> {
    await this.call('DELETE', AI_ROUTES.letter(id));
  }

  // ---- the user summary ----

  /** The summary's id: one row per account, always the same id. */
  private readonly summaryId = AI_USER_SUMMARY_ID;

  /** `cached`: what was kept, when fresh (a chat turn); otherwise read and kept. */
  async userSummary(options: { cached?: boolean } = {}): Promise<(Stored<AiUserSummary> & { compiledAt: string }) | null> {
    if (options.cached) {
      const kept = this.cache.summary;
      if (this.fresh(kept) !== undefined && kept) return kept.value;
    }
    const data = await this.call('GET', AI_ROUTES.userSummary);
    const row = isPlainObject(data) ? (data.row as AiUserSummaryRow | null | undefined) ?? null : null;
    if (!row || !isPlainObject(row) || !row.ciphertext) {
      this.cache.summary = this.keep(null);
      return null;
    }
    const value = aiUserSummarySchema.parse(await this.open('userSummary', this.summaryId, row.version, row));
    const summary = { id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, compiledAt: row.compiledAt, value };
    this.cache.summary = this.keep(summary);
    return summary;
  }

  /** The stored summary's version without opening it (to replace one that doesn't open), or 0. */
  async userSummaryVersion(): Promise<number> {
    const data = await this.call('GET', AI_ROUTES.userSummary);
    const row = isPlainObject(data) && isPlainObject(data.row) ? data.row : null;
    return row && typeof row.version === 'number' ? row.version : 0;
  }

  async putUserSummary(version: number, summary: AiUserSummary, compiledAt: string): Promise<void> {
    const value = aiUserSummarySchema.parse(summary);
    const sealed = await this.seal('userSummary', this.summaryId, version, value);
    await this.call('PUT', AI_ROUTES.userSummary, { ...sealed, version, compiledAt });
  }

  // ---- conversations ----

  async conversationRows(): Promise<AiConversationRow[]> {
    return this.listAll<AiConversationRow>(AI_ROUTES.conversations);
  }

  async openConversation(row: AiConversationRow): Promise<OpenedConversation> {
    const plain = await this.open('conversations', row.id, row.version, row);
    const integrity = integrityOf(plain);
    return { row, value: aiConversationSchema.parse(plain), ...(integrity ? { integrity } : {}) };
  }

  /**
   * Saves a conversation at `version` (1 creates). Its recap boundary is sealed with it, and its
   * head when given. Answers the conversation as now stored.
   */
  async putConversation(
    id: string,
    version: number,
    value: AiConversation,
    meta: { startedAt: string; endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null },
    head?: ConversationHead,
  ): Promise<OpenedConversation> {
    const parsed = aiConversationSchema.parse(value);
    const integrity: ConversationIntegrity = { summarizedThroughSeq: meta.summarizedThroughSeq, ...(head ? { head } : {}) };
    const sealed = await this.seal('conversations', id, version, { ...parsed, integrity });
    const stored = this.row<AiConversationRow>(await this.call('PUT', AI_ROUTES.conversation(id), { ...sealed, version, ...meta }, true));
    const now = this.host.now().toISOString();
    const row: AiConversationRow = stored ?? {
      id, ...sealed, version, createdAt: now, updatedAt: now, lastTurnAt: null, ...meta,
    };
    return { row, value: parsed, integrity };
  }

  /**
   * A changed conversation: the next version, with the row's other fields kept unless given, and
   * its head kept unless a new one is given. Answers the conversation as now stored.
   */
  async updateConversation(
    opened: OpenedConversation,
    value: AiConversation,
    change: Partial<{ endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null }> = {},
    head?: ConversationHead,
  ): Promise<OpenedConversation> {
    const { row } = opened;
    return this.putConversation(row.id, row.version + 1, value, {
      startedAt: row.startedAt,
      endedAt: change.endedAt !== undefined ? change.endedAt : row.endedAt,
      summarizedThroughSeq: change.summarizedThroughSeq ?? row.summarizedThroughSeq,
      summaryUpdatedAt: change.summaryUpdatedAt !== undefined ? change.summaryUpdatedAt : row.summaryUpdatedAt,
    }, head ?? opened.integrity?.head);
  }

  /** The head to seal after appending a turn: its seq and the SHA-256 of its ciphertext. */
  async headOf(seq: number, ciphertext: string): Promise<ConversationHead> {
    return { seq, turnHash: await this.host.sha256(ciphertext) };
  }

  /**
   * What doesn't match what the conversation sealed, given the turns read (in seq order, the last
   * of the conversation among them): turns cut off its end, a last turn that isn't the sealed one,
   * or a recap boundary other than the sealed one. Empty when it matches, or when nothing was sealed.
   */
  async conversationProblems(opened: OpenedConversation, rows: AiTurnRow[]): Promise<string[]> {
    const { integrity, row } = opened;
    if (!integrity) return [];
    const problems: string[] = [];
    if (row.summarizedThroughSeq !== integrity.summarizedThroughSeq) {
      problems.push(`the recap is said to cover through turn ${row.summarizedThroughSeq}, but the conversation sealed turn ${integrity.summarizedThroughSeq}`);
    }
    const { head } = integrity;
    if (head && head.seq > 0) {
      const lastSeq = rows.length ? rows[rows.length - 1].seq : 0;
      if (lastSeq < head.seq) {
        problems.push(`turns after ${lastSeq} are missing (the conversation sealed turn ${head.seq} as its last)`);
      } else {
        const sealedLast = rows.find(candidate => candidate.seq === head.seq);
        if (sealedLast && await this.host.sha256(sealedLast.ciphertext) !== head.turnHash) {
          problems.push(`turn ${head.seq} isn't the turn the conversation sealed as its last`);
        }
      }
    }
    return problems;
  }

  async deleteConversation(id: string): Promise<void> {
    await this.call('DELETE', AI_ROUTES.conversation(id));
  }

  // ---- turns ----

  /** Turns with seq above `afterSeq`, in order (filtered here too, whatever the server sent). */
  async turnRows(conversationId: string, afterSeq = 0): Promise<AiTurnRow[]> {
    const rows: AiTurnRow[] = [];
    let after = afterSeq;
    for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
      const page = this.page<AiTurnRow>(await this.call('GET', AI_ROUTES.turns(conversationId, after, TURN_PAGE_SIZE)));
      const fresh = page.rows.filter(row => row.seq > after);
      rows.push(...fresh);
      if (!page.more || fresh.length === 0) break;
      after = Math.max(...fresh.map(row => row.seq));
    }
    return rows.filter(row => row.seq > afterSeq).sort((first, second) => first.seq - second.seq);
  }

  /** The associated data a turn is sealed with: its account, conversation, seq and id. */
  turnAad(conversationId: string, seq: number, id: string): string {
    return aiTurnAad(this.host.accountUserId(), conversationId, seq, id);
  }

  /** Opens a turn with the associated data that binds it to its conversation and seq, or (a turn sealed before that) to its id alone. */
  async openTurn(row: AiTurnRow): Promise<OpenedTurn> {
    const sealed = { ciphertext: row.ciphertext, iv: row.iv };
    let plain: string;
    try {
      plain = await this.host.open(sealed, this.turnAad(row.conversationId, row.seq, row.id));
    } catch (bound) {
      if (!isSealFailure(bound)) throw bound;
      try {
        plain = await this.host.open(sealed, this.aad('turns', row.id, TURN_VERSION));
      } catch (unbound) {
        if (!isSealFailure(unbound)) throw unbound;
        throw new SealError('turns', row.id, bound);
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plain);
    } catch (error) {
      throw new SealError('turns', row.id, error);
    }
    return { row, turn: aiTurnSchema.parse(parsed) };
  }

  /**
   * Checks the hash chain over consecutive turns: each one's seq follows the one before, and its
   * previousTurnHash is the SHA-256 of the one before's ciphertext ("" for the first turn).
   * `expectedFirstSeq`: the seq the rows should start at (a missing turn before it is a break).
   */
  async verifyChain(rows: AiTurnRow[], turns: Map<string, TurnRecord>, expectedFirstSeq?: number): Promise<ChainCheck> {
    if (rows.length === 0) return { ok: true };
    if (expectedFirstSeq !== undefined && rows[0].seq !== expectedFirstSeq) {
      return { ok: false, problem: `turn ${expectedFirstSeq} is missing (the first turn read is ${rows[0].seq})` };
    }
    const first = turns.get(rows[0].id);
    if (rows[0].seq === 1 && first && first.previousTurnHash !== '') {
      return { ok: false, problem: 'the first turn claims a turn before it' };
    }
    for (let position = 1; position < rows.length; position++) {
      const previous = rows[position - 1];
      const current = rows[position];
      if (current.seq !== previous.seq + 1) return { ok: false, problem: `turn ${previous.seq + 1} is missing` };
      const turn = turns.get(current.id);
      if (!turn) continue;
      const expected = await this.host.sha256(previous.ciphertext);
      if (turn.previousTurnHash !== expected) return { ok: false, problem: `turn ${current.seq} doesn't follow turn ${previous.seq}` };
    }
    return { ok: true };
  }

  /** Appends a turn: sealed, chained to the previous turn's ciphertext, at exactly the next seq. Returns its ciphertext (the next turn's link). */
  async appendTurn(conversationId: string, id: string, seq: number, turn: Omit<TurnRecord, 'previousTurnHash'>, previousCiphertext: string | null): Promise<string> {
    return (await this.appendTurnRow(conversationId, id, seq, turn, previousCiphertext)).ciphertext;
  }

  /**
   * A turn's sealed value replaced in place (the move to the AI data key): the same id, conversation and seq. The
   * server refuses (404) a turn that isn't there at exactly those, so this never makes or moves one.
   */
  async resealTurn(conversationId: string, id: string, seq: number, sealed: Sealed): Promise<void> {
    await this.call('PUT', AI_ROUTES.turn(conversationId, id), { seq, ...sealed });
  }

  /** appendTurn, also answering the stored row (its createdAt is the server's time for the turn). */
  async appendTurnRow(
    conversationId: string, id: string, seq: number, turn: Omit<TurnRecord, 'previousTurnHash'>, previousCiphertext: string | null,
  ): Promise<{ ciphertext: string; row: AiTurnRow | undefined }> {
    const previousTurnHash = previousCiphertext ? await this.host.sha256(previousCiphertext) : '';
    const value: TurnRecord = aiTurnSchema.parse({ ...turn, previousTurnHash });
    const sealed = await this.host.seal(JSON.stringify(value), this.turnAad(conversationId, seq, id));
    const row = this.row<AiTurnRow>(await this.call('POST', AI_ROUTES.turns(conversationId), { id, seq, ...sealed }, true));
    return { ciphertext: sealed.ciphertext, row };
  }

  /**
   * A chat turn saved in one request: `turns` sealed and chained from `previousCiphertext`, appended
   * in order, then the conversation saved at its next version with `value` (and `change`) and its
   * new head. A turn refused throws, as appendTurn would. A conversation refused once the turns are
   * saved is answered as `conversationError`, the turns standing. A server without the route (or an
   * AI app session whose allowlist predates it) gets the same writes as separate requests.
   */
  async saveExchange(
    opened: OpenedConversation,
    turns: ExchangeTurn[],
    previousCiphertext: string | null,
    value: AiConversation,
    change: Partial<{ endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null }> = {},
  ): Promise<ExchangeSaved> {
    const conversationId = opened.row.id;
    const sealedTurns: { id: string; seq: number; ciphertext: string; iv: string }[] = [];
    let previous = previousCiphertext;
    for (const { id, seq, turn } of turns) {
      const previousTurnHash = previous ? await this.host.sha256(previous) : '';
      const record: TurnRecord = aiTurnSchema.parse({ ...turn, previousTurnHash });
      const sealed = await this.host.seal(JSON.stringify(record), this.turnAad(conversationId, seq, id));
      sealedTurns.push({ id, seq, ...sealed });
      previous = sealed.ciphertext;
    }
    const last = sealedTurns[sealedTurns.length - 1];
    const head = await this.headOf(last.seq, last.ciphertext);
    const { row } = opened;
    const meta = {
      startedAt: row.startedAt,
      endedAt: change.endedAt !== undefined ? change.endedAt : row.endedAt,
      summarizedThroughSeq: change.summarizedThroughSeq ?? row.summarizedThroughSeq,
      summaryUpdatedAt: change.summaryUpdatedAt !== undefined ? change.summaryUpdatedAt : row.summaryUpdatedAt,
    };
    const version = row.version + 1;
    const parsed = aiConversationSchema.parse(value);
    const integrity: ConversationIntegrity = { summarizedThroughSeq: meta.summarizedThroughSeq, head };
    const sealedConversation = await this.seal('conversations', conversationId, version, { ...parsed, integrity });
    const conversationBody = { ...sealedConversation, version, ...meta };
    const ciphertexts = sealedTurns.map(turn => turn.ciphertext);
    const opening = (stored: AiConversationRow | undefined): OpenedConversation => {
      const now = this.host.now().toISOString();
      return { row: stored ?? { id: conversationId, ...sealedConversation, version, createdAt: row.createdAt, updatedAt: now, lastTurnAt: now, ...meta }, value: parsed, integrity };
    };

    if (!noExchangeRoute.has(this.host)) {
      try {
        const data = await this.call('POST', AI_ROUTES.exchange(conversationId), { turns: sealedTurns, conversation: conversationBody }, true);
        const record = isPlainObject(data) ? data : {};
        if (isPlainObject(record.conversationError)) {
          const refused = record.conversationError;
          const code = typeof refused.error === 'string' ? refused.error : undefined;
          const status = typeof refused.status === 'number' ? refused.status : 500;
          return { ciphertexts, conversation: null, conversationError: new StoreError(`The AI store answered ${status}${code ? `: ${code}` : ''}`, status, code) };
        }
        return { ciphertexts, conversation: opening(this.row<AiConversationRow>(record.conversation)) };
      } catch (error) {
        // Refused before anything was written: a server from before the route (404 Not found), or an allowlist without it (403)
        const routeMissing = error instanceof StoreError
          && ((error.status === 404 && error.code !== AI_STORE_NOT_ENABLED && error.code !== 'Conversation not found') || error.status === 403);
        if (!routeMissing) throw error;
        noExchangeRoute.add(this.host);
      }
    }
    for (const turn of sealedTurns) await this.call('POST', AI_ROUTES.turns(conversationId), turn, true);
    try {
      const stored = this.row<AiConversationRow>(await this.call('PUT', AI_ROUTES.conversation(conversationId), conversationBody, true));
      return { ciphertexts, conversation: opening(stored) };
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      return { ciphertexts, conversation: null, conversationError: error };
    }
  }
}
