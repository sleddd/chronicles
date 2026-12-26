import { useEntriesStore } from '../stores/entriesStore.js';
import type { ShoppingItem } from '../types/fields.js';
import { createGate } from '../utils/createGate.js';
import { fieldsOf } from '../utils/entryFields.js';
import { defaultShoppingListTitle } from '../utils/kitchen.js';
import { useCreateEntry } from './useCreateEntry.js';
import { useSaveFields } from './useSaveFields.js';

/** The shopping list topic, by either of its usual names */
export const isShoppingTopic = (name: string) => ['shopping list', 'shopping lists'].includes(name.toLowerCase());

const gate = createGate();
// The list started last: an item typed while it was being made joins it
let startedId: number | null = null;

/** Starting a shopping list and adding to one (Planning → Lists, the dashboard's Shop tab and card). */
export function useShoppingListWriter() {
  const save = useSaveFields();
  const createEntry = useCreateEntry();

  const make = async (title: string, items: ShoppingItem[]): Promise<number | null> => {
    const topic = useEntriesStore.getState().allTopics.find(each => isShoppingTopic(each.name))?.name ?? 'Shopping List';
    startedId = await createEntry({ name: topic, icon: 'cart-shopping' }, title || defaultShoppingListTitle(), { items, notes: '', linkedRecipeIds: [] });
    return startedId;
  };

  return {
    /** A new list, titled with today's date when no name is given. Its id, or null when it didn't save */
    create: (title: string): Promise<number | null> => gate.create(() => make(title, [])),
    /** Adds to the list, or starts one when there is none. The id of the list it went into, or null when it didn't save */
    add: (listId: number | undefined, item: ShoppingItem): Promise<number | null> => {
      const joining = listId === undefined && gate.isBusy();
      return gate.change(
        () => {
          const id = joining ? startedId : listId;
          return useEntriesStore.getState().decryptedEntries.find(entry => entry.id === id);
        },
        async list => {
          const items = fieldsOf(list).items;
          const ok = await save(list, { ...fieldsOf(list), items: [...(Array.isArray(items) ? items as ShoppingItem[] : []), item] });
          return ok ? list.id : null;
        },
        () => make('', [item]),
      );
    },
  };
}
