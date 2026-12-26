/* Each section's views (the tabs under its title), in one place: the section tab bars and
   the nav (the rail's and the phone menu's drop-downs) read the same lists, so they never
   drift apart. Pure. */

export interface SectionView { label: string; path: string }

type Flags = Record<string, boolean | undefined>;

/** Health's views; the feature-switched ones only while their feature is on, and Apple Health
    only when `appleHealth` is true (inside Smith with Apple Health, or the account has
    Apple Health days: hooks/useHasAppleHealth.ts) */
export function healthViews(ff: Flags, { appleHealth = false }: { appleHealth?: boolean } = {}): SectionView[] {
  const views: SectionView[] = [{ label: 'Dashboard', path: '/health' }];
  if (ff.foodEnabled !== false) views.push({ label: 'Meals', path: '/health/food' });
  if (ff.exerciseEnabled !== false) views.push({ label: 'Exercise', path: '/health/exercise' });
  views.push({ label: 'Symptoms', path: '/health/symptoms' });
  if (ff.medicationEnabled !== false) views.push({ label: 'Med list', path: '/health/meds' }, { label: 'Med history', path: '/health/med-history' });
  if (ff.allergiesEnabled !== false) views.push({ label: 'Allergies', path: '/health/allergies' });
  if (appleHealth) views.push({ label: 'Apple Health', path: '/health/apple' });
  views.push({ label: 'Reports', path: '/health/reporting' });
  return views;
}

/** The Journal's views: the journal itself, the media journal (while Media is on), Topics, and
    Letters while it is available (the assistant in Extended, In-App AI on in this browser) */
export function journalViews(ff: Flags, { letters = false }: { letters?: boolean } = {}): SectionView[] {
  const views: SectionView[] = [{ label: 'Journal', path: '/journal' }];
  if (ff.entertainmentEnabled !== false) views.push({ label: 'Media', path: '/media' });
  views.push({ label: 'Topics', path: '/topics' });
  if (letters) views.push({ label: 'Letters', path: '/letters' });
  return views;
}

export const PLANNING_VIEWS: SectionView[] = [
  { label: 'Vision', path: '/goals/overview' },
  { label: 'Goals', path: '/goals' },
  { label: 'Milestones', path: '/goals/milestones' },
  { label: 'Roadmap', path: '/goals/roadmap' },
  { label: 'Tasks', path: '/goals/tasks' },
  { label: 'Planner', path: '/goals/planner' },
  { label: 'Habits', path: '/goals/habits' },
  { label: 'Lists', path: '/goals/lists' },
];

/** Planning's views: Habits and Lists stay when goals and milestones are both switched off */
export function planningViews(ff: Flags): SectionView[] {
  if (ff.goalsEnabled !== false || ff.milestonesEnabled !== false) return PLANNING_VIEWS;
  return PLANNING_VIEWS.filter(v => v.path === '/goals/habits' || v.path === '/goals/lists');
}

export const KITCHEN_VIEWS: SectionView[] = [
  { label: 'Dashboard', path: '/kitchen' },
  { label: 'Menu', path: '/menu' },
  { label: 'Recipes', path: '/menu/recipes' },
];

export const FINANCE_VIEWS: SectionView[] = [
  { label: 'Budget & bills', path: '/finance' },
  { label: 'Goals', path: '/finance/goals' },
  { label: 'Savings', path: '/finance/savings' },
  { label: 'Debts', path: '/finance/debts' },
  { label: 'Reports', path: '/finance/reports' },
];

/** Is this view the one showing? (The same rule the tab bars use.) */
export function isViewActive(path: string, pathname: string): boolean {
  if (pathname === path) return true;
  // A topic's own page is under Topics
  if (path === '/topics' && pathname.startsWith('/topics/')) return true;
  // Pages under a view: Exercise's sub tabs, a medication's pages
  if ((path === '/health/meds' || path === '/health/exercise') && pathname.startsWith(`${path}/`)) return true;
  // Planning: Todos is a view of Tasks; a view's own sub-pages count (never /goals itself)
  if (path.startsWith('/goals/') && pathname.startsWith(path)) return true;
  if (path === '/goals/tasks' && pathname.startsWith('/goals/todos')) return true;
  return false;
}
