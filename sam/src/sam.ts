/**
 * Sam, the assistant: stateless turn-in/turn-out. `createSam(host)` returns the assistant for one
 * app; every call reads what it needs through the host (the mode included, on every call: nothing
 * is cached between calls). Plan: docs/SAM_HARNESS_PLAN.md.
 * The one thing an instance holds is the daily summary run in progress: calls made while one runs
 * (the automatic run, "Update now") share it instead of running it twice at once. Another tab or
 * window is another instance: the app keeps those to one run (a Web Lock), and the summary's
 * version check keeps a second save from losing the person's edits.
 */
import type { ConversationDetail, ConversationListItem, DailySummaryResult, Sam, SamHost } from './contract.js';
import { writeLetter } from './letters.js';
import { namesFor } from './prompts/systemPrompt.js';
import { AiStore } from './store/aiStore.js';
import { createStoreApi } from './store/storeApi.js';
import { recapConversation, standingTurns } from './summary/recap.js';
import { withdrawLastExchange } from './turn/withdraw.js';
import { forgetChroniclesInSummary, runDailySummary } from './summary/daily.js';
import { runTurn } from './turn/turn.js';
import { systemPromptReadout } from './turn/promptReadout.js';

const isExtended = async (host: SamHost): Promise<boolean> => (await host.assistant()).mode === 'extended';

export function createSam(host: SamHost): Sam {
  const store = new AiStore(host);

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
    return { id: row.id, title: value.title, recap: value.summary, app: value.app, startedAt: row.startedAt, lastTurnAt, turns };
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
    turn: input => runTurn(host, input),
    conversations,
    conversation,
    dailySummary,
    forgetChroniclesInSummary: forgetChronicles,
    endConversation,
    systemPrompt: options => systemPromptReadout(host, options),
    deleteLastExchange: async conversationId => {
      if (!(await isExtended(host))) return;
      await withdrawLastExchange(host, conversationId, store);
    },
  };
}
