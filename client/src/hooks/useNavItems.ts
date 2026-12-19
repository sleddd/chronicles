import { useLocation } from 'react-router-dom';
import { useEntriesStore } from '../stores/entriesStore.js';
import { VIEW_ICONS } from '../utils/shortcuts.js';
import { useAiOnHere } from './useAiReady.js';
import { useAiAppInUse } from './useAiPrivacy.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { healthViews, journalViews, isViewActive, FINANCE_VIEWS, KITCHEN_VIEWS, PLANNING_VIEWS, type SectionView } from '../utils/sectionViews.js';

export interface NavItem {
  key: string;
  label: string;
  /** Material Symbols glyph */
  icon: string;
  path: string;
  active: boolean;
  /** The section's views (its tabs), for the nav's drop-down; none = a page of its own */
  views?: { label: string; path: string; active: boolean; icon: string }[];
}

/**
 * The app's main destinations, in nav order, with which one is current.
 * Shared by the desktop rail (Sidebar) and the phone drop-down menu
 * (MobileChrome) so the two never drift apart. Feature-flagged sections
 * (Health, Media, Finance) appear only when on. The dashboard has no item: the
 * logo (rail and phone bar) opens it.
 */
export function useNavItems(): NavItem[] {
  const { pathname } = useLocation();
  const ff = useEntriesStore(s => s.featureFlags);
  const at = (p: string) => pathname === p;
  const under = (p: string) => pathname.startsWith(p);
  // The assistant's own page, under the name the person gave it: it holds the chat's switch, so
  // it's there whenever In-App AI is on in this browser, chat on or off — and while the Chronicles
  // AI app may sign in, since Hide from AI (which governs the app too) lives there
  const aiOnHere = useAiOnHere();
  const aiAppInUse = useAiAppInUse();
  const assistantOn = aiOnHere || aiAppInUse;
  const assistantName = useAssistantStore(s => s.settings.name);
  const hasHealth = ff.medicationEnabled || ff.foodEnabled || ff.exerciseEnabled || ff.allergiesEnabled;

  // Each view with its own icon (the collapsed rail shows views as icons), else its section's
  const views = (list: SectionView[], icon: string) => list.map(v => ({ ...v, active: isViewActive(v.path, pathname), icon: VIEW_ICONS[v.path] ?? icon }));
  const items: (NavItem | false)[] = [
    // Journal is the parent of the journal, the media journal and Topics
    { key: 'journal', label: 'Journal', icon: 'book', path: '/journal', active: at('/journal') || at('/media') || under('/topics'), views: views(journalViews(ff), 'book') },
    !!hasHealth && { key: 'health', label: 'Health', icon: 'health_and_safety', path: '/health', active: under('/health'), views: views(healthViews(ff), 'health_and_safety') },
    (ff.goalsEnabled !== false || ff.milestonesEnabled !== false) && { key: 'planning', label: 'Planning', icon: 'target', path: '/goals/overview', active: under('/goals'), views: views(PLANNING_VIEWS, 'target') },
    { key: 'calendar', label: 'Calendar', icon: 'event', path: '/calendar', active: at('/calendar') },
    ff.kitchenEnabled !== false && { key: 'kitchen', label: 'Kitchen', icon: 'fork_spoon', path: '/kitchen', active: at('/kitchen') || under('/menu') || at('/shopping'), views: views(KITCHEN_VIEWS, 'fork_spoon') },
    ff.financeEnabled === true && { key: 'finance', label: 'Finance', icon: 'attach_money', path: '/finance', active: under('/finance'), views: views(FINANCE_VIEWS, 'attach_money') },
    assistantOn && { key: 'assistant', label: assistantName, icon: 'auto_awesome', path: '/assistant', active: under('/assistant') },
    { key: 'settings', label: 'Settings', icon: 'settings', path: '/settings', active: at('/settings') },
  ];
  return items.filter((i): i is NavItem => !!i);
}
