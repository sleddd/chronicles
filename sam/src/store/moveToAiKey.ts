/**
 * The one-time move of the AI store from the master key to the AI data key.
 *
 * Before the AI data key existed every record was sealed with the master key, so a password
 * change that re-encrypted the journal (a new master key) left them unreadable. The host now
 * seals with the AI data key and opens with it first, falling back to the master key; this moves
 * what is still under the master key, once, so nothing depends on the master key any more:
 *  - memories, letters, conversations and the user summary: opened, and the same plaintext sealed
 *    again as the next version (their routes' version rule, as any save). A record that changed
 *    meanwhile (a version conflict) is read again and moved in a later round;
 *  - turns: sealed again in place (PUT …/turns/:turnId: same id, conversation and seq), in seq
 *    order. Each turn carries the SHA-256 of the turn before's ciphertext, and that ciphertext
 *    changes when the turn before is sealed again, so each one's previous-turn hash is worked out
 *    afresh from the turn before as now sealed. A link that held before the move holds after it;
 *    one that was already broken is kept broken (its old hash, which matches nothing), so the
 *    move never makes a break look whole. Turns added while a conversation moves (another tab)
 *    are read and moved too;
 *  - then the conversation, saved with its sealed head moved to the new hash of the same turn
 *    (when the head matched that turn before; otherwise kept as it was, still reported).
 * Associated data is unchanged (aiRecordAad, aiTurnAad): only the key changes. A turn sealed
 * before aiTurnAad existed is sealed again with aiTurnAad.
 *
 * Safe to stop anywhere and run again: a record already under the AI data key is left as it is,
 * found by opening it. A move cut short between two turns leaves one link that can't be checked
 * (the turn before has its new ciphertext, the turn after still names the old): it is taken as
 * holding when the turn after is bound to its conversation and seq by its own associated data.
 * Records neither key opens were unreadable before and are left as they are.
 */
import {
  AI_USER_SUMMARY_ID, AI_VERSION_CONFLICT,
  type AiConversationRow, type AiLetterRow, type AiMemoryRow, type AiTable, type AiTurnRow, type AiUserSummaryRow,
} from '@chronicles/shared';
import type { AiKeyMoveProgress, AiKeyMoveResult, OpenedWithKey, Sealed, StoreHost } from '../contract.js';
import { AiStore, isSealFailure, StoreError, TURN_VERSION, type ConversationHead } from './aiStore.js';
import { AI_ROUTES } from './routes.js';
import { isPlainObject } from '../util/text.js';

/** How many times a list is read again for records that changed while they moved. */
const RECORD_ROUNDS = 3;
/** How many times a conversation's turns are read again for turns added while it moved. */
const TURN_PASSES = 5;

export interface MoveToAiKeyOptions {
  onProgress?: (progress: AiKeyMoveProgress) => void;
  /** Runs one conversation's move with nothing else writing turns meanwhile (Sam's own instance: sam.ts). */
  exclusive?: <Result>(work: () => Promise<Result>) => Promise<Result>;
}

type ListedTable = 'memories' | 'letters';
type VersionedOutcome = 'moved' | 'already' | 'unreadable' | 'conflict';

/** A record as the move reads it: opened, and which key it was under. */
interface OpenedTurnForMove extends OpenedWithKey {
  /** Opened with aiTurnAad, which binds it to its conversation and seq (false: a turn sealed before that, bound to its id). */
  boundToPlace: boolean;
}

/** One turn as the walk left it. */
interface WalkedTurn {
  /** SHA-256 of its ciphertext as read, before the move changed it (what a turn after it was chained to). */
  readHash: string;
  /** Its ciphertext now. */
  ciphertext: string;
  /** It was under the AI data key when read (sealed again by an earlier run, or written since the key existed). */
  readUnderAiKey: boolean;
}

export async function moveToAiKey(host: StoreHost, options: MoveToAiKeyOptions = {}): Promise<AiKeyMoveResult> {
  if (!host.openWithKeyKind) throw new Error('This host has no AI data key to move the AI store to.');
  const openWithKeyKind = host.openWithKeyKind.bind(host);
  const store = new AiStore(host);
  const exclusive = options.exclusive ?? (<Result>(work: () => Promise<Result>) => work());
  const result: AiKeyMoveResult = {
    complete: true,
    moved: { memories: 0, conversations: 0, turns: 0, letters: 0, userSummary: 0 },
    unreadable: 0,
    problems: [],
  };
  const unreadable = new Set<string>();
  const noteUnreadable = (table: AiTable, id: string) => {
    if (unreadable.has(`${table}:${id}`)) return;
    unreadable.add(`${table}:${id}`);
    result.unreadable++;
  };

  /** Opened, with which key; null when neither key opens it (anything else that fails is passed on). */
  const openKind = async (sealed: Sealed, aad: string): Promise<OpenedWithKey | null> => {
    try {
      return await openWithKeyKind(sealed, aad);
    } catch (error) {
      if (isSealFailure(error)) return null;
      throw error;
    }
  };

  /** A versioned record: sealed again as its next version, unless it is already under the AI data key. */
  const moveVersioned = async (
    table: Exclude<AiTable, 'turns'>, id: string, version: number, sealed: Sealed,
    save: (resealed: Sealed, nextVersion: number) => Promise<unknown>,
  ): Promise<VersionedOutcome> => {
    const opened = await openKind(sealed, store.aad(table, id, version));
    if (!opened) { noteUnreadable(table, id); return 'unreadable'; }
    if (opened.underAiKey) return 'already';
    const resealed = await host.seal(opened.plaintext, store.aad(table, id, version + 1));
    try {
      await save(resealed, version + 1);
    } catch (error) {
      if (error instanceof StoreError && error.code === AI_VERSION_CONFLICT) return 'conflict';
      throw error;
    }
    result.moved[table]++;
    return 'moved';
  };

  // ---- what there is, for the progress ----
  const memoryRows = await store.listAll<AiMemoryRow>(AI_ROUTES.memories);
  const letterRows = await store.listAll<AiLetterRow>(AI_ROUTES.letters);
  const conversationRows = await store.conversationRows();
  const total = memoryRows.length + letterRows.length + conversationRows.length + 1;
  let done = 0;
  const tick = () => { done++; options.onProgress?.({ done: Math.min(done, total), total }); };
  options.onProgress?.({ done: 0, total });

  // ---- memories and letters ----
  const moveListed = async (table: ListedTable, firstRows: (AiMemoryRow | AiLetterRow)[]) => {
    const listPath = table === 'memories' ? AI_ROUTES.memories : AI_ROUTES.letters;
    const recordPath = table === 'memories' ? AI_ROUTES.memory : AI_ROUTES.letter;
    let rows = firstRows;
    for (let round = 0; round < RECORD_ROUNDS; round++) {
      let conflicts = 0;
      for (const row of rows) {
        if (!row.deletedAt && row.ciphertext && row.iv) {
          const outcome = await moveVersioned(table, row.id, row.version, { ciphertext: row.ciphertext, iv: row.iv },
            (resealed, nextVersion) => store.call('PUT', recordPath(row.id), { ...resealed, version: nextVersion }));
          if (outcome === 'conflict') conflicts++;
        }
        if (round === 0) tick();
      }
      if (conflicts === 0) return;
      // Changed meanwhile (an edit, the daily tidying): read again, and moved as it is now
      rows = await store.listAll<AiMemoryRow | AiLetterRow>(listPath);
    }
    result.complete = false;
    result.problems.push(`some ${table} kept changing while they moved; the next run moves them`);
  };
  await moveListed('memories', memoryRows);
  await moveListed('letters', letterRows);

  // ---- the user summary ----
  for (let round = 0; ; round++) {
    const data = await store.call('GET', AI_ROUTES.userSummary);
    const row = isPlainObject(data) && isPlainObject(data.row) ? data.row as unknown as AiUserSummaryRow : null;
    if (!row || !row.ciphertext || !row.iv) break;
    const outcome = await moveVersioned('userSummary', AI_USER_SUMMARY_ID, row.version, { ciphertext: row.ciphertext, iv: row.iv },
      (resealed, nextVersion) => store.call('PUT', AI_ROUTES.userSummary, { ...resealed, version: nextVersion, compiledAt: row.compiledAt }));
    if (outcome !== 'conflict') break;
    if (round + 1 >= RECORD_ROUNDS) {
      result.complete = false;
      result.problems.push('the user summary kept changing while it moved; the next run moves it');
      break;
    }
  }
  tick();

  // ---- conversations and their turns ----
  for (const row of conversationRows) {
    await exclusive(() => moveConversation(row));
    tick();
  }
  return result;

  /** One conversation: its turns in order (and any added meanwhile), then the conversation with its head. */
  async function moveConversation(firstRow: AiConversationRow): Promise<void> {
    const conversationId = firstRow.id;
    const walked = new Map<number, WalkedTurn>();
    let lastSeq = 0;

    const openTurn = async (row: AiTurnRow): Promise<OpenedTurnForMove | null> => {
      const sealed = { ciphertext: row.ciphertext, iv: row.iv };
      const bound = await openKind(sealed, store.turnAad(conversationId, row.seq, row.id));
      if (bound) return { ...bound, boundToPlace: true };
      const unbound = await openKind(sealed, store.aad('turns', row.id, TURN_VERSION));
      return unbound ? { ...unbound, boundToPlace: false } : null;
    };

    /** One turn, after the one before it: sealed again with its link worked out afresh, unless it is already right. */
    const moveTurn = async (row: AiTurnRow): Promise<void> => {
      const readHash = await host.sha256(row.ciphertext);
      const keep = (readUnderAiKey: boolean) => walked.set(row.seq, { readHash, ciphertext: row.ciphertext, readUnderAiKey });
      const opened = await openTurn(row);
      let turn: Record<string, unknown> | null = null;
      if (opened) {
        try {
          const parsed: unknown = JSON.parse(opened.plaintext);
          turn = isPlainObject(parsed) ? parsed : null;
        } catch { turn = null; }
      }
      if (!opened || !turn) {
        // Unreadable before the move too: left as it is (the turn after it still chains to it as stored)
        noteUnreadable('turns', row.id);
        keep(false);
        return;
      }
      const claimed = typeof turn.previousTurnHash === 'string' ? turn.previousTurnHash : '';
      const previous = walked.get(row.seq - 1);
      let expected: string;
      let linkHolds: boolean;
      if (row.seq === 1) {
        expected = '';
        linkHolds = claimed === '';
      } else if (!previous) {
        // The turn before is missing: there is nothing to chain to, and the break stays as it is
        expected = claimed;
        linkHolds = false;
      } else {
        expected = await host.sha256(previous.ciphertext);
        linkHolds = claimed === previous.readHash || claimed === expected
          // A move cut short between the two: the turn before was sealed again by that run, and this one, bound to
          // its place, still names the ciphertext it replaced
          || (previous.readUnderAiKey && !opened.underAiKey && opened.boundToPlace);
      }
      // A link that held is moved to the turn before as now sealed; a broken one is kept broken
      const target = linkHolds ? expected : claimed;
      if (!linkHolds && row.seq > 1) {
        result.problems.push(`a conversation's turn ${row.seq} didn't follow the turn before it; it was moved as it was, so it is still reported`);
      }
      if (opened.underAiKey && claimed === target) {
        keep(true);
        return;
      }
      const resealed = await host.seal(JSON.stringify({ ...turn, previousTurnHash: target }), store.turnAad(conversationId, row.seq, row.id));
      await store.resealTurn(conversationId, row.id, row.seq, resealed);
      result.moved.turns++;
      walked.set(row.seq, { readHash, ciphertext: resealed.ciphertext, readUnderAiKey: opened.underAiKey });
    };

    /** Every turn not walked yet, in order, then any added meanwhile. False when they kept coming. */
    const walkTurns = async (): Promise<boolean> => {
      for (let pass = 0; pass < TURN_PASSES; pass++) {
        const rows = await store.turnRows(conversationId, lastSeq);
        if (!rows.length) return true;
        for (const row of rows) {
          await moveTurn(row);
          lastSeq = row.seq;
        }
      }
      return false;
    };

    /** The head to seal now, or undefined to keep the one sealed. */
    const movedHead = async (head: ConversationHead | undefined, conversationUnderAiKey: boolean): Promise<ConversationHead | undefined> => {
      if (!head || head.seq <= 0) return undefined;
      const headTurn = walked.get(head.seq);
      // Turns cut off its end: kept as sealed, still reported
      if (!headTurn) return undefined;
      const nowHash = await host.sha256(headTurn.ciphertext);
      if (head.turnHash === nowHash) return undefined;
      // It named that turn as it was read, or (a move cut short after the turns) as it was before an earlier run sealed it again
      if (head.turnHash === headTurn.readHash || (headTurn.readUnderAiKey && !conversationUnderAiKey)) return { seq: head.seq, turnHash: nowHash };
      // It never matched: kept, still reported
      return undefined;
    };

    /** Gone (deleted meanwhile, here or elsewhere): nothing left to move. */
    const isGone = async (): Promise<boolean> => !(await store.conversationRows()).some(candidate => candidate.id === conversationId);

    let row = firstRow;
    try {
      for (let attempt = 0; attempt < RECORD_ROUNDS; attempt++) {
        const opened = row.ciphertext && row.iv
          ? await openKind({ ciphertext: row.ciphertext, iv: row.iv }, store.aad('conversations', row.id, row.version)) : null;
        let plain: Record<string, unknown> | null = null;
        if (opened) {
          try {
            const parsed: unknown = JSON.parse(opened.plaintext);
            plain = isPlainObject(parsed) ? parsed : null;
          } catch { plain = null; }
        }
        if (!opened || !plain) {
          // Unreadable before the move too (its turns are left with it: the conversation can't be opened to show them)
          noteUnreadable('conversations', row.id);
          return;
        }
        if (!(await walkTurns())) {
          result.complete = false;
          result.problems.push('a conversation kept getting new turns while it moved; the next run finishes it');
          return;
        }
        const integrity = isPlainObject(plain.integrity) ? plain.integrity : null;
        const sealedHead = integrity && isPlainObject(integrity.head) && typeof integrity.head.seq === 'number' && typeof integrity.head.turnHash === 'string'
          ? { seq: integrity.head.seq, turnHash: integrity.head.turnHash } : undefined;
        const head = await movedHead(sealedHead, opened.underAiKey);
        if (opened.underAiKey && !head) return;
        const value = head && integrity ? { ...plain, integrity: { ...integrity, head } } : plain;
        const resealed = await host.seal(JSON.stringify(value), store.aad('conversations', row.id, row.version + 1));
        try {
          await store.call('PUT', AI_ROUTES.conversation(row.id), {
            ...resealed, version: row.version + 1,
            startedAt: row.startedAt, endedAt: row.endedAt, summarizedThroughSeq: row.summarizedThroughSeq, summaryUpdatedAt: row.summaryUpdatedAt,
          });
          result.moved.conversations++;
          return;
        } catch (error) {
          if (!(error instanceof StoreError && error.code === AI_VERSION_CONFLICT)) throw error;
          // Saved meanwhile (a recap, a title, a new head): read again, and its turns again from where the walk got to
          const fresh = (await store.conversationRows()).find(candidate => candidate.id === conversationId);
          if (!fresh) return;
          row = fresh;
        }
      }
      result.complete = false;
      result.problems.push('a conversation kept changing while it moved; the next run moves it');
    } catch (error) {
      // Deleted part way (its turns answer 404): nothing left to move. Anything else stops the move
      if (error instanceof StoreError && error.status === 404 && await isGone()) return;
      throw error;
    }
  }
}
