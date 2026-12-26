import { useMemo } from 'react';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useHabitStore } from '../stores/habitStore.js';
import { isShoppingTopic } from './useShoppingListWriter.js';
import { topicEntries } from '../utils/topicIndex.js';
import { normalizeRoadmapStatus } from '../types/goals.js';
import { toDateStr } from '../utils/dateUtils.js';
import { fieldsOf } from '../utils/entryFields.js';
import { countFrom, dayTarget, habitFrom, isDueOn, isHabitTopic } from '../utils/habits.js';
import type { DecryptedPost } from '@shared/crypto/types';

const NONE: readonly DecryptedPost[] = [];

/**
 * The small counts beside the rail's Plan items: goals not yet achieved, today's habits done
 * of those due ("1/3"), and shopping lists with something left to get. Each reads only its own
 * topic's list (utils/topicIndex), so a save elsewhere in the journal redoes nothing here.
 */
export function useRailCounts(): { goals?: string; habits?: string; lists?: string } {
  const allTopics = useEntriesStore(s => s.allTopics) ?? [];
  const ids = useMemo(() => {
    const id = (test: (name: string) => boolean) => allTopics.find(t => test((t.name ?? '').trim().toLowerCase()))?.id;
    return { goal: id(n => n === 'goal'), habit: id(n => isHabitTopic(n)), list: id(isShoppingTopic) };
  }, [allTopics]);
  const goalRows = useEntriesStore(s => (s.decryptedEntries ? topicEntries(s.decryptedEntries, ids.goal) : NONE));
  const habitRows = useEntriesStore(s => (s.decryptedEntries ? topicEntries(s.decryptedEntries, ids.habit) : NONE));
  const listRows = useEntriesStore(s => (s.decryptedEntries ? topicEntries(s.decryptedEntries, ids.list) : NONE));
  const log = useHabitStore(s => s.log);
  const habitsLoaded = useHabitStore(s => s.loaded);

  return useMemo(() => {
    const goals = goalRows.filter(e => normalizeRoadmapStatus(fieldsOf(e).goalStatus) !== 'completed').length;
    const lists = listRows.filter(e => {
      const items = fieldsOf(e).items;
      return Array.isArray(items) && items.some(i => !(i as { checked?: boolean } | null)?.checked);
    }).length;
    const today = toDateStr(new Date());
    const count = countFrom(log);
    const due = habitRows.map(e => habitFrom(e.id, fieldsOf(e), '')).filter(h => h.active && isDueOn(h, today));
    const done = due.filter(h => count(h, today) >= dayTarget(h)).length;
    return {
      goals: goals > 0 ? String(goals) : undefined,
      habits: habitsLoaded && due.length > 0 ? `${done}/${due.length}` : undefined,
      lists: lists > 0 ? String(lists) : undefined,
    };
  }, [goalRows, habitRows, listRows, log, habitsLoaded]);
}
