import { useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { PlanningShell } from '../components/organisms/PlanningShell.js';
import { FilterTabs } from '../components/molecules/FilterTabs.js';
import { FilterPick } from '../components/molecules/FilterPick.js';
import { RowMenu } from '../components/molecules/FinanceParts.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { TickMark } from '../components/atoms/TickMark.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { shoppingItems } from '../components/organisms/kitchenTables.js';
import { useOpenInJournal } from '../hooks/useOpenInJournal.js';
import { isShoppingTopic, useShoppingListWriter } from '../hooks/useShoppingListWriter.js';
import { useSaveFields } from '../hooks/useSaveFields.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { topicEntries } from '../utils/topicIndex.js';
import { entryTitleText } from '../utils/entryTitle.js';
import { shoppingLineText, shoppingLines } from '../utils/kitchen.js';
import { AISLES, aisleFor, aisleOf, itemKey, listAsText, splitAmount, usualItems } from '../utils/shoppingAisle.js';
import { deleteEntryWithImages } from '../utils/entryActions.js';
import { copyText } from '../utils/clipboard.js';
import { showFlash } from '../services/flashNotice.js';
import { trySave } from '../services/trySave.js';
import { fieldsOf } from '../utils/entryFields.js';
import type { ShoppingCategory, ShoppingItem } from '../types/fields.js';
import type { DecryptedPost } from '@shared/crypto/types';

/* Planning → Lists (2026-12-26, the user's mockup): the shopping lists down the left, the one
   picked on the right, read by aisle. Every list is a Shopping List entry, as before: this page
   reads and saves the same `items` the journal's form and the dashboard's Lists card do. */

const Layout = styled.div`
  display: grid;
  grid-template-columns: minmax(260px, 340px) minmax(0, 1fr);
  gap: 32px;
  align-items: start;
  @media (max-width: 900px) { grid-template-columns: minmax(0, 1fr); gap: 24px; }
`;

const Side = styled.div`
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
`;

const SideTop = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
`;

/* New list: an accent outline on a tint of the accent (the page's one accent button) */
/* An outlined box around a borderless input (GlobalStyle strips an input's own border) */
const Box = styled.label`
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 46px;
  padding: 0 14px;
  border: 1px solid var(--border-control, var(--border-card));
  border-radius: 12px;
  color: var(--text-muted);
  cursor: text;
  &:focus-within { border-color: var(--color-accent-line); }
  & > input {
    flex: 1;
    min-width: 0;
    border: none;
    background: none;
    outline: none;
    font: 400 15px var(--font-sans);
    color: var(--text-primary);
    &::placeholder { color: var(--text-muted); }
    &::-webkit-search-cancel-button { display: none; }
  }
  & > small { flex: none; font: 400 12px var(--font-sans); color: var(--text-muted); }
`;

const GroupLabel = styled.h2`
  margin: 10px 4px 0;
  font: 600 11px var(--font-sans);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
`;

/* A list in the left column: the one showing on a tint of the accent, with an accent outline */
const ListBtn = styled.button<{ $active: boolean }>`
  display: grid;
  /* The day and the count share one fixed column, so every row's rule ends at the same place */
  grid-template-columns: auto minmax(0, 1fr) 72px;
  grid-template-rows: auto auto;
  column-gap: 14px;
  row-gap: 8px;
  align-items: center;
  width: 100%;
  padding: 14px 16px;
  border: 1px solid ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 36%, transparent)' : 'transparent')};
  border-radius: 14px;
  background: ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 12%, transparent)' : 'transparent')};
  text-align: left;
  cursor: pointer;
  &:hover { border-color: ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 36%, transparent)' : 'var(--color-accent-line)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > [data-icon] { grid-row: 1 / span 2; }
  & > [data-name] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 400 16px var(--font-sans); color: var(--text-primary); }
  & > [data-when], & > [data-count] { font: 400 13px var(--font-sans); color: var(--text-muted); text-align: right; white-space: nowrap; }
`;

const IconTile = styled.span<{ $size?: number }>`
  display: grid;
  place-items: center;
  width: ${({ $size }) => $size ?? 40}px;
  height: ${({ $size }) => $size ?? 40}px;
  border-radius: ${({ $size }) => (($size ?? 40) > 40 ? 12 : 10)}px;
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
  color: var(--color-accent-soft, var(--color-accent));
`;

const MaterialIcon = styled.span<{ $size?: number }>`
  font-family: 'Material Symbols Outlined';
  font-weight: 300;
  font-size: ${({ $size }) => $size ?? 22}px;
  line-height: 1;
  font-variation-settings: 'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 24;
`;

const Track = styled.span<{ $thick?: boolean }>`
  display: block;
  height: ${({ $thick }) => ($thick ? 6 : 3)}px;
  border-radius: 999px;
  background: var(--progress-track, var(--bg-tile));
  overflow: hidden;
  & > i { display: block; height: 100%; border-radius: 999px; background: var(--color-accent-fill, var(--color-accent)); }
`;

/* The list showing: one card */
const Detail = styled.section`
  min-width: 0;
  padding: 28px 28px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: 20px;
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  gap: 20px;
  @media (max-width: 640px) { padding: 20px 16px; border-radius: 16px; }
`;

const DetailHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  /* The name sits level with the icon inside its tile, never above it */
  align-items: center;
  gap: 14px;
  & > div:nth-child(2) { flex: 1; min-width: 200px; }
  & h2 { margin: 0; font: 300 24px/1.2 var(--font-display); color: var(--text-primary); overflow-wrap: anywhere; }
  & p { margin: 4px 0 0; font: 400 14px var(--font-sans); color: var(--text-muted); }
`;

const HeadTools = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`;

const SquareBtn = styled.button`
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--border-control, var(--border-card));
  border-radius: 10px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  &:hover { color: var(--text-primary); border-color: var(--border-strong); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Usuals = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font: 400 14px var(--font-sans);
  color: var(--text-muted);
`;

const UsualChip = styled.button`
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--border-control, var(--border-card));
  border-radius: 999px;
  background: none;
  font: 400 14px var(--font-sans);
  color: var(--text-secondary);
  cursor: pointer;
  &:hover { color: var(--text-primary); border-color: var(--color-accent-line); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Add from a recipe: the recipes in a real select, invisible over the pill */
const RecipePick = styled.label`
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  font: 500 14px var(--font-sans);
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
`;

/* The aisles: cards side by side, each at its own height */
const Aisles = styled.div`
  columns: 2 320px;
  column-gap: 20px;
  & > * { break-inside: avoid; margin-bottom: 20px; }
`;

const Aisle = styled.section<{ $plain?: boolean }>`
  padding: 6px 20px 6px;
  /* No heading above the rows: the first row has no rule over it */
  ${({ $plain }) => ($plain ? '& > div:first-child { border-top: none; }' : '')}
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  & > header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 0 12px;
    font: 500 15px var(--font-sans);
    color: var(--text-primary);
  }
  & > header > i { width: 8px; height: 8px; border-radius: 50%; }
  & > header > span:last-child { margin-left: auto; font-weight: 400; font-size: 13px; color: var(--text-muted); }
`;

const Row = styled.div`
  position: relative;
  display: flex;
  align-items: center;
  min-height: 52px;
  border-top: 1px solid var(--border-subtle);
  /* The aisle picker and ×: over the row's end while it is pointed at or holds focus, so the amounts
     line up at the card's edge. On touch they are always there, beside the amount */
  & > [data-tools] {
    position: absolute; right: 0; top: 50%; transform: translateY(-50%);
    display: flex; align-items: center; gap: 2px; padding-left: 10px;
    background: var(--bg-panel); opacity: 0; transition: opacity 120ms ease;
  }
  &:hover > [data-tools], &:focus-within > [data-tools] { opacity: 1; }
  @media (hover: none) { & > [data-tools] { position: static; transform: none; padding-left: 4px; opacity: 1; } }
`;

const TickBtn = styled.button`
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 0;
  border: none;
  background: none;
  text-align: left;
  font: 400 16px var(--font-sans);
  color: var(--text-primary);
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > span:nth-child(2) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  & > span:last-child { flex: none; font-size: 14px; color: var(--text-muted); }
  &[aria-pressed='true'] > span:nth-child(2) { color: var(--text-muted); text-decoration: line-through; }
`;

const RowTool = styled.label`
  position: relative;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  & > select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
`;

const RemoveBtn = styled.button`
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

/* In the cart: what's ticked, folded under one row */
const Cart = styled.section`
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  padding: 0 20px;
  & > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 56px; }
`;

const CartToggle = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border: none;
  background: none;
  font: 400 15px var(--font-sans);
  color: var(--text-secondary);
  cursor: pointer;
  & > svg:first-child { color: var(--color-accent-soft, var(--color-accent)); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const LinkBtn = styled.button`
  padding: 6px 0;
  border: none;
  background: none;
  font: 500 14px var(--font-sans);
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Quiet = styled.p`
  margin: 0;
  padding: 8px 4px;
  font: 400 15px var(--font-sans);
  color: var(--text-muted);
`;

const SHOWN = [
  { value: 'current' as const, label: 'Current' },
  { value: 'completed' as const, label: 'Completed' },
];
type Shown = 'current' | 'completed';
type Sort = 'aisle' | 'added' | 'name';
const SORTS: { value: Sort; label: string }[] = [
  { value: 'aisle', label: 'Aisle' },
  { value: 'added', label: 'Added' },
  { value: 'name', label: 'A–Z' },
];
const SORT_KEY = 'lists-sort-v1';
const readSort = (): Sort => { try { const v = localStorage.getItem(SORT_KEY); return v === 'added' || v === 'name' ? v : 'aisle'; } catch { return 'aisle'; } };

const nameOf = (entry: DecryptedPost) => entryTitleText(entry.content) || 'Shopping list';
const isDone = (items: ShoppingItem[]) => items.length > 0 && items.every(item => item.checked);
const dayLabel = (value: Date | string) => {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
};
const fraction = (items: ShoppingItem[]) => (items.length ? items.filter(item => item.checked).length / items.length : 0);

export function ShoppingListsView() {
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const save = useSaveFields();
  const writer = useShoppingListWriter();
  const openInJournal = useOpenInJournal();
  const [params, setParams] = useSearchParams();

  const [shown, setShown] = useState<Shown>('current');
  const [query, setQuery] = useState('');
  const [sort, setSortState] = useState<Sort>(readSort);
  const [draft, setDraft] = useState('');
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [cartOpen, setCartOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const setSort = (next: Sort) => { setSortState(next); try { localStorage.setItem(SORT_KEY, next); } catch { /* this visit only */ } };

  const topicId = useMemo(() => allTopics.find(t => isShoppingTopic(t.name))?.id, [allTopics]);
  const recipeTopicId = useMemo(() => allTopics.find(t => ['recipe', 'recipes'].includes(t.name.toLowerCase()))?.id, [allTopics]);
  // Newest first
  const lists = useMemo(() => (topicId === undefined ? [] : [...topicEntries(entries, topicId)]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())), [entries, topicId]);
  const recipes = useMemo(() => (recipeTopicId === undefined ? [] : [...topicEntries(entries, recipeTopicId)]
    .map(entry => ({ entry, name: entryTitleText(entry.content) || 'Recipe' }))
    .sort((a, b) => a.name.localeCompare(b.name))), [entries, recipeTopicId]);

  // Each list's name, items and searchable text, worked out when a list changes and not on every key typed
  const rows = useMemo(() => lists.map(entry => {
    const items = shoppingItems(entry);
    const name = nameOf(entry);
    return { entry, name, items, done: isDone(items), text: `${name} ${items.map(item => item.name).join(' ')}`.toLowerCase() };
  }), [lists]);
  // The left column: Current or Completed, narrowed by the search (a list's name or any item on it)
  const words = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const inColumn = useMemo(() => rows.filter(row => row.done === (shown === 'completed') && words.every(word => row.text.includes(word))), [rows, shown, words]);
  // The one showing: the one picked (the address's), wherever it stands now — ticking its last item moves it to
  // Completed, and it stays in view so the tick can be undone. With none picked, the column's first
  const asked = Number(params.get('list'));
  const list = lists.find(entry => entry.id === asked) ?? inColumn[0]?.entry;
  const choose = (id: number) => {
    setParams(now => { const next = new URLSearchParams(now); next.set('list', String(id)); return next; }, { replace: true });
  };
  const showColumn = (next: Shown) => {
    setShown(next);
    setParams(now => { const out = new URLSearchParams(now); out.delete('list'); return out; }, { replace: true });
  };

  const items = list ? shoppingItems(list) : [];
  const left = items.filter(item => !item.checked);
  const got = items.filter(item => item.checked);
  const saveItems = (next: ShoppingItem[], extra: Record<string, unknown> = {}) => {
    if (!list) return;
    // Changed, it is the one being used: it stays the one showing
    if (list.id !== asked) choose(list.id);
    void trySave(save(list, { ...fieldsOf(list), ...extra, items: next }), 'Couldn’t save that change. Try again.');
  };
  const newItem = (name: string): ShoppingItem => ({ id: crypto.randomUUID(), name, category: aisleFor(name), checked: false });

  /** A list just started: shown, in the Current column */
  const showStarted = (id: number) => {
    setShown('current');
    setQuery('');
    choose(id);
  };
  const submitNew = async (event: FormEvent) => {
    event.preventDefault();
    const title = newName.trim();
    setNaming(false);
    setNewName('');
    const made = writer.create(title);
    if (await trySave(made, 'Couldn’t start that list. Try again.')) showStarted((await made)!);
    // Not saved: its name comes back to try again
    else { setNaming(true); setNewName(title); }
  };
  const add = async (name: string): Promise<boolean> => {
    const added = writer.add(list?.id, newItem(name));
    if (!(await trySave(added, 'Couldn’t add that item. Try again.'))) return false;
    if (!list) showStarted((await added)!);
    return true;
  };
  const addItem = async (event: FormEvent) => {
    event.preventDefault();
    const name = draft.trim();
    if (!name) return;
    setDraft('');
    // Not saved: what was typed comes back, unless the next one is being typed already
    if (!(await add(name))) setDraft(now => now || name);
  };
  const toggle = (item: ShoppingItem) => saveItems(items.map(each => (each.id === item.id ? { ...each, checked: !each.checked } : each)));
  const remove = (item: ShoppingItem) => saveItems(items.filter(each => each.id !== item.id));
  const move = (item: ShoppingItem, category: ShoppingCategory) => saveItems(items.map(each => (each.id === item.id ? { ...each, category } : each)));
  // A recipe's ingredients as you'd buy them, leaving out what the list already has; the recipe is linked
  const addRecipe = (recipeId: number) => {
    const recipe = recipes.find(each => each.entry.id === recipeId);
    if (!recipe || !list) return;
    const raw = fieldsOf(recipe.entry).ingredients;
    const ingredients = (Array.isArray(raw) ? raw : []).filter((ing): ing is { amount: string; name: string } => !!ing && typeof (ing as { name?: unknown }).name === 'string')
      .map(ing => ({ amount: typeof ing.amount === 'string' ? ing.amount : '', name: ing.name }));
    const have = new Set(items.map(item => itemKey(item.name)));
    const added = shoppingLines(ingredients).map(shoppingLineText).filter(text => !have.has(itemKey(text))).map(newItem);
    const linkedNow = fieldsOf(list).linkedRecipeIds;
    const linked = Array.isArray(linkedNow) ? linkedNow.filter((id): id is number => typeof id === 'number') : [];
    saveItems([...items, ...added], { linkedRecipeIds: linked.includes(recipeId) ? linked : [...linked, recipeId] });
    showFlash(added.length ? `Added ${added.length} ${added.length === 1 ? 'item' : 'items'} from ${recipe.name}.` : `Everything in ${recipe.name} is already on the list.`);
  };
  const copy = async () => {
    if (!list) return;
    if (await copyText(listAsText(nameOf(list), items))) { setCopied(true); setTimeout(() => setCopied(false), 1800); }
    else showFlash('Couldn’t copy the list.');
  };

  const usuals = useMemo(() => (list ? usualItems(lists.filter(each => each.id !== list.id).map(shoppingItems), items) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lists, list]);
  // What's left to get, as the sort says: by aisle (in the aisles' order), as added, or A–Z
  const groups = useMemo(() => {
    if (sort !== 'aisle') {
      const ordered = sort === 'name' ? [...left].sort((a, b) => splitAmount(a.name).name.localeCompare(splitAmount(b.name).name)) : left;
      return ordered.length ? [{ key: 'all', label: sort === 'name' ? 'A–Z' : 'As added', color: 'var(--text-muted)', items: ordered }] : [];
    }
    return AISLES.map(aisle => ({ key: aisle.value, label: aisle.label, color: aisle.color, items: left.filter(item => aisleOf(item) === aisle.value) }))
      .filter(group => group.items.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, sort]);

  const row = (item: ShoppingItem) => {
    const { name, amount } = splitAmount(item.name);
    return (
      <Row key={item.id}>
        <TickBtn type="button" aria-pressed={item.checked} aria-label={`${item.name}: ${item.checked ? 'in the cart' : 'to get'}`} onClick={() => toggle(item)}>
          <TickMark checked={item.checked} size={22} />
          <span>{name}</span>
          <span>{amount}</span>
        </TickBtn>
        <span data-tools="">
          <RowTool title="Move to another aisle">
            <Icon name="tag" size={15} aria-hidden="true" />
            <select aria-label={`Aisle for ${item.name}`} value={aisleOf(item)} onChange={event => move(item, event.target.value as ShoppingCategory)}>
              {AISLES.map(aisle => <option key={aisle.value} value={aisle.value}>{aisle.label}</option>)}
            </select>
          </RowTool>
          <RemoveBtn type="button" aria-label={`Remove ${item.name}`} title="Remove" onClick={() => remove(item)}>
            <Icon name="x" size={15} aria-hidden="true" />
          </RemoveBtn>
        </span>
      </Row>
    );
  };

  return (
    <PlanningShell wide>
      <Layout>
        <Side>
          <SideTop>
            <FilterTabs options={SHOWN} active={shown} onChange={value => showColumn(value as Shown)} />
            <TopBarAction>
              <PillButton type="button" $variant="solid" aria-expanded={naming} onClick={() => setNaming(now => !now)}>
                <Icon name="plus" size={16} strokeWidth={2} aria-hidden="true" />New list
              </PillButton>
            </TopBarAction>
          </SideTop>
          {naming && (
            <form onSubmit={event => void submitNew(event)}>
              <Box>
                <input autoFocus value={newName} placeholder="Name the list, then press Return" aria-label="New list name" data-underline="" maxLength={120}
                  onChange={event => setNewName(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Escape') { setNaming(false); setNewName(''); } }} />
              </Box>
            </form>
          )}
          <Box>
            <Icon name="search" size={18} strokeWidth={1.8} aria-hidden="true" />
            <input type="search" value={query} placeholder="Search lists and items" aria-label="Search lists and items" data-underline=""
              onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }} />
          </Box>
          <GroupLabel id="lists-shopping">Shopping</GroupLabel>
          {inColumn.length === 0 && (
            <Quiet>{words.length ? `Nothing matches “${query.trim()}”.` : shown === 'completed' ? 'No completed lists yet.' : 'No current lists. Start one with New list.'}</Quiet>
          )}
          <div role="group" aria-labelledby="lists-shopping" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {inColumn.map(({ entry, name, items: its }) => {
              const active = entry.id === list?.id;
              return (
                <ListBtn key={entry.id} type="button" $active={active} aria-pressed={active} onClick={() => choose(entry.id)}>
                  <IconTile data-icon="" aria-hidden="true"><MaterialIcon>shopping_bag</MaterialIcon></IconTile>
                  <span data-name="">{name}</span>
                  <span data-when="">{dayLabel(entry.updatedAt ?? entry.createdAt)}</span>
                  <Track aria-hidden="true"><i style={{ width: `${fraction(its) * 100}%` }} /></Track>
                  <span data-count="" aria-label={`${its.filter(item => item.checked).length} of ${its.length} in the cart`}>{its.filter(item => item.checked).length}/{its.length}</span>
                </ListBtn>
              );
            })}
          </div>
        </Side>

        {list ? (
          <Detail aria-label={nameOf(list)}>
            <DetailHead>
              <IconTile $size={44} aria-hidden="true"><MaterialIcon $size={22}>shopping_bag</MaterialIcon></IconTile>
              <div>
                <h2>{nameOf(list)}</h2>
              </div>
              <HeadTools>
                <FilterPick name="Sort" value={SORTS.find(each => each.value === sort)?.label ?? 'Aisle'} set={false}>
                  <select aria-label="Sort items" value={sort} onChange={event => setSort(event.target.value as Sort)}>
                    {SORTS.map(each => <option key={each.value} value={each.value}>{each.label}</option>)}
                  </select>
                </FilterPick>
                <SquareBtn type="button" aria-label={copied ? 'Copied' : 'Copy the list as text'} title={copied ? 'Copied' : 'Copy the list as text'} onClick={() => void copy()}>
                  <Icon name={copied ? 'check' : 'copy'} size={17} aria-hidden="true" />
                </SquareBtn>
                <RowMenu label={`${nameOf(list)}: more`} items={[
                  { label: 'Open in the journal', onSelect: () => openInJournal(list.id) },
                  { label: 'Delete list', danger: true, confirmLabel: 'Yes, delete', onSelect: () => { void deleteEntryWithImages(list.id); } },
                ]} />
              </HeadTools>
            </DetailHead>

            <form onSubmit={event => void addItem(event)}>
              <Box style={{ minHeight: 56 }}>
                <Icon name="plus" size={18} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--color-accent-soft, var(--color-accent))' }} />
                <input value={draft} placeholder="Add an item, like 2 lemons or oat milk" aria-label="Add an item" data-underline="" maxLength={200}
                  onChange={event => setDraft(event.target.value)} />
                <small aria-hidden="true">Return to add</small>
              </Box>
            </form>

            {(usuals.length > 0 || recipes.length > 0) && (
              <Usuals>
                {usuals.length > 0 && <span>Usuals</span>}
                {usuals.map(name => (
                  <UsualChip key={name} type="button" aria-label={`Add ${name}`} onClick={() => void add(name)}>+ {name}</UsualChip>
                ))}
                {recipes.length > 0 && (
                  <RecipePick>
                    Add from a recipe
                    <select aria-label="Add a recipe’s ingredients" value="" onChange={event => { if (event.target.value) addRecipe(Number(event.target.value)); }}>
                      <option value="">Choose a recipe…</option>
                      {recipes.map(each => <option key={each.entry.id} value={each.entry.id}>{each.name}</option>)}
                    </select>
                  </RecipePick>
                )}
              </Usuals>
            )}

            {items.length === 0 && <Quiet>Nothing on this list yet.</Quiet>}
            {items.length > 0 && left.length === 0 && <Quiet>Everything is in the cart.</Quiet>}
            {groups.length > 0 && (
              sort === 'aisle' ? (
                <Aisles>
                  {groups.map(group => (
                    <Aisle key={group.key} aria-label={group.label}>
                      <header><i aria-hidden="true" style={{ background: group.color }} /><span>{group.label}</span><span>{group.items.length}</span></header>
                      {group.items.map(row)}
                    </Aisle>
                  ))}
                </Aisles>
              ) : (
                // Added / A–Z: one card the list's full width, with no heading
                <Aisle $plain aria-label="To get">{groups[0].items.map(row)}</Aisle>
              )
            )}

            {got.length > 0 && (
              <Cart aria-label="In the cart">
                <header>
                  <CartToggle type="button" aria-expanded={cartOpen} onClick={() => setCartOpen(now => !now)}>
                    <Icon name="check" size={17} strokeWidth={2} aria-hidden="true" />
                    In the cart · {got.length}
                    <Icon name={cartOpen ? 'chevron-up' : 'chevron-down'} size={14} strokeWidth={2} aria-hidden="true" />
                  </CartToggle>
                  <LinkBtn type="button" onClick={() => saveItems(left)}>Clear checked</LinkBtn>
                </header>
                {cartOpen && got.map(row)}
              </Cart>
            )}
          </Detail>
        ) : (
          <Detail aria-label="New list">
            <Quiet>{lists.length === 0 ? 'No shopping lists yet. Add an item to start one.' : 'Pick a list on the left, or add an item to start a new one.'}</Quiet>
            <form onSubmit={event => void addItem(event)}>
              <Box style={{ minHeight: 56 }}>
                <Icon name="plus" size={18} strokeWidth={2} aria-hidden="true" />
                <input value={draft} placeholder="Add an item, like 2 lemons or oat milk" aria-label="Add an item" data-underline="" maxLength={200}
                  onChange={event => setDraft(event.target.value)} />
                <small aria-hidden="true">Return to add</small>
              </Box>
            </form>
          </Detail>
        )}
      </Layout>
    </PlanningShell>
  );
}
