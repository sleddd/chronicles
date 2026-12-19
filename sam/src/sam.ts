/**
 * Sam, the assistant: stateless turn-in/turn-out. `createSam(host)` returns the assistant for one
 * app; every call reads what it needs through the host (the mode included, on every call: nothing
 * is cached between calls). Plan: docs/SAM_HARNESS_PLAN.md.
 */
import type { ConversationDetail, ConversationListItem, Sam, SamHost } from './contract.js';
import { writeLetter } from './letters.js';
import { namesFor } from './prompts/systemPrompt.js';
import { AiStore } from './store/aiStore.js';
import { createStoreApi } from './store/storeApi.js';
import { recapConversation, standingTurns } from './summary/recap.js';
import { withdrawLastExchange } from './turn/withdraw.js';
import { runDailySummary } from './summary/daily.js';
import { runTurn } from './turn/turn.js';
import { systemPromptReadout } from './turn/promptReadout.js';

const isExtended = async (host: SamHost): Promise<boolean> => (await host.assistant()).mode === 'extended';

export function createSam(host: SamHost): Sam {
  const store = new AiStore(host);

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
    dailySummary: options => runDailySummary(host, options),
    endConversation,
    systemPrompt: options => systemPromptReadout(host, options),
    deleteLastExchange: async conversationId => {
      if (!(await isExtended(host))) return;
      await withdrawLastExchange(host, conversationId, store);
    },
  };
}
