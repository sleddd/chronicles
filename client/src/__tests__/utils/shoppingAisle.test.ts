import { describe, expect, it } from 'vitest';
import { aisleFor, aisleOf, listAsText, splitAmount, usualItems } from '@/utils/shoppingAisle';

describe('shopping list aisles', () => {
  it('places an item by its name', () => {
    const placed = (names: string[]) => names.map(aisleFor);
    expect(placed(['Spinach', '2 lemons', 'garlic', 'Avocados'])).toEqual(['produce', 'produce', 'produce', 'produce']);
    expect(placed(['Eggs', 'oat milk', 'Cheddar'])).toEqual(['dairy', 'dairy', 'dairy']);
    expect(placed(['Coconut milk', 'Jasmine rice', 'Red curry paste', 'black pepper'])).toEqual(['sundries', 'sundries', 'sundries', 'sundries']);
    expect(placed(['Dish soap', 'Shampoo', 'Coffee', 'Sourdough', 'Chicken thighs', 'Ice cream'])).toEqual(['household', 'personal_care', 'beverages', 'bakery', 'meat', 'frozen']);
    expect(placed(['red bell pepper', '1 green pepper', 'peppers'])).toEqual(['produce', 'produce', 'produce']);
    expect(placed(['pepper', 'ground pepper', 'Peppercorns', 'salt and pepper'])).toEqual(['sundries', 'sundries', 'sundries', 'sundries']);
    expect(aisleFor('Birthday card')).toBe('other');
  });

  it('keeps the aisle chosen for an item over the one its name suggests', () => {
    expect(aisleOf({ name: 'Eggs', category: 'frozen' })).toBe('frozen');
    expect(aisleOf({ name: 'Eggs', category: 'other' })).toBe('dairy');
  });

  it('reads a leading amount off a name, for showing', () => {
    expect(splitAmount('2 lemons')).toEqual({ name: 'Lemons', amount: '2' });
    expect(splitAmount('1 bag spinach')).toEqual({ name: 'Spinach', amount: '1 bag' });
    expect(splitAmount('3 cans of coconut milk')).toEqual({ name: 'Coconut milk', amount: '3 cans' });
    expect(splitAmount('Oat milk')).toEqual({ name: 'Oat milk', amount: '' });
    expect(splitAmount('7UP')).toEqual({ name: '7UP', amount: '' });
  });

  it('offers what is on two lists or more and not on this one, most bought first', () => {
    const list = (...names: string[]) => names.map(name => ({ name }));
    const lists = [list('Eggs', '2 lemons', 'Coffee'), list('eggs', 'Coffee', 'Soap'), list('1 dozen eggs', 'Lemons', 'Rice')];
    expect(usualItems(lists, list('Coffee'))).toEqual(['Eggs', 'Lemons']);
  });

  it('writes the list as text, what is left first', () => {
    const item = (name: string, checked: boolean) => ({ id: name, name, category: 'other' as const, checked });
    expect(listAsText('Groceries', [item('Eggs', false), item('Rice', true)])).toBe('Groceries\n- Eggs\n\nIn the cart\n- Rice');
  });
});
