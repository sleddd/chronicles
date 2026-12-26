/**
 * Sam, the assistant: stateless turn-in/turn-out. `createSam(host)` returns the assistant for one
 * app; every call reads what it needs through the host (the mode included, on every call: nothing
 * is cached between calls). Plan: docs/SAM_HARNESS_PLAN.md.
 * What an instance holds: the daily summary run in progress — calls made while one runs
 * (the automatic run, "Update now") share it instead of running it twice at once (another tab or
 * window is another instance: the app keeps those to one run with a Web Lock, and the summary's
 * version check keeps a second save from losing the person's edits) — and which of turns and the
 * move to the AI data key is writing turns (`storeGate`), so a turn never chains to a turn the move
 * is sealing again.
 */
import type { ConversationDetail, ConversationListItem, DailySummaryResult, Sam, SamHost, TurnEvent, TurnInput } from './contract.js';
import { writeLetter } from './letters.js';
import { namesFor } from './prompts/systemPrompt.js';
import { AiStore } from './store/aiStore.js';
import { moveToAiKey } from './store/moveToAiKey.js';
import { createStoreApi } from './store/storeApi.js';
import { recapConversation, standingTurns } from './summary/recap.js';
import { withdrawLastExchange } from './turn/withdraw.js';
import { forgetChroniclesInSummary, runDailySummary } from './summary/daily.js';
import { runTurn } from './turn/turn.js';
import { systemPromptReadout } from './turn/promptReadout.js';

const isExtended = async (host: SamHost): Promise<boolean> => (await host.assistant()).mode === 'extended';

/**
 * Turns (and withdrawals) and the move to the AI data key take turns writing turns in one instance: a turn waits
 * while a conversation is being moved, and the move waits for the turns under way to end (a turn that reads a
 * conversation, then a model's reply later appends to it, must not chain to a turn the move sealed again in
 * between). Another tab is another instance: the move reads each conversation's turns again until none are new,
 * and moves those too. (Sam has no timers: a turn always ends, with its reply, an error or its AbortSignal.)
 */
export function createStoreGate() {
  let turnsUnderWay = 0;
  let idleListeners: (() => void)[] = [];
  let moveStep: Promise<void> | null = null;
  const settledStep = async () => { while (moveStep) await moveStep; };
  return {
    /** A turn or withdrawal starts (after any conversation being moved); call what it answers when it ends. */
    async enter(): Promise<() => void> {
      await settledStep();
      turnsUnderWay++;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        turnsUnderWay--;
        if (turnsUnderWay > 0) return;
        const listeners = idleListeners;
        idleListeners = [];
        for (const listener of listeners) listener();
      };
    },
    /** One step of the move, once no turn is under way. */
    async exclusive<Result>(work: () => Promise<Result>): Promise<Result> {
      await settledStep();
      while (turnsUnderWay > 0) {
        await new Promise<void>(resolve => { idleListeners.push(resolve); });
        await settledStep();
      }
      // (Set before anything awaits, so a turn starting now waits for this step)
      const step = work();
      const settled = step.then(() => undefined, () => undefined);
      moveStep = settled;
      try {
        return await step;
      } finally {
        if (moveStep === settled) moveStep = null;
      }
    },
  };
}

export function createSam(host: SamHost): Sam {
  const store = new AiStore(host);
  const storeGate = createStoreGate();

  /** A turn, once no conversation is being moved; the move waits for it in turn. */
  async function* gatedTurn(input: TurnInput): AsyncGenerator<TurnEvent> {
    const leave = await storeGate.enter();
    try {
      yield* runTurn(host, input);
    } finally {
      leave();
    }
  }

  // The daily summary run in progress, and whether it was forced
  let summaryRun: { promise: Promise<DailySummaryResult>; force: boolean } | null = null;
  let forgetting: Promise<boolean> | null = null;
  const settled = (promise: Promise<unknown> | null | undefined) => (promise ?? Promise.resolve()).then(() => undefined, () => undefined);

  /** One run at a time: a call while one runs shares it, except a forced call while an unforced one runs, which runs after it. */
  function dailySummary(options: { force?: boolean } = {}): Promise<DailySummaryResult> {
    const force = options.force === true;
    if (summaryRun && (summaryRun.force || !force)) return summaryRun.promise;
    // What was asked for before this call goes first (each waits only for what came before it, so none waits on the other)
    const runBefore = summaryRun?.promise;
    const forgetBefore = forgetting;
    const promise = (async () => {
      await settled(runBefore);
      await settled(forgetBefore);
      return runDailySummary(host, { force });
    })();
    const run = { promise, force };
    summaryRun = run;
    const clear = () => { if (summaryRun === run) summaryRun = null; };
    promise.then(clear, clear);
    return promise;
  }

  /** After the run in progress, if any, so its save can't put back what is dropped; a run asked for meanwhile waits for it. */
  function forgetChronicles(): Promise<boolean> {
    const earlierForget = forgetting;
    const runInProgress = summaryRun?.promise;
    const promise = (async () => {
      await settled(earlierForget);
      await settled(runInProgress);
      return forgetChroniclesInSummary(host);
    })();
    forgetting = promise;
    const clear = () => { if (forgetting === promise) forgetting = null; };
    promise.then(clear, clear);
    return promise;
  }

  async function conversations(): Promise<ConversationListItem[]> {
    if (!(await isExtended(host))) return [];
    const rows = await store.conversationRows();
    const items: ConversationListItem[] = [];
    for (const row of rows) {
      try {
        const { value } = await store.openConversation(row);
        // One moved in from a saved chat: its turns were stored when it moved, so it is dated by when it was had
        const lastTurnAt = value.movedFrom ? row.endedAt ?? row.startedAt : row.lastTurnAt;
        items.push({ id: row.id, title: value.title, recap: value.summary, app: value.app, startedAt: row.startedAt, lastTurnAt });
      } catch { /* a conversation that doesn't open isn't listed */ }
    }
    return items.sort((first, second) => (second.lastTurnAt ?? second.startedAt).localeCompare(first.lastTurnAt ?? first.startedAt));
  }

  async function conversation(id: string): Promise<ConversationDetail | null> {
    if (!(await isExtended(host))) return null;
    const row = (await store.conversationRows()).find(candidate => candidate.id === id);
    if (!row) return null;
    const { value } = await store.openConversation(row);
    const all: (ConversationDetail['turns'][number] & { withdrawsLast?: boolean })[] = [];
    for (const turnRow of await store.turnRows(id, 0)) {
      const { turn } = await store.openTurn(turnRow);
      all.push({ id: turnRow.id, seq: turnRow.seq, role: turn.role, content: turn.content, createdAt: turnRow.createdAt, withdrawsLast: turn.withdrawsLast });
    }
    // What stands: a regenerated reply's last version, and no deleted or edited exchange
    const turns: ConversationDetail['turns'] = standingTurns(all).map(({ withdrawsLast: _marker, ...turn }) => turn);
    const lastTurnAt = value.movedFrom ? row.endedAt ?? row.startedAt : row.lastTurnAt;
    return { id: row.id, title: value.title, recap: value.summary, app: value.app, startedAt: row.startedAt, lastTurnAt, memoryOff: value.memoryOff === true, turns };
  }

  async function endConversation(conversationId: string): Promise<void> {
    if (!(await isExtended(host))) return;
    const row = (await store.conversationRows()).find(candidate => candidate.id === conversationId);
    if (!row || row.endedAt) return;
    const opened = await store.openConversation(row);
    const settings = await host.assistant();
    const endedAt = host.now().toISOString();
    try {
      await recapConversation({ host, info: await host.provider(), store, names: namesFor(settings.name, (await host.personName()) ?? undefined), conversation: opened, endedAt });
    } catch (error) {
      // The recap failed (retried once): the conversation still ends, and the failure is reported
      await store.updateConversation(opened, opened.value, { endedAt });
      throw error;
    }
  }

  return {
    store: createStoreApi(host),
    writeLetter: request => writeLetter(host, request),
    turn: input => gatedTurn(input),
    conversations,
    conversation,
    dailySummary,
    forgetChroniclesInSummary: forgetChronicles,
    endConversation,
    systemPrompt: options => systemPromptReadout(host, options),
    deleteLastExchange: async conversationId => {
      if (!(await isExtended(host))) return;
      const leave = await storeGate.enter();
      try {
        await withdrawLastExchange(host, conversationId, store);
      } finally {
        leave();
      }
    },
    moveToAiKey: options => moveToAiKey(host, { ...options, exclusive: work => storeGate.exclusive(work) }),
  };
}
