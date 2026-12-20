/**
 * Deleting or editing the last exchange in a stored (Extended) conversation. Turns are never
 * rewritten, so a marker turn (withdrawsLast) is appended: the exchange stays stored, chained as
 * every turn is, but standingTurns leaves it out of the assistant's context, the conversation view
 * and the recap. Once the marker is saved (not before: until then the exchange stands, with its
 * memories), the conversation's head is sealed, a recap that already covered the exchange is
 * cleared to be written again from the turns that stand (unless the person wrote the recap
 * themselves), and the memories its reply made are undone.
 */
import type { SamHost } from '../contract.js';
import { revertMemoryChanges } from '../memory/applyMemory.js';
import { AiStore, type OpenedTurn } from '../store/aiStore.js';
import { newId } from '../util/ids.js';
import { errorMessage } from '../util/text.js';
import { standingOpened } from './standing.js';

export interface WithdrawResult {
  withdrawn: boolean;
  /** Memory changes undone. */
  undone: number;
}

/** The exchange was withdrawn (its marker is saved), but not all that follows it was done: what wasn't is the message. */
export class WithdrawIncompleteError extends Error {
  constructor(problems: string[], readonly result: WithdrawResult) {
    super(`The exchange was withdrawn, but ${problems.join('; ')}`);
    this.name = 'WithdrawIncompleteError';
  }
}

export async function withdrawLastExchange(host: SamHost, conversationId: string, store = new AiStore(host)): Promise<WithdrawResult> {
  const row = (await store.conversationRows()).find(candidate => candidate.id === conversationId);
  if (!row) throw new Error('That conversation is no longer there.');
  const conversation = await store.openConversation(row);
  const rows = await store.turnRows(conversationId, 0);
  const opened: OpenedTurn[] = [];
  for (const turnRow of rows) opened.push(await store.openTurn(turnRow));

  // What stands now, so the exchange taken out is the one the person sees last
  const standing = standingOpened(opened);
  const lastPerson = standing.map(entry => entry.turn.role).lastIndexOf('person');
  if (lastPerson < 0) return { withdrawn: false, undone: 0 };
  const exchange = standing.slice(lastPerson);
  // The reply that stands: its memory changes go back once the marker is saved
  const reply = [...exchange].reverse().find(entry => entry.turn.role === 'assistant');

  const last = opened[opened.length - 1];
  const markerSeq = last.row.seq + 1;
  const markerCiphertext = await store.appendTurn(conversationId, newId(), markerSeq, { role: 'person', content: '', withdrawsLast: true, memoryChanges: [] }, last.row.ciphertext);

  const problems: string[] = [];
  // The head sealed; a recap that already took in the exchange is cleared, to be written again from what stands
  const resetRecap = row.summarizedThroughSeq >= exchange[0].row.seq && !conversation.value.editedByPerson;
  try {
    const head = await store.headOf(markerSeq, markerCiphertext);
    if (resetRecap) await store.updateConversation(conversation, { ...conversation.value, summary: '' }, { summarizedThroughSeq: 0, summaryUpdatedAt: null }, head);
    else await store.updateConversation(conversation, conversation.value, {}, head);
  } catch (error) {
    problems.push(`the conversation couldn't be updated${resetRecap ? ' (its recap still holds the exchange until it is written again)' : ''}: ${errorMessage(error)}`);
  }
  let undone = 0;
  if (reply?.turn.memoryChanges.length) {
    try {
      undone = await revertMemoryChanges(store, reply.turn.memoryChanges);
    } catch (error) {
      problems.push(`its memory changes couldn't be undone: ${errorMessage(error)}`);
    }
  }
  const result = { withdrawn: true, undone };
  if (problems.length) throw new WithdrawIncompleteError(problems, result);
  return result;
}
