/**
 * Deleting or editing the last exchange in a stored (Extended) conversation. Turns are never
 * rewritten, so a marker turn (withdrawsLast) is appended: the exchange stays stored, chained as
 * every turn is, but standingTurns leaves it out of the assistant's context, the conversation view
 * and the recap. The memories its reply made are undone, and a recap that already covered it is
 * written again from the turns that stand (unless the person wrote the recap themselves).
 */
import type { SamHost } from '../contract.js';
import { revertMemoryChanges } from '../memory/applyMemory.js';
import { AiStore, type OpenedTurn } from '../store/aiStore.js';
import { newId } from '../util/ids.js';

export interface WithdrawResult {
  withdrawn: boolean;
  /** Memory changes undone. */
  undone: number;
}

export async function withdrawLastExchange(host: SamHost, conversationId: string, store = new AiStore(host)): Promise<WithdrawResult> {
  const row = (await store.conversationRows()).find(candidate => candidate.id === conversationId);
  if (!row) throw new Error('That conversation is no longer there.');
  const rows = await store.turnRows(conversationId, 0);
  const opened: OpenedTurn[] = [];
  for (const turnRow of rows) opened.push(await store.openTurn(turnRow));

  // What stands now, with each turn's position, so the exchange to take out is the one the person sees last
  const kept: OpenedTurn[] = [];
  for (const entry of opened) {
    if (entry.turn.withdrawsLast) {
      const lastPerson = kept.map(item => item.turn.role).lastIndexOf('person');
      if (lastPerson >= 0) kept.splice(lastPerson);
      continue;
    }
    kept.push(entry);
  }
  const lastPerson = kept.map(item => item.turn.role).lastIndexOf('person');
  if (lastPerson < 0) return { withdrawn: false, undone: 0 };
  const exchange = kept.slice(lastPerson);

  // The reply that stands is the last assistant turn of the exchange: its memory changes go back
  const reply = [...exchange].reverse().find(item => item.turn.role === 'assistant');
  const undone = reply?.turn.memoryChanges.length ? await revertMemoryChanges(store, reply.turn.memoryChanges) : 0;

  const last = opened[opened.length - 1];
  await store.appendTurn(conversationId, newId(), last.row.seq + 1, { role: 'person', content: '', withdrawsLast: true, memoryChanges: [] }, last.row.ciphertext);

  // A recap that already took in the exchange is written again from what stands
  const personSeq = exchange[0].row.seq;
  if (row.summarizedThroughSeq >= personSeq) {
    const conversation = await store.openConversation(row);
    if (!conversation.value.editedByPerson) {
      await store.updateConversation(conversation, { ...conversation.value, summary: '' }, { summarizedThroughSeq: 0, summaryUpdatedAt: null });
    }
  }
  return { withdrawn: true, undone };
}
