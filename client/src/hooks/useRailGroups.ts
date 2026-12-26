import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useNavItems, type NavItem } from './useNavItems.js';
import { useRailCounts } from './useRailCounts.js';
import { VIEW_ICONS } from '../utils/shortcuts.js';
import { isViewActive, planningViews } from '../utils/sectionViews.js';

/*
 * The app's destinations as the desktop sidebar lays them out — Today and Calendar on top, then the
 * groups Journal, Plan, Life and Settings — for the sidebar itself, the phone's menu and the More
 * page, so the three always list the same things in the same order. Feature-switched ones show
 * only while their feature is on (the same rules as useNavItems).
 */

export interface RailItem { key: string; label: string; icon: string; path: string; active: boolean; count?: string; views?: NavItem['views'];
  /** A section whose own page is one view among its others (the assistant's settings): is that page showing? Unset = `active` */
  own?: boolean }
const NO_FLAGS: Record<string, boolean> = {};

export interface RailGroup { key: string; label: string; items: RailItem[] }

export function useRailGroups(): { top: RailItem[]; groups: RailGroup[] } {
  const { pathname } = useLocation();
  const items = useNavItems();
  const ff = useEntriesStore(s => s.featureFlags) ?? NO_FLAGS;
  const counts = useRailCounts();
  return useMemo(() => {
    const settingsItem = items.find(i => i.key === 'settings');
    const has = (key: string) => items.some(i => i.key === key);
    const at = (p: string) => pathname === p;
    const under = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
    const top: RailItem[] = [
      { key: 'home', label: 'Today', icon: 'home', path: '/dashboard', active: at('/dashboard') },
      { key: 'calendar', label: 'Calendar', icon: 'event', path: '/calendar', active: at('/calendar') },
    ];
    const journal: RailItem[] = [
      { key: 'entries', label: 'All entries', icon: 'book', path: '/journal', active: at('/journal') },
      ...(ff.entertainmentEnabled !== false ? [{ key: 'media', label: 'Media', icon: 'play_lesson', path: '/media', active: at('/media') }] : []),
      { key: 'topics', label: 'Topics', icon: 'sell', path: '/topics', active: under('/topics') },
      // Letters: while it is available (the assistant in Extended, In-App AI on here)
      ...(items.find(i => i.key === 'journal')?.views?.some(v => v.path === '/letters') ? [{ key: 'letters', label: 'Letters', icon: 'mail', path: '/letters', active: at('/letters') }] : []),
    ];
    // Every Planning tab, in the tabs' own order (utils/sectionViews), so the two never drift
    const planCounts: Record<string, string | undefined> = { '/goals': counts.goals, '/goals/habits': counts.habits, '/goals/lists': counts.lists };
    const plan: RailItem[] = planningViews(ff).map(v => ({
      key: v.label.toLowerCase(), label: v.label, icon: VIEW_ICONS[v.path] ?? 'target', path: v.path, active: isViewActive(v.path, pathname), count: planCounts[v.path],
    }));
    const viewsOf = (key: string) => items.find(i => i.key === key)?.views;
    const life: RailItem[] = [
      ...(has('health') ? [{ key: 'health', label: 'Health', icon: 'favorite', path: '/health', active: under('/health'), views: viewsOf('health') }] : []),
      ...(has('kitchen') ? [{ key: 'kitchen', label: 'Kitchen', icon: 'fork_spoon', path: '/kitchen', active: at('/kitchen') || under('/menu'), views: viewsOf('kitchen') }] : []),
      ...(has('finance') ? [{ key: 'finance', label: 'Finance', icon: 'attach_money', path: '/finance', active: under('/finance'), views: viewsOf('finance') }] : []),
    ];
    // Settings: the app's, and the assistant's (its settings tab, opening to its other tabs)
    const sam = items.find(i => i.assistant);
    const samViews = sam?.views ?? [];
    const samTab = (label: string) => samViews.find(v => v.label === label);
    const samOther = samViews.filter(v => v.label !== 'Settings');
    const settings: RailItem[] = [
      ...(settingsItem ? [{ key: 'app-settings', label: 'App settings', icon: 'settings', path: settingsItem.path, active: settingsItem.active }] : []),
      ...(sam && samTab('Settings') ? [{
        key: 'sam-settings', label: `${sam.label} settings`, icon: 'tune', path: samTab('Settings')!.path,
        active: !!samTab('Settings')!.active || samOther.some(v => v.active), own: !!samTab('Settings')!.active, views: samOther,
      }] : []),
    ];
    const groups: RailGroup[] = [
      { key: 'journal', label: 'Journal', items: journal },
      { key: 'plan', label: 'Plan', items: plan },
      { key: 'life', label: 'Life', items: life },
      { key: 'settings', label: 'Settings', items: settings },
    ].filter(g => g.items.length > 0);
    return { top, groups };
  }, [pathname, ff, items, counts]);
}
