import type { DecryptedPost } from '@shared/crypto/types';
import { trySave } from '../services/trySave.js';
import { useTimeStore } from '../stores/timeStore.js';
import { fieldsOf } from '../utils/entryFields.js';
import { runningSession, stopTimer } from '../utils/timeTracking.js';
import { useSaveFields } from './useSaveFields.js';

/** Marks a task done, or not done after all. A timer still running on a task just finished stops with it */
export function useTickTask() {
  const save = useSaveFields();
  const apply = useTimeStore(s => s.apply);
  return async (task: DecryptedPost, done: boolean): Promise<void> => {
    const saved = await trySave(
      save(task, { ...fieldsOf(task), isCompleted: done, isInProgress: false, isInReview: false }),
      'Couldn’t save that task. Try again.',
    );
    if (saved && done && runningSession(useTimeStore.getState().sessions)?.entryId === task.id) apply(list => stopTimer(list, new Date()));
  };
}
