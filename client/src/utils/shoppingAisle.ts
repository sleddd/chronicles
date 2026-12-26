import type { ShoppingCategory, ShoppingItem } from '../types/fields.js';

/* Planning → Lists: a shopping list read by aisle. Pure. */

export const AISLES: { value: ShoppingCategory; label: string; color: string }[] = [
  { value: 'produce', label: 'Produce', color: 'var(--chart-green)' },
  { value: 'meat', label: 'Meat & fish', color: 'var(--mood-1)' },
  { value: 'dairy', label: 'Dairy & eggs', color: 'var(--chart-amber)' },
  { value: 'bakery', label: 'Bakery', color: 'var(--chart-amber)' },
  { value: 'frozen', label: 'Frozen', color: 'var(--chart-blue)' },
  { value: 'beverages', label: 'Beverages', color: 'var(--chart-blue)' },
  { value: 'sundries', label: 'Pantry', color: 'var(--mood-2, var(--chart-amber))' },
  { value: 'personal_care', label: 'Personal care', color: 'var(--chart-violet, var(--chart-blue))' },
  { value: 'household', label: 'Household', color: 'var(--chart-violet, var(--chart-blue))' },
  { value: 'other', label: 'Other', color: 'var(--text-muted)' },
];

/* The words that place an item, each list checked as whole words (plurals too) */
const WORDS: [ShoppingCategory, string][] = [
  ['household', 'dish soap|detergent|paper towels?|toilet paper|trash bags?|bin bags?|sponges?|foil|cling film|plastic wrap|bleach|cleaner|batter(?:y|ies)|light bulbs?|napkins?|laundry|candles?|matches'],
  ['personal_care', 'shampoo|conditioner|toothpaste|toothbrush(?:es)?|deodorant|soap|lotion|razors?|sunscreen|floss|tampons?|pads|tissues?|body wash|moisturi[sz]er|cotton'],
  ['frozen', 'frozen|ice cream|ice|popsicles?|sorbet'],
  ['beverages', 'coffee|tea|juice|soda|sparkling water|water|wine|beer|kombucha|lemonade|cola|seltzer'],
  ['dairy', 'milk|eggs?|butter|cheese|cheddar|mozzarella|parmesan|feta|yogh?urt|cream|sour cream|creme fraiche|kefir|ghee'],
  ['bakery', 'bread|bagels?|baguettes?|buns?|rolls?|tortillas?|pitas?|croissants?|muffins?|naan|sourdough'],
  ['meat', 'chicken|beef|pork|turkey|lamb|bacon|sausages?|ham|steaks?|mince|salmon|tuna|cod|shrimps?|prawns?|fish|tofu|tempeh'],
  ['produce', 'spinach|lemons?|limes?|garlic|avocados?|onions?|shallots?|tomato(?:es)?|potato(?:es)?|carrots?|celery|lettuce|kale|cabbage|broccoli|cauliflower|peppers?|chil(?:l)?i(?:es)?|cucumbers?|zucchini|courgettes?|mushrooms?|ginger|herbs?|basil|cilantro|coriander|parsley|mint|scallions?|leeks?|apples?|bananas?|oranges?|berries|strawberries|blueberries|raspberries|grapes?|pears?|peach(?:es)?|mango(?:es)?|melons?|pineapples?|salad|squash|pumpkins?|beets?|radish(?:es)?|corn|peas|green beans|asparagus|eggplants?|aubergines?|fruit|vegetables?|veg'],
  ['sundries', 'rice|pasta|noodles?|flour|sugar|salt|pepper|oil|vinegar|beans|lentils|chickpeas|oats|cereal|granola|honey|jam|peanut butter|nuts?|almonds?|walnuts?|cashews?|seeds?|stock|broth|sauce|paste|ketchup|mustard|mayo(?:nnaise)?|spices?|cumin|paprika|cinnamon|vanilla|baking powder|baking soda|yeast|chocolate|crackers?|chips|crisps|cans?|canned|coconut milk|soup|quinoa|couscous|syrup|tahini|salsa|olives?|pickles?'],
];
/* Checked first: a longer name that would otherwise land in the wrong aisle */
const FIRST: [ShoppingCategory, string][] = [
  ['sundries', 'coconut milk|peanut butter|tomato (?:paste|sauce)|curry paste|chicken (?:stock|broth)|beef (?:stock|broth)|fish sauce|peppercorns?|(?:black|white|ground|cayenne|lemon|and) pepper|olive oil|ice(?:d)? tea|rice'],
  ['beverages', 'oat milk|almond milk|soy milk|coconut water'],
  ['household', 'dish soap|paper towels?|toilet paper'],
  ['frozen', 'ice cream|frozen \\w+'],
];
const pattern = (words: string) => new RegExp(`\\b(?:${words})\\b`, 'i');
const RULES = [...FIRST, ...WORDS].map(([aisle, words]) => [aisle, pattern(words)] as const);

/** The aisle an item's name suggests; "other" when nothing places it */
export function aisleFor(name: string): ShoppingCategory {
  const text = name.toLowerCase();
  // Plant milks are drinks kept with the dairy: the mockup's own choice
  if (/\b(?:oat|almond|soy) milk\b/.test(text)) return 'dairy';
  // "pepper" on its own is the spice; "bell pepper", "red pepper" are vegetables
  if (itemKey(text) === 'pepper') return 'sundries';
  for (const [aisle, test] of RULES) if (test.test(text)) return aisle;
  return 'other';
}

/** An item's aisle: the one chosen for it, else the one its name suggests */
export const aisleOf = (item: Pick<ShoppingItem, 'name' | 'category'>): ShoppingCategory =>
  (item.category && item.category !== 'other' ? item.category : aisleFor(item.name));

const UNIT = '(?:bags?|cans?|tins?|jars?|dozen|lbs?|oz|kg|g|ml|l|heads?|bunch(?:es)?|box(?:es)?|bottles?|packs?|packets?|cartons?|loaf|loaves|pints?|gallons?|sticks?|pieces?)';
const LEADING = new RegExp(`^(\\d+(?:[.,/]\\d+)?(?:\\s*(?:x|×))?(?:\\s+${UNIT}\\b)?)(?:\\s+of)?\\s+(.+)$`, 'i');

/** "2 lemons" → Lemons · 2; "1 bag spinach" → Spinach · 1 bag. For showing only: the item is kept as typed */
export function splitAmount(text: string): { name: string; amount: string } {
  const clean = text.trim();
  const m = LEADING.exec(clean);
  if (!m) return { name: clean, amount: '' };
  const name = m[2].trim();
  return { name: name.charAt(0).toUpperCase() + name.slice(1), amount: m[1].replace(/\s+/g, ' ').trim() };
}

/** The same item, however its amount or capitals were typed */
export const itemKey = (text: string) => splitAmount(text).name.toLowerCase();

/** What is bought most often across the lists and isn't on this one: its usual name, most bought first */
export function usualItems(lists: Pick<ShoppingItem, 'name'>[][], current: Pick<ShoppingItem, 'name'>[], max = 4): string[] {
  const here = new Set(current.map(item => itemKey(item.name)));
  const seen = new Map<string, { name: string; lists: number }>();
  for (const list of lists) {
    for (const key of new Set(list.map(item => itemKey(item.name)))) {
      if (!key || here.has(key)) continue;
      const had = seen.get(key);
      if (had) had.lists++;
      else seen.set(key, { name: splitAmount(list.find(item => itemKey(item.name) === key)!.name).name, lists: 1 });
    }
  }
  return [...seen.values()].filter(each => each.lists >= 2).sort((a, b) => b.lists - a.lists || a.name.localeCompare(b.name)).slice(0, max).map(each => each.name);
}

/** The list as plain text, to copy: what's left, then what's in the cart */
export function listAsText(title: string, items: ShoppingItem[]): string {
  const left = items.filter(item => !item.checked).map(item => `- ${item.name}`);
  const got = items.filter(item => item.checked).map(item => `- ${item.name}`);
  return [title, ...left, ...(got.length ? ['', 'In the cart', ...got] : [])].join('\n');
}
