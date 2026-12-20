/**
 * Which stored turns stand (summary/recap.ts standingTurns: a regenerated reply's last version, and
 * no exchange the person deleted or edited), for turns as they are opened, and for the last turns
 * of a conversation read on their own.
 */
import type { OpenedTurn } from '../store/aiStore.js';
import { standingTurns } from '../summary/recap.js';

/** The opened turns that stand, in order. */
export function standingOpened(opened: OpenedTurn[]): OpenedTurn[] {
  return standingTurns(opened.map(entry => ({ role: entry.turn.role, withdrawsLast: entry.turn.withdrawsLast, entry }))).map(item => item.entry);
}

type StandingTurn = { role: 'person' | 'assistant'; withdrawsLast?: boolean };

/**
 * standingTurns over the last turns of a conversation, read without the ones before them.
 * `fromFirst`: the turns start at the conversation's first. When they don't, a withdraw marker that
 * finds no message of the person's among them takes out everything kept before it: those are the
 * replies of an exchange that began earlier, which the marker withdraws.
 */
export function standingOfLast<Turn extends StandingTurn>(turns: Turn[], fromFirst: boolean): Turn[] {
  const kept: Turn[] = [];
  for (const turn of turns) {
    if (turn.withdrawsLast) {
      const lastPerson = kept.map(entry => entry.role).lastIndexOf('person');
      if (lastPerson >= 0) kept.splice(lastPerson);
      else if (!fromFirst) kept.length = 0;
      continue;
    }
    kept.push(turn);
  }
  return kept.filter((turn, index) => !(turn.role === 'assistant' && kept[index + 1]?.role === 'assistant'));
}
