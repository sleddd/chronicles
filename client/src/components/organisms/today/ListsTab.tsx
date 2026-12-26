import { useMemo, useState, type FormEvent } from 'react';
import styled from 'styled-components';
import type { DecryptedPost } from '@shared/crypto/types';
import { Icon } from '../../atoms/core/Icon.jsx';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { TickMark } from '../../atoms/TickMark.js';
import { shoppingItems } from '../kitchenTables.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { useSaveFields } from '../../../hooks/useSaveFields.js';
import { isShoppingTopic, useShoppingListWriter } from '../../../hooks/useShoppingListWriter.js';
import { trySave } from '../../../services/trySave.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import type { ShoppingItem } from '../../../types/fields.js';
import { fieldsOf } from '../../../utils/entryFields.js';
import { entryTitleText } from '../../../utils/entryTitle.js';
import { topicEntries } from '../../../utils/topicIndex.js';
import { CenterLink, DashedForm, Quiet, TCard, TickBtn } from './todayParts.js';

/* ── Lists: the open shopping lists, one at a time ── */

/* Which list shows: a drop-down — the list's name and how many items, a chevron — with the real
   <select> lying invisibly over it. Its last choice starts a new list */
const ListPick = styled.label`
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  min-height: 40px;
  margin-bottom: 14px;
  padding: 0 12px 0 14px;
  border: 1px solid var(--border-control, var(--border-strong));
  border-radius: 999px;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 500;
  color: var(--text-primary);
  cursor: pointer;
  .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & > svg, & > span:first-child { flex: none; color: var(--text-muted); }
  select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
  &:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const ItemRow = styled.div`
  display: flex;
  align-items: center;
  gap: 6px;
  & + & { border-top: 1px solid var(--border-subtle); }
  .name { flex: 1; min-width: 0; padding: 12px 0; font-size: 16px; overflow-wrap: anywhere; }
  .name[data-got] { text-decoration: line-through; color: var(--text-muted); }
`;

const AddItem = styled.form`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 6px 6px 6px 16px;
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  background: var(--bg-panel);
  &:focus-within { border-color: var(--border-strong); }
  input { flex: 1; min-width: 0; height: 40px; font-family: var(--font-sans); font-size: 16px; color: var(--text-primary); background: transparent; }
  button {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    border: none;
    border-radius: 10px;
    background: color-mix(in srgb, var(--color-accent) 16%, transparent);
    color: var(--color-accent-soft, var(--color-accent));
    cursor: pointer;
  }
  button:disabled { opacity: 0.5; cursor: default; }
`;

const LIST_ROWS = 8;
const itemsOf = (list: DecryptedPost | undefined): ShoppingItem[] => (list ? shoppingItems(list) : []);

/** `show` / `onShow`: the dashboard's Shopping list card's own choice ('latest' or a list's id), so both show the same list */
export function ListsTab({ show, onShow }: { show: string; onShow: (next: string) => void }) {
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const save = useSaveFields();
  const writer = useShoppingListWriter();
  const openInJournal = useOpenInJournal();
  const [picked, setPicked] = useState(show);
  const [draft, setDraft] = useState('');
  const [naming, setNaming] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const topicId = allTopics.find(topic => isShoppingTopic(topic.name))?.id;
  // Newest first; the pills are the lists with something left to get (and the one showing, whatever it holds)
  const lists = useMemo(() => (topicId === undefined ? [] : [...topicEntries(entries, topicId)]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())), [entries, topicId]);
  const open = lists.filter(list => itemsOf(list).some(item => !item.checked) || itemsOf(list).length === 0);
  const list = lists.find(each => String(each.id) === picked) ?? open[0] ?? lists[0];
  const pills = list && !open.includes(list) ? [list, ...open] : open;
  const items = itemsOf(list);
  const visible = showAll ? items : items.slice(0, LIST_ROWS);
  const nameOf = (each: DecryptedPost) => entryTitleText(each.content) || 'Shopping list';

  const choose = (id: number) => { setPicked(String(id)); setShowAll(false); onShow(String(id)); };

  const addItem = (event: FormEvent) => {
    event.preventDefault();
    const name = draft.trim();
    if (!name) return;
    setDraft('');
    if (items.length >= LIST_ROWS) setShowAll(true);
    void (async () => {
      const added = writer.add(list?.id, { id: crypto.randomUUID(), name, category: 'other', checked: false });
      // Not saved: what was typed comes back, unless the next one is being typed already
      if (!(await trySave(added))) setDraft(now => now || name);
      else if (!list) choose((await added)!);
    })();
  };
  const createList = async (title: string): Promise<boolean> => {
    const made = writer.create(title);
    if (!(await trySave(made))) return false;
    choose((await made)!);
    return true;
  };
  const toggle = (item: ShoppingItem) => {
    if (list) void trySave(save(list, { ...fieldsOf(list), items: items.map(each => (each.id === item.id ? { ...each, checked: !each.checked } : each)) }));
  };

  return (
    <section aria-label="Lists">
      <ListPick>
        <MaterialIcon $size={18} aria-hidden="true">shopping_cart</MaterialIcon>
        <span className="name">{list ? `${nameOf(list)}${items.length > 0 ? ` · ${items.length}` : ''}` : 'No list yet'}</span>
        <Icon name="chevron-down" size={16} strokeWidth={2} />
        <select aria-label="Shopping list" value={list ? String(list.id) : ''}
          onChange={event => {
            const value = event.target.value;
            if (value === 'new') setNaming(true);
            else if (value) { setNaming(false); choose(Number(value)); }
          }}>
          {!list && <option value="">No list yet</option>}
          {pills.map(each => <option key={each.id} value={String(each.id)}>{nameOf(each)}{itemsOf(each).length > 0 ? ` · ${itemsOf(each).length}` : ''}</option>)}
          <option value="new">+ New list…</option>
        </select>
      </ListPick>
      {naming && (
        <div style={{ marginBottom: 14 }}>
          <NewList onCreate={async name => { if (await createList(name)) setNaming(false); }} onCancel={() => setNaming(false)} />
        </div>
      )}
      <TCard style={{ padding: '4px 10px 4px 6px' }}>
        {items.length === 0 && <Quiet style={{ padding: '12px 8px' }}>{list ? 'Nothing on this list yet.' : 'No shopping list yet. Add an item to start one.'}</Quiet>}
        {visible.map(item => (
          <ItemRow key={item.id}>
            <TickBtn type="button" role="checkbox" aria-checked={!!item.checked} aria-label={item.checked ? `Mark ${item.name} not got` : `Mark ${item.name} got`} onClick={() => toggle(item)}>
              <TickMark checked={!!item.checked} size={24} />
            </TickBtn>
            <span className="name" data-got={item.checked ? '' : undefined}>{item.name}</span>
          </ItemRow>
        ))}
      </TCard>
      {items.length > LIST_ROWS && <CenterLink type="button" onClick={() => setShowAll(shown => !shown)}>{showAll ? 'Show fewer' : `Show all ${items.length}`}</CenterLink>}
      {list && <CenterLink type="button" style={{ marginTop: 4, color: 'var(--text-muted)', fontWeight: 400 }} onClick={() => openInJournal(list.id)}>Open “{nameOf(list)}” to rename it or edit items</CenterLink>}
      <AddItem onSubmit={addItem}>
        <input value={draft} maxLength={200} placeholder="Add an item" aria-label="Add an item" onChange={event => setDraft(event.target.value)} />
        <button type="submit" aria-label="Add" disabled={!draft.trim()}><Icon name="plus" size={20} strokeWidth={2} /></button>
      </AddItem>
    </section>
  );
}

function NewList({ onCreate, onCancel }: { onCreate: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    void onCreate(name.trim()).finally(() => setBusy(false));
  };
  return (
    <DashedForm onSubmit={submit} onKeyDown={event => { if (event.key === 'Escape') onCancel(); }}>
      <input autoFocus value={name} maxLength={120} placeholder="Name the list (or leave it blank)" aria-label="New list’s name" onChange={event => setName(event.target.value)} />
      <button type="submit" disabled={busy}>Create</button>
      <button type="button" data-quiet="" onClick={onCancel}>Cancel</button>
    </DashedForm>
  );
}
