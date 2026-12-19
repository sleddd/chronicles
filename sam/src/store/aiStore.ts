/**
 * The AI store over the host: rows go to and from the "chronicles" destination as ciphertext;
 * every record is sealed and opened by the host with associated data binding it to the account,
 * its table, its id and its version (`aiRecordAad`), so a row swapped between records or
 * accounts, or an older version passed off as current, fails to open.
 *  - Memories, letters, conversations and the user summary: saved with version + 1 (1 creates),
 *    opened with the row's own version.
 *  - Turns: append-only, never updated, so always version 1; each carries the SHA-256 of the
 *    previous turn's ciphertext (`previousTurnHash`), checked when turns are read.
 *  - The user summary is one row per account, always under AI_USER_SUMMARY_ID.
 * Lists come in pages ({ rows, more }): asked again from the last row (since = its updatedAt;
 * turns: afterSeq = its seq) until there are no more, keeping each record's newest version.
 */
import {
  AI_STORE_FULL, AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_USER_SUMMARY_ID, AI_VERSION_CONFLICT, aiConversationSchema, aiLetterSchema, aiMemorySchema,
  aiRecordAad, aiTurnSchema, aiUserSummarySchema,
  type AiConversation, type AiConversationRow, type AiLetter, type AiLetterRow, type AiMemory, type AiMemoryRow, type AiTable,
  type AiTurn, type AiTurnRow, type AiUserSummary, type AiUserSummaryRow,
} from '@chronicles/shared';
import type { SamHost, Sealed, Stored, WriteProposal } from '../contract.js';
import { AI_ROUTES } from './routes.js';
import { errorMessage, isPlainObject } from '../util/text.js';

/** Turns are append-only: sealed once, at this version. */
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

/** A record that didn't open with its associated data (tampered, swapped, rolled back, or another account's). */
export class SealError extends Error {
  constructor(readonly table: AiTable, readonly id: string, cause: unknown) {
    super(`A ${table} record (${id}) could not be opened: ${errorMessage(cause)}`);
    this.name = 'SealError';
  }
}

/** What an assistant turn keeps beside the shared turn record: the proposals it made, for the next turn's approvals. */
export type TurnRecord = AiTurn & { proposals?: WriteProposal[] };

export interface OpenedTurn {
  row: AiTurnRow;
  turn: TurnRecord;
}

export interface OpenedConversation {
  row: AiConversationRow;
  value: AiConversation;
}

export interface ChainCheck {
  ok: boolean;
  problem?: string;
}

const proposalList = (value: unknown): WriteProposal[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is WriteProposal =>
    isPlainObject(item) && typeof item.id === 'string' && typeof item.kind === 'string' && typeof item.topic === 'string' && typeof item.preview === 'string');
};

export class AiStore {
  constructor(private readonly host: SamHost) {}

  // ---- the wire ----

  async call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    const response = await this.host.request({ destination: 'chronicles', method, path, ...(body !== undefined ? { body } : {}) });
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
      throw new SealError(table, id, error);
    }
  }

  // ---- status ----

  async status(): Promise<{ enabled: boolean }> {
    const data = await this.call('GET', AI_ROUTES.enable);
    return { enabled: isPlainObject(data) && data.enabled === true };
  }

  // ---- memories ----

  /** Every memory that isn't deleted, opened; those that don't open are counted, not returned. */
  async memories(): Promise<{ memories: Stored<AiMemory>[]; unreadable: number }> {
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
    return { memories, unreadable };
  }

  async putMemory(id: string, version: number, memory: AiMemory): Promise<Stored<AiMemory>> {
    const value = aiMemorySchema.parse(memory);
    const sealed = await this.seal('memories', id, version, value);
    const row = this.row<AiMemoryRow>(await this.call('PUT', AI_ROUTES.memory(id), { ...sealed, version }));
    return { id, version, createdAt: row?.createdAt ?? this.host.now().toISOString(), updatedAt: row?.updatedAt ?? this.host.now().toISOString(), value };
  }

  async deleteMemory(id: string): Promise<void> {
    await this.call('DELETE', AI_ROUTES.memory(id));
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

  async userSummary(): Promise<(Stored<AiUserSummary> & { compiledAt: string }) | null> {
    const data = await this.call('GET', AI_ROUTES.userSummary);
    const row = isPlainObject(data) ? (data.row as AiUserSummaryRow | null | undefined) ?? null : null;
    if (!row || !isPlainObject(row) || !row.ciphertext) return null;
    const value = aiUserSummarySchema.parse(await this.open('userSummary', this.summaryId, row.version, row));
    return { id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, compiledAt: row.compiledAt, value };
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
    return { row, value: aiConversationSchema.parse(await this.open('conversations', row.id, row.version, row)) };
  }

  async putConversation(
    id: string,
    version: number,
    value: AiConversation,
    meta: { startedAt: string; endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null },
  ): Promise<void> {
    const sealed = await this.seal('conversations', id, version, aiConversationSchema.parse(value));
    await this.call('PUT', AI_ROUTES.conversation(id), { ...sealed, version, ...meta });
  }

  /** A changed conversation: the next version, with the row's other fields kept unless given. */
  async updateConversation(
    opened: OpenedConversation,
    value: AiConversation,
    change: Partial<{ endedAt: string | null; summarizedThroughSeq: number; summaryUpdatedAt: string | null }> = {},
  ): Promise<void> {
    const { row } = opened;
    await this.putConversation(row.id, row.version + 1, value, {
      startedAt: row.startedAt,
      endedAt: change.endedAt !== undefined ? change.endedAt : row.endedAt,
      summarizedThroughSeq: change.summarizedThroughSeq ?? row.summarizedThroughSeq,
      summaryUpdatedAt: change.summaryUpdatedAt !== undefined ? change.summaryUpdatedAt : row.summaryUpdatedAt,
    });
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

  async openTurn(row: AiTurnRow): Promise<OpenedTurn> {
    const plain = await this.open('turns', row.id, TURN_VERSION, row);
    const turn: TurnRecord = aiTurnSchema.parse(plain);
    const proposals = isPlainObject(plain) ? proposalList(plain.proposals) : undefined;
    if (proposals?.length) turn.proposals = proposals;
    return { row, turn };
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

  /** appendTurn, also answering the stored row (its createdAt is the server's time for the turn). */
  async appendTurnRow(
    conversationId: string, id: string, seq: number, turn: Omit<TurnRecord, 'previousTurnHash'>, previousCiphertext: string | null,
  ): Promise<{ ciphertext: string; row: AiTurnRow | undefined }> {
    const previousTurnHash = previousCiphertext ? await this.host.sha256(previousCiphertext) : '';
    const { proposals, ...record } = turn;
    const value: TurnRecord = { ...aiTurnSchema.parse({ ...record, previousTurnHash }) };
    if (proposals?.length) value.proposals = proposals;
    const sealed = await this.seal('turns', id, TURN_VERSION, value);
    const row = this.row<AiTurnRow>(await this.call('POST', AI_ROUTES.turns(conversationId), { id, seq, ...sealed }));
    return { ciphertext: sealed.ciphertext, row };
  }
}
