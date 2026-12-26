import { useMemo } from 'react';
import type { DecryptedPost } from '@shared/crypto/types';
import { useEntriesStore } from '../stores/entriesStore.js';
import { topicEntries } from '../utils/topicIndex.js';

type Topics = readonly { id: number; name: string }[];

const topicIdOf = (topics: Topics, name: string) => topics.find(topic => topic.name.toLowerCase() === name)?.id;

function newestOf(entries: DecryptedPost[], topicId: number | undefined): DecryptedPost | undefined {
  if (topicId === undefined) return undefined;
  const time = (entry: DecryptedPost) => new Date(entry.createdAt).getTime();
  return topicEntries(entries, topicId)
    .reduce<DecryptedPost | undefined>((best, entry) => (!best || time(entry) > time(best) ? entry : best), undefined);
}

/** The newest entry of a topic (named in lower case), as the store has it now: for a save, never for drawing */
export function newestEntryNow(topicName: string): DecryptedPost | undefined {
  const { decryptedEntries, allTopics } = useEntriesStore.getState();
  return newestOf(decryptedEntries, topicIdOf(allTopics, topicName));
}

/** The newest entry of a topic: the list that shows for Priorities and Wins. Not tied to today — it
 *  carries over midnight until another is started */
export function useNewestEntry(topicName: string): { entry: DecryptedPost | undefined; topicId: number | undefined } {
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const topicId = topicIdOf(allTopics, topicName);
  const entry = useMemo(() => newestOf(entries, topicId), [entries, topicId]);
  return { entry, topicId };
}
