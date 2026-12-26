import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';

/* Planning → Lists: the lists on the left, the one picked read by aisle on the right */

vi.mock('@/components/organisms/PlanningShell', () => ({ PlanningShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
const save = vi.fn().mockResolvedValue(true);
vi.mock('@/hooks/useSaveFields', () => ({ useSaveFields: () => save }));
const create = vi.fn().mockResolvedValue(77);
vi.mock('@/hooks/useCreateEntry', () => ({ useCreateEntry: () => create }));
const openInJournal = vi.fn();
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => openInJournal }));
const remove = vi.fn().mockResolvedValue(undefined);
vi.mock('@/utils/entryActions', () => ({ deleteEntryWithImages: (id: number) => remove(id) }));
vi.mock('@/services/flashNotice', () => ({ showFlash: vi.fn() }));

import { ShoppingListsView } from '@/views/ShoppingListsView';
import { showFlash } from '@/services/flashNotice';
import { useEntriesStore } from '@/stores/entriesStore';

const item = (name: string, checked = false, category = 'other') => ({ id: name, name, category, checked });
const entry = (id: number, topic: number, title: string, fields: Record<string, unknown>, day: string) => ({
  id, content: `<p>${title}</p>`, isEncrypted: true, createdAt: new Date(day), updatedAt: new Date(day),
  metadata: { _taxonomyId: topic, _customFields: fields },
});

const renderView = (path = '/goals/lists') => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter initialEntries={[path]}><ShoppingListsView /></MemoryRouter></ThemeProvider>,
);
const savedItems = () => (save.mock.calls.at(-1)![1] as { items: { name: string; checked: boolean; category: string }[] }).items;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useEntriesStore.setState({
    allTopics: [{ id: 1, name: 'Shopping List' }, { id: 2, name: 'Recipe' }] as never,
    decryptedEntries: [
      entry(10, 1, 'Groceries', { items: [item('1 bag spinach'), item('2 lemons'), item('Eggs'), item('Dish soap'), item('Jasmine rice', true)], linkedRecipeIds: [] }, '2026-12-20'),
      entry(11, 1, 'Household things', { items: [item('Eggs'), item('Sponges')] }, '2026-11-02'),
      entry(12, 1, 'Last week', { items: [item('Eggs', true), item('Coffee', true)] }, '2026-10-27'),
      entry(13, 1, 'Older', { items: [item('Coffee', true)] }, '2026-10-01'),
      entry(20, 2, 'Green curry', { ingredients: [{ amount: '3 cans', name: 'coconut milk' }, { amount: '1 tbsp', name: 'fish sauce' }, { amount: '2', name: 'lemons, juiced' }] }, '2026-09-01'),
    ] as never,
  });
});

describe('Planning → Lists', () => {
  it('lists the current lists, newest first, and shows the first one by aisle', () => {
    renderView();
    const column = screen.getByRole('group', { name: 'Shopping' });
    expect(within(column).getAllByRole('button').map(b => b.querySelector('[data-name]')?.textContent)).toEqual(['Groceries', 'Household things']);
    expect(within(column).getByRole('button', { name: /Groceries/ })).toHaveAttribute('aria-pressed', 'true');
    const detail = screen.getByRole('region', { name: 'Groceries' });
    expect(within(detail).queryByText(/in the cart ·/)).toBeNull();
    // What's left, by aisle; the amount read off the name
    const aisle = (name: string) => within(within(detail).getByRole('region', { name })).getAllByRole('button', { pressed: false }).map(b => b.textContent);
    expect(aisle('Produce')).toEqual(['Spinach1 bag', 'Lemons2']);
    expect(aisle('Dairy & eggs')).toEqual(['Eggs']);
    expect(aisle('Household')).toEqual(['Dish soap']);
    expect(within(detail).queryByRole('region', { name: 'Pantry' })).toBeNull();
    // No progress bar in the list itself (the left column's rows keep theirs)
    expect(within(detail).queryByRole('progressbar')).toBeNull();
  });

  it('ticks an item into the cart, and Clear checked removes what is ticked', () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Eggs: to get' }));
    expect(savedItems().find(i => i.name === 'Eggs')?.checked).toBe(true);
    const cart = screen.getByRole('region', { name: 'In the cart' });
    // Open to start; its heading folds it
    expect(within(cart).getByRole('button', { name: 'Jasmine rice: in the cart' })).toBeInTheDocument();
    fireEvent.click(within(cart).getByRole('button', { name: /In the cart · 1/ }));
    expect(within(cart).queryByRole('button', { name: /Jasmine rice/ })).toBeNull();
    fireEvent.click(within(cart).getByRole('button', { name: 'Clear checked' }));
    expect(savedItems().map(i => i.name)).toEqual(['1 bag spinach', '2 lemons', 'Eggs', 'Dish soap']);
  });

  it('adds an item into the aisle its name suggests; an item can be moved or removed', () => {
    renderView();
    fireEvent.change(screen.getByRole('textbox', { name: 'Add an item' }), { target: { value: '3 cans coconut milk' } });
    fireEvent.submit(screen.getByRole('textbox', { name: 'Add an item' }).closest('form')!);
    expect(savedItems().at(-1)).toMatchObject({ name: '3 cans coconut milk', category: 'sundries', checked: false });
    fireEvent.change(screen.getByRole('combobox', { name: 'Aisle for Dish soap' }), { target: { value: 'personal_care' } });
    expect(savedItems().find(i => i.name === 'Dish soap')?.category).toBe('personal_care');
    fireEvent.click(screen.getByRole('button', { name: 'Remove 2 lemons' }));
    expect(savedItems().some(i => i.name === '2 lemons')).toBe(false);
  });

  it('sorted A–Z or as added, the items are one full-width card with no heading or count', () => {
    renderView();
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort items' }), { target: { value: 'name' } });
    const card = screen.getByRole('region', { name: 'To get' });
    expect(card.querySelector('header')).toBeNull();
    expect(within(card).getAllByRole('button', { pressed: false }).map(b => b.textContent)).toEqual(['Dish soap', 'Eggs', 'Lemons2', 'Spinach1 bag']);
    expect(screen.queryByRole('region', { name: 'Produce' })).toBeNull();
  });

  it('Usuals offers what other lists share; a recipe adds what the list lacks and is linked', () => {
    renderView('/goals/lists?list=11');
    // Coffee is on two other lists; Eggs is already on this one
    fireEvent.click(screen.getByRole('button', { name: 'Add Coffee' }));
    expect(savedItems().at(-1)).toMatchObject({ name: 'Coffee', category: 'beverages' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a recipe’s ingredients' }), { target: { value: '20' } });
    const [, fields] = save.mock.calls.at(-1)! as [unknown, { items: { name: string }[]; linkedRecipeIds: number[] }];
    expect(fields.items.map(i => i.name)).toEqual(['Eggs', 'Sponges', '3 cans coconut milk', 'fish sauce', '2 lemons']);
    expect(fields.linkedRecipeIds).toEqual([20]);
  });

  it('Completed holds the lists with everything ticked; the search reads names and items', () => {
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: 'Completed' }));
    const column = screen.getByRole('group', { name: 'Shopping' });
    expect(within(column).getAllByRole('button').map(b => b.querySelector('[data-name]')?.textContent)).toEqual(['Last week', 'Older']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search lists and items' }), { target: { value: 'eggs' } });
    expect(within(column).getAllByRole('button').map(b => b.querySelector('[data-name]')?.textContent)).toEqual(['Last week']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search lists and items' }), { target: { value: 'zzz' } });
    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument();
  });

  it('New list names one in place and makes it', async () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'New list' }));
    const box = screen.getByRole('textbox', { name: 'New list name' });
    fireEvent.change(box, { target: { value: 'Clothes' } });
    fireEvent.submit(box.closest('form')!);
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'Shopping List', icon: 'cart-shopping' }, 'Clothes', { items: [], notes: '', linkedRecipeIds: [] }));
  });

  it('the ⋯ menu opens the list in the journal, and deletes it after a second click', () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Groceries: more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in the journal' }));
    expect(openInJournal).toHaveBeenCalledWith(10);
    fireEvent.click(screen.getByRole('button', { name: 'Groceries: more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete list' }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Yes, delete' }));
    expect(remove).toHaveBeenCalledWith(10);
  });
  it('ticking the last item keeps the list in view, though it moves to Completed', async () => {
    useEntriesStore.setState({ decryptedEntries: [
      entry(10, 1, 'Groceries', { items: [item('Eggs'), item('Rice', true)] }, '2026-12-20'),
      entry(11, 1, 'Household things', { items: [item('Sponges')] }, '2026-11-02'),
    ] as never });
    save.mockImplementationOnce(async (_list: unknown, fields: Record<string, unknown>) => {
      useEntriesStore.setState(state => ({ decryptedEntries: state.decryptedEntries.map(each => (each.id === 10 ? { ...each, metadata: { _taxonomyId: 1, _customFields: fields } } : each)) as never }));
      return true;
    });
    renderView();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Eggs: to get' })); });
    expect(screen.getByRole('region', { name: 'Groceries' })).toBeInTheDocument();
    expect(screen.getByText('Everything is in the cart.')).toBeInTheDocument();
    // Another tab starts from its own first list
    fireEvent.click(screen.getByRole('tab', { name: 'Completed' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Current' }));
    expect(screen.getByRole('region', { name: 'Household things' })).toBeInTheDocument();
  });

  it('two items typed quickly with no list yet make one list holding both', async () => {
    useEntriesStore.setState({ decryptedEntries: [] });
    create.mockImplementationOnce(async (_topic: unknown, title: string, fields: Record<string, unknown>) => {
      await Promise.resolve();
      useEntriesStore.setState({ decryptedEntries: [entry(77, 1, title, fields, '2026-12-26')] as never });
      return 77;
    });
    renderView();
    const box = screen.getByRole('textbox', { name: 'Add an item' });
    await act(async () => {
      for (const name of ['Milk', 'Eggs']) {
        fireEvent.change(box, { target: { value: name } });
        fireEvent.submit(box.closest('form')!);
      }
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(savedItems().map(i => i.name)).toEqual(['Milk', 'Eggs']);
  });

  it('an item that didn’t save says so and comes back to the box', async () => {
    save.mockResolvedValueOnce(false);
    renderView();
    const box = screen.getByRole('textbox', { name: 'Add an item' });
    fireEvent.change(box, { target: { value: 'Limes' } });
    await act(async () => { fireEvent.submit(box.closest('form')!); });
    expect(box).toHaveValue('Limes');
    expect(showFlash).toHaveBeenCalled();
  });
});
