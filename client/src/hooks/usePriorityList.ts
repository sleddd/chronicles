import type { DecryptedPost } from '@shared/crypto/types';
import type { PriorityItem } from '../components/molecules/fields/PrioritiesFields.js';
import { createGate } from '../utils/createGate.js';
import { fieldsOf } from '../utils/entryFields.js';
import { prioritiesTitle } from '../utils/entrySave.js';
import { useCreateEntry } from './useCreateEntry.js';
import { newestEntryNow, useNewestEntry } from './useNewestEntry.js';
import { useSaveFields } from './useSaveFields.js';

const TOPIC = { name: 'Priorities', icon: 'flag' };
// One for the whole app: the tab view and the dashboard's card add to the same list
const gate = createGate();

const itemsOf = (entry: DecryptedPost | undefined): PriorityItem[] => {
  const items = entry && fieldsOf(entry).priorities;
  return Array.isArray(items) ? (items as PriorityItem[]) : [];
};

/** The Priorities list (the newest Priorities entry) and changing it. Each change answers whether it saved */
export function usePriorityList() {
  const save = useSaveFields();
  const createEntry = useCreateEntry();
  const { entry } = useNewestEntry('priorities');

  const change = (edit: (items: PriorityItem[]) => PriorityItem[]): Promise<boolean> => gate.change(
    () => newestEntryNow('priorities'),
    // The entry's title is the list's own date: "Priorities: 10/18/2026"
    current => save(current, { ...fieldsOf(current), priorities: edit(itemsOf(current)) }, `<p>${prioritiesTitle(new Date(current.createdAt))}</p>`),
    async () => (await createEntry(TOPIC, prioritiesTitle(), { priorities: edit([]) })) !== null,
  );

  return {
    items: itemsOf(entry),
    write: (next: PriorityItem[]) => change(() => next),
    add: (text: string) => change(items => [...items, { id: crypto.randomUUID(), text, done: false }]),
  };
}
