import { createGate } from '../utils/createGate.js';
import { fieldsOf } from '../utils/entryFields.js';
import { winsContent, winsOf, winsTitle, type WinItem } from '../utils/wins.js';
import { useCreateEntry } from './useCreateEntry.js';
import { newestEntryNow, useNewestEntry } from './useNewestEntry.js';
import { useSaveFields } from './useSaveFields.js';

const TOPIC = { name: 'Wins', icon: 'trophy' };
// One for the whole app: the tab view and the dashboard's card add to the same list
const gate = createGate();

/** The Wins list (the newest Wins entry) and changing it. Each change answers whether it saved */
export function useWinsList() {
  const save = useSaveFields();
  const createEntry = useCreateEntry();
  const { entry, topicId } = useNewestEntry('wins');

  const make = async (wins: WinItem[]) =>
    (await createEntry(TOPIC, winsTitle(), { wins }, winsContent(winsTitle(), wins))) !== null;
  const change = (edit: (items: WinItem[]) => WinItem[]): Promise<boolean> => gate.change(
    () => newestEntryNow('wins'),
    current => {
      const wins = edit(winsOf(fieldsOf(current)));
      return save(current, { ...fieldsOf(current), wins }, winsContent(winsTitle(new Date(current.createdAt)), wins));
    },
    () => make(edit([])),
  );

  return {
    items: entry ? winsOf(fieldsOf(entry)) : [],
    topicId,
    write: (next: WinItem[]) => change(() => next),
    add: (text: string) => change(items => [...items, { id: crypto.randomUUID(), text }]),
    /** An empty list, the newest from now on; the old one stays in the journal. A second press while it is made does nothing */
    startNew: async (): Promise<boolean> => (gate.isBusy() ? true : gate.create(() => make([]))),
  };
}
