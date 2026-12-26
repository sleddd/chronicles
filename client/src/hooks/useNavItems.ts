import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useEntriesStore } from '../stores/entriesStore.js';
import { VIEW_ICONS } from '../utils/shortcuts.js';
import { useAiOnHere } from './useAiReady.js';
import { useAiAppInUse } from './useAiPrivacy.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useHasAppleHealth } from './useHasAppleHealth.js';
import { healthViews, journalViews, isViewActive, FINANCE_VIEWS, KITCHEN_VIEWS, planningViews, type SectionView } from '../utils/sectionViews.js';

export interface NavItem {
  key: string;
  label: string;
  /** Material Symbols glyph */
  icon: string;
  path: string;
  active: boolean;
  /** The section's views (its tabs), for the nav's drop-down; none = a page of its own */
  views?: { label: string; path: string; active: boolean; icon: string }[];
  /** The assistant's one item: its main button opens and closes the chat (the orb and its name),
   *  its drop-down lists its pages (the tabs of /assistant) */
  assistant?: true;
}

/** The assistant's pages, as its item's drop-down lists them: Extended has its AI store's tabs too */
const ASSISTANT_TABS = [
  { tab: 'sam', label: 'Overview', icon: 'auto_awesome' },
  { tab: 'memory', label: 'Memory', icon: 'psychology' },
  { tab: 'settings', label: 'Settings', icon: 'settings' },
] as const;
/** The page a row opened lights the tab it goes back to (views/AssistantView.tsx PAGES) */
const ASSISTANT_PARENT: Record<string, string> = {
  summary: 'memory', memories: 'memory', conversations: 'memory',
  voice: 'settings', providers: 'settings', privacy: 'settings', all: 'settings',
};
export const assistantTabPath = (tab: string) => `/assistant?tab=${tab}`;

/**
 * The app's main destinations, in nav order, with which one is current.
 * Shared by the desktop rail (Sidebar) and the phone drop-down menu
 * (MobileChrome) so the two never drift apart. Feature-flagged sections
 * (Health, Media, Finance) appear only when on. The dashboard has no item: the
 * logo (rail and phone bar) opens it.
 */
export function useNavItems(): NavItem[] {
  const { pathname, search } = useLocation();
  const ff = useEntriesStore(s => s.featureFlags);
  // The assistant, under the name the person gave it: one item whose main button opens the chat and
  // whose drop-down lists its pages. Its page holds the chat's switch, so it's there whenever In-App
  // AI is on in this browser, chat on or off — and while the Chronicles AI app may sign in, since
  // Hide from AI (which governs the app too) lives there
  const aiOnHere = useAiOnHere();
  const aiAppInUse = useAiAppInUse();
  const assistantOn = aiOnHere || aiAppInUse;
  const assistantName = useAssistantStore(s => s.settings.name);
  const extended = useAssistantStore(s => s.loaded && s.settings.mode === 'extended');
  // The tab showing on the assistant's page: the address's, else the page's first (Standard: its settings)
  const askedTab = pathname === '/assistant' ? new URLSearchParams(search).get('tab') ?? (extended ? 'sam' : 'settings') : null;
  const shownTab = askedTab === null ? null : ASSISTANT_PARENT[askedTab] ?? askedTab;
  // Health's Apple Health page: only inside Smith with Apple Health, or once the account has its days
  const appleHealth = useHasAppleHealth();

  // The same list until something it is made of changes: useRailGroups builds the sidebar from it
  return useMemo(() => {
    const at = (p: string) => pathname === p;
    const under = (p: string) => pathname.startsWith(p);
    const assistantViews = ASSISTANT_TABS
      .filter(t => extended || t.tab === 'settings')
      .map(t => ({ label: t.label, path: assistantTabPath(t.tab), icon: t.icon, active: shownTab === t.tab }));
    const hasHealth = ff.medicationEnabled || ff.foodEnabled || ff.exerciseEnabled || ff.allergiesEnabled;
    // Each view with its own icon (the collapsed rail shows views as icons), else its section's
    const views = (list: SectionView[], icon: string) => list.map(v => ({ ...v, active: isViewActive(v.path, pathname), icon: VIEW_ICONS[v.path] ?? icon }));
    const items: (NavItem | false)[] = [
      // The assistant first, under the logo: one item for the chat and its pages
      assistantOn && { key: 'assistant', label: assistantName, icon: 'auto_awesome', path: '/assistant', active: under('/assistant'), views: assistantViews, assistant: true },
      // Journal is the parent of the journal, the media journal and Topics
      { key: 'journal', label: 'Journal', icon: 'book', path: '/journal', active: at('/journal') || at('/media') || under('/topics') || at('/letters'), views: views(journalViews(ff, { letters: assistantOn && extended }), 'book') },
      // Health shows with any of its features on, or with Apple Health (inside Smith, or once its days are in)
      !!(hasHealth || appleHealth) && { key: 'health', label: 'Health', icon: 'health_and_safety', path: '/health', active: under('/health'), views: views(healthViews(ff, { appleHealth }), 'health_and_safety') },
      // Always there: with goals and milestones off it still holds Habits and Lists
      { key: 'planning', label: 'Planning', icon: 'target', path: planningViews(ff)[0].path, active: under('/goals'), views: views(planningViews(ff), 'target') },
      { key: 'calendar', label: 'Calendar', icon: 'event', path: '/calendar', active: at('/calendar') },
      ff.kitchenEnabled !== false && { key: 'kitchen', label: 'Kitchen', icon: 'fork_spoon', path: '/kitchen', active: at('/kitchen') || under('/menu'), views: views(KITCHEN_VIEWS, 'fork_spoon') },
      ff.financeEnabled === true && { key: 'finance', label: 'Finance', icon: 'attach_money', path: '/finance', active: under('/finance'), views: views(FINANCE_VIEWS, 'attach_money') },
      { key: 'settings', label: 'Settings', icon: 'settings', path: '/settings', active: at('/settings') },
    ];
    return items.filter((i): i is NavItem => !!i);
  }, [pathname, ff, assistantOn, assistantName, extended, shownTab, appleHealth]);
}
