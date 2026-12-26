import { useEntriesStore } from '../stores/entriesStore.js';
import { useTimeStore } from '../stores/timeStore.js';
import { createGate } from '../utils/createGate.js';
import { fieldsOf } from '../utils/entryFields.js';
import { entryTitleText } from '../utils/entryTitle.js';
import { builtinEntryName } from '../utils/stripHtml.js';
import { TIME_TRACKING_TOPIC, isTimeTrackingTopic, runningSession, startTimer } from '../utils/timeTracking.js';
import { useCreateEntry } from './useCreateEntry.js';

const gate = createGate();

/** The account's time-tracking topic, under whichever of its usual names, and its activity of this name */
function findActivity(name: string) {
  const { decryptedEntries, allTopics } = useEntriesStore.getState();
  const topics = allTopics.filter(topic => isTimeTrackingTopic(topic.name));
  const ids = new Set(topics.map(topic => topic.id));
  const wanted = name.toLowerCase();
  const activity = decryptedEntries.find(entry => ids.has((entry.metadata as Record<string, unknown> | undefined)?._taxonomyId as number)
    && (entryTitleText(entry.content) || builtinEntryName(fieldsOf(entry)) || '').toLowerCase() === wanted);
  return { activity, topicName: topics[0]?.name ?? TIME_TRACKING_TOPIC };
}

/** Starts a timer for an activity by name: an existing Time Tracking entry of that name, else a new
 *  one. Rejects when it couldn't start */
export function useStartTimerFor() {
  const createEntry = useCreateEntry();
  const loaded = useTimeStore(s => s.loaded);
  const apply = useTimeStore(s => s.apply);
  return async (name: string): Promise<void> => {
    if (!loaded) throw new Error('The time log isn’t loaded yet');
    // Pressed twice while the activity is being made: the second press finds it
    const id = await gate.change<number, number | null>(
      () => findActivity(name).activity?.id,
      async found => found,
      () => createEntry({ name: findActivity(name).topicName, icon: 'stopwatch' }, name, { activityName: name, notes: '' }),
    );
    if (id === null) throw new Error('The activity didn’t save');
    apply(list => (runningSession(list)?.entryId === id ? list : startTimer(list, id, new Date(), crypto.randomUUID())));
  };
}
