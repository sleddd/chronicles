import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { DashboardMasonry } from '../components/organisms/DashboardMasonry.js';
import { type Masonry } from '../utils/dashboardMasonry.js';
import { CSS } from '@dnd-kit/utilities';
import styled from 'styled-components';
import { glassPill, onPhoto } from '../styles/wallpaper.js';
import { TodayPanel, TodayWidget, MedsWidget } from '../components/organisms/today/TodayPanel.js';
import { FocusTab } from '../components/organisms/today/FocusTab.js';
import { HabitsTab } from '../components/organisms/today/HabitsTab.js';
import { ListsTab } from '../components/organisms/today/ListsTab.js';
import { TodayMenu } from '../components/organisms/today/TodayMenu.js';
import { WinsTab } from '../components/organisms/today/WinsTab.js';
import { Muted } from '../components/organisms/dashboard/cardParts.js';
import { RecentEntries } from '../components/organisms/dashboard/RecentEntries.js';
import { Stats } from '../components/organisms/dashboard/Stats.js';
import { TimeTracked } from '../components/organisms/dashboard/TimeTracked.js';
import { WorldClocksList, WorldClocksStrip } from '../components/organisms/dashboard/WorldClocks.js';
import { DayGlance } from '../components/organisms/DayGlance.js';
import { useScrollMemory } from '../hooks/useScrollMemory.js';
import { cardLabel } from '../styles/cardLabel.js';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { Toggle } from '../components/atoms/Toggle.js';
import { WellnessCheckIn } from '../components/organisms/WellnessCheckIn.js';
import { FocusSounds } from '../components/organisms/FocusSounds.js';
import { VoiceCommand, useVoiceSession } from '../components/organisms/VoiceCommand.js';
import { OnboardingTour } from '../components/organisms/OnboardingTour.js';
import { passkeysAvailable } from '../services/passkeys.js';
import { isNativeApp } from '../services/nativeBridge.js';
import { GettingStarted } from '../components/organisms/GettingStarted.js';
import { firstRun, gettingStarted, showChecklist, toggleTicked, type OnboardingState, type ChecklistKey } from '../utils/onboarding.js';
import { usePrivateSettings, type PrivateSettingKey } from '../services/privateSettings.js';
import { useInitializeData } from '../hooks/useInitializeData.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { NAV_COMPACT, NAV_COMPACT_QUERY } from '../styles/breakpoints.js';
import { useAssistantMain } from '../components/organisms/AssistantHeader.js';
import { SamGreeting } from '../components/organisms/SamGreeting.js';
import { useAiOnHere } from '../hooks/useAiReady.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { showFlash } from '../services/flashNotice.js';
import { useEncryptedSetting } from '../hooks/useEncryptedSetting.js';
import { NotificationBell, BellDot } from '../components/organisms/NotificationBell.js';
import { ErrorBoundary } from '../components/atoms/ErrorBoundary.js';
import { QuickLog } from '../components/organisms/HealthQuickLog.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { Shortcuts } from '../components/organisms/Shortcuts.js';
import { useUIStore } from '../stores/uiStore.js';
import { settings as settingsApi } from '../services/api.js';
import { stripHtml } from '../utils/stripHtml.js';
import type { ThemePreference } from '../utils/autoTheme.js';
import { greeting, parseQuoteText, type Quote } from '../utils/dailyQuote.js';
import { useDailyQuote } from '../hooks/useDailyQuote.js';
import { findPlace, type Place } from '../utils/weather.js';

/* The home dashboard (/dashboard — not the default page; the journal is home):
   the date and home weather over the greeting and a Light | Dark switch; the
   daily quote (or, with the quote off, a "Next up" card of the next medication
   doses) beside the wellness check-in; a one-line world-clocks strip ("All N
   cities" opens the grid); then two columns — Today's priorities and Coming
   up | On the menu, Medications and the shopping list. "Customize view" picks
   the sections and the cities (kept in the encrypted `dashboardConfig`
   setting). */

/* ── Config ── */

type SectionKey = 'glance' | 'quickEntry' | 'nextUp' | 'wellness' | 'clocks' | 'quote' | 'priorities' | 'wins' | 'comingUp' | 'exercise' | 'recent' | 'symptom' | 'menu' | 'meds' | 'shopping' | 'quickLog' | 'tasks' | 'mantra' | 'stats' | 'time' | 'habits' | 'focus' | 'shortcuts' | 'noDay' | 'progress';

const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: 'shortcuts', label: 'Shortcuts' },
  { key: 'wellness', label: 'Wellness check-in' },
  { key: 'clocks', label: 'World clocks & weather' },
  { key: 'quote', label: 'Quote of the day' },
  { key: 'habits', label: 'Habits' },
  { key: 'meds', label: 'Medications' },
  { key: 'quickLog', label: 'Quick log' },
  { key: 'menu', label: 'On the menu' },
  { key: 'priorities', label: 'Today’s Focus' },
  { key: 'wins', label: 'Wins' },
  { key: 'shopping', label: 'Shopping list' },
  { key: 'recent', label: 'Recent entries' },
  { key: 'stats', label: 'Stats' },
  { key: 'time', label: 'Time tracked' },
  { key: 'focus', label: 'Focus sounds' },
];

/** Cards that start switched off (shown only once switched on in Theme and layout) */
const OFF_BY_DEFAULT: SectionKey[] = ['focus'];

interface DashboardConfig {
  hidden: SectionKey[];
  /** Cards from OFF_BY_DEFAULT the person switched on */
  turnedOn?: SectionKey[];
  /** The first is home: its weather is in the greeting and it's marked Local */
  places: Place[];
  /** The full world-clock grid is open under the one-line strip */
  clocksExpanded?: boolean;
  /** Cards folded down to their title row */
  collapsed?: SectionKey[];
  /** Phones: every card starts folded — these are the ones opened there */
  openOnPhone?: SectionKey[];
  /** The two columns' cards, top to bottom, as dragged into place */
  layout?: Layout;
  /** What the Tasks card shows: 'open', 'view:<saved view id>' or 'list:<entry id>' */
  tasksShow?: string;
  /** The Shopping list card's list: 'latest' (newest open list) or an entry id */
  shoppingShow?: string;
  /** The Shortcuts card's chips: the pages' paths, in order */
  shortcuts?: string[];
  /** Coming up leaves bills out (events and meetings only) */
  comingUpHideBills?: boolean;
  /** Day at a glance was set up: the Priorities and Coming up cards (now inside it) were switched off once */
  glanceSetup?: boolean;
  /** …and the Wins card, once Wins moved inside it too */
  glanceWinsSetup?: boolean;
  /** …and the Shopping list card, once it moved inside it too */
  glanceShoppingSetup?: boolean;
  /** Priorities, Wins, Coming up and the Shopping list became cards again: switched back on once */
  agendaCardsSetup?: boolean;
  /** An older layout's rows of columns (before the masonry): no longer read, only cleared by
      migratedDashboard and kept in `layoutBefore` */
  grids?: OldGrids;
  /** The 2026-12 layout (a row of Priorities | Wellness check-in | Quick log over Your Agenda, Habits and
      Progress beside its schedule) was put in place once; the arrangement before it is kept in `layoutBefore` */
  rowsLayoutSetup?: boolean;
  /** The masonry layout (one area, columns of stacked cards, the agenda a card in it) was put in place once */
  masonrySetup?: boolean;
  /** Each card's width in the one masonry area (1 = a third, 2 = two thirds, 3 = the full width).
      `layout.top` is the cards' order there */
  cardWidths?: Record<string, number>;
  /** …and the column each card starts in (1–3): a card stays in the column it was dropped in */
  cardCols?: Record<string, number>;
  layoutBefore?: { layout?: Layout; grids?: OldGrids };
}

/** An older layout's saved rows, kept as they were (never read) */
type OldGrids = { head?: unknown[]; top?: unknown[] };



/** There are no areas: every card under the header is in one layout (`top`), and drags to any
    place in it. (`top` is the only key; the name is kept so saved layouts still read) */
const COLS = ['top'] as const;
type ColId = typeof COLS[number];
/** The saved order. `head` / `agenda` / `left` / `right` / `side` were older layouts' areas:
    migratedDashboard clears them, so only `top` is read */
type Layout = { head?: SectionKey[]; top?: SectionKey[]; agenda?: SectionKey[]; left?: SectionKey[]; right?: SectionKey[]; side?: SectionKey[] };
type FullLayout = Record<ColId, SectionKey[]>;

/** The widgets that were the two columns: three across under the ones at the top */
const DEFAULT_LEFT: SectionKey[] = ['tasks', 'nextUp', 'comingUp', 'exercise', 'symptom'];
const DEFAULT_RIGHT: SectionKey[] = ['recent', 'shopping', 'mantra', 'time', 'meds', 'wins'];
/** The default arrangement only (nothing is fixed): the first row, a third each… */
const FIRST_ROW: SectionKey[] = ['priorities', 'wellness', 'quickLog'];
/** …and the cards stacked beside Today's Plan (only Habits shows: the goals card and the tasks with no day are gone) */
const BESIDE_PLAN: SectionKey[] = ['habits', 'progress', 'noDay'];

/** The default arrangement (the user's own, 2026-12-06): a two-thirds column of the wide cards
    beside a one-third column of the small ones. In the page's order, which is the order on phones */
const DEFAULT_WIDE: SectionKey[] = ['glance', 'wins', 'shopping', 'quote', 'recent', 'menu', 'stats'];
const DEFAULT_NARROW: SectionKey[] = ['shortcuts', 'wellness', 'priorities', 'quickLog', 'habits', 'meds', 'clocks', 'time'];
/** A card's default width and first column: the narrow ones a third wide in the third column,
    every other card two thirds wide from the first */
const defaultPlace = (k: SectionKey): { w: 1 | 2; col: number } => (DEFAULT_NARROW.includes(k) ? { w: 1, col: 3 } : { w: 2, col: 1 });

/** The cards that can be dragged, and where they start */
const DEFAULT_LAYOUT: FullLayout = {
  // One layout: every card — Today's Plan ('glance') too. The cards that no longer show come last
  top: [
    'glance', 'shortcuts', 'wellness', 'priorities', 'quickLog', 'habits', 'wins', 'shopping', 'clocks', 'quote', 'recent', 'time', 'menu', 'stats',
    'focus', ...BESIDE_PLAN.filter(k => k !== 'habits'), ...DEFAULT_LEFT, ...DEFAULT_RIGHT.filter(k => !DEFAULT_WIDE.includes(k) && !DEFAULT_NARROW.includes(k)),
  ],
};

/** The saved layout with any card it doesn't know put back in its default place */
function fullLayout(saved?: Layout): FullLayout {
  const base: Partial<FullLayout> = saved?.top ? { top: saved.top } : DEFAULT_LAYOUT;
  const all = COLS.flatMap(c => DEFAULT_LAYOUT[c]);
  const seen = new Set<SectionKey>();
  const out = {} as FullLayout;
  for (const c of COLS) {
    out[c] = (base[c] ?? []).filter(k => all.includes(k) && !seen.has(k));
    out[c].forEach(k => seen.add(k));
  }
  for (const c of COLS) DEFAULT_LAYOUT[c].forEach((k, i) => {
    if (!seen.has(k)) { out[c].splice(Math.min(i, out[c].length), 0, k); seen.add(k); }
  });
  return out;
}

/** The one masonry area: the cards' order, and each one's width (a third, two thirds, full) and
    first column. Nothing saved = the default arrangement; an older layout's rows are read once */
export function masonryFrom(config: DashboardConfig, keys: SectionKey[]): { order: SectionKey[]; widths: Map<SectionKey, 1 | 2 | 3>; cols: Map<SectionKey, number> } {
  const widths = new Map<SectionKey, 1 | 2 | 3>();
  const cols = new Map<SectionKey, number>();
  // Every card starts from its default place…
  for (const k of keys) { const d = defaultPlace(k); widths.set(k, d.w); cols.set(k, d.col); }
  const order = keys;
  // …then takes the width and column it was dragged to
  for (const [k, w] of Object.entries(config.cardWidths ?? {})) if (w === 1 || w === 2 || w === 3) widths.set(k as SectionKey, w);
  for (const [k, c] of Object.entries(config.cardCols ?? {})) if (c === 1 || c === 2 || c === 3) cols.set(k as SectionKey, c);
  // A card never runs past the third column
  for (const k of order) cols.set(k, Math.max(1, Math.min(cols.get(k) ?? 1, 4 - (widths.get(k) ?? 1))));
  return { order, widths, cols };
}

/** The arrangement as the widget area takes it. Worked out again only when the saved dashboard or
    the cards showing change (the page redraws every minute, and on every save elsewhere) */
let lastMasonry: { config: DashboardConfig; shown: string; masonry: Masonry } | null = null;
function masonryOf(config: DashboardConfig, keys: SectionKey[]): Masonry {
  const shown = keys.join(' ');
  if (lastMasonry?.config === config && lastMasonry.shown === shown) return lastMasonry.masonry;
  const from = masonryFrom(config, keys);
  const masonry: Masonry = { order: from.order, widths: Object.fromEntries(from.widths), cols: Object.fromEntries(from.cols) };
  lastMasonry = { config, shown, masonry };
  return masonry;
}

const DEFAULT_CONFIG: DashboardConfig = { hidden: [], places: [] };

/**
 * The one-time changes an older saved dashboard still needs, made together (null when it needs
 * none). Each is marked done in the setting, so it happens once:
 * - `rowsLayoutSetup` (2026-12): Today's Focus, the wellness check-in, the Quick log and Habits
 *   switched on and unfolded;
 * - `agendaCardsSetup`: Priorities, Wins and the Shopping list switched back on (an earlier
 *   version had switched them off);
 * - `masonrySetup`: the saved arrangement gives way to the default one. The arrangement before
 *   it is kept in `layoutBefore`.
 */
export function migratedDashboard(config: DashboardConfig): DashboardConfig | null {
  if (config.rowsLayoutSetup && config.agendaCardsSetup && config.masonrySetup) return null;
  const next = { ...config };
  const showAgain = (keys: SectionKey[]) => { next.hidden = (next.hidden ?? []).filter(k => !keys.includes(k)); };
  if (!next.rowsLayoutSetup) {
    const lead: SectionKey[] = [...FIRST_ROW, 'habits', 'progress'];
    showAgain(lead);
    next.collapsed = (next.collapsed ?? []).filter(k => !lead.includes(k));
    next.rowsLayoutSetup = true;
    next.agendaCardsSetup = true;
  }
  if (!next.agendaCardsSetup) {
    showAgain(['priorities', 'wins', 'comingUp', 'shopping']);
    next.agendaCardsSetup = true;
  }
  if (!next.masonrySetup) {
    next.layoutBefore ??= next.layout || next.grids ? { layout: next.layout, grids: next.grids } : undefined;
    next.layout = undefined;
    next.grids = undefined;
    next.masonrySetup = true;
  }
  return next;
}

/* ── Layout ── */

const Page = styled.div`
  /* Light: the widget cards' edge is the palette's border colour */
  --edge-widget-light: var(--border-card);
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  /* Never a sideways scroll */
  overflow-x: hidden;
`;

const Inner = styled.div`
  display: flex;
  flex-direction: column;
  width: 100%;
  /* A little wider than the other pages' 1150px column */
  max-width: 1300px;
  margin: 0 auto;
  padding: 40px 32px 104px;
  @media (max-width: 768px) { padding: 28px 20px 72px; }
  /* Phones / tablets: the greeting close under the top bar (the page already leaves room) */
  ${NAV_COMPACT} { padding-top: 28px; }
`;

/* Voice and the sliders at the top right, the date line and greeting under them */
const Head = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  /* The controls sit at the row's foot, level with the greeting (not up beside the date) */
  align-items: end;
  gap: 16px 40px;
  /* The greeting row sits a little lower under the top of the photo (phones keep theirs) */
  margin-top: 25px;
  /* Room between the greeting and the page's content */
  margin-bottom: 12px;
  @media (max-width: 640px) { margin-top: 0; margin-bottom: 4px; }
  ${NAV_COMPACT} { margin-top: 0; }
`;

/* "Good evening, Olivia." (the date and weather are in Your Agenda now),
   a little below the buttons at the top (on phones and tablets they're in the top bar) */
const DateBlock = styled.div<{ $below: boolean }>`
  min-width: 0;
  /* Wide screens: level with Voice and the sliders (the buttons centre on its first line) */
  margin-top: ${({ $below }) => ($below ? '0' : '12px')};
`;

const Hello = styled.h1`
  margin: 0;
  font-family: var(--font-display);
  font-size: 46px;
  font-weight: 200; /* the view titles' weight */
  line-height: 1.25;
  color: var(--text-primary);
  text-wrap: balance;
  /* Tablets (the compact nav's range): a step smaller than the desktop's 58px */
  ${NAV_COMPACT} { font-size: 42px; }
  @media (max-width: 640px) { font-size: 41px; }
  @media (max-width: 400px) { font-size: 37px; }
  ${onPhoto}
`;

/* "Sunday, Dec 6" over the greeting — on the photo like the greeting */
const HelloDate = styled.p`
  margin: 0 0 2px;
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-secondary);
  ${onPhoto}
`;

/* Light | Dark (an outlined pair, the chosen one on the grey --bg-active) beside
   a neutral "Customize view" pill */
const HeadActions = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  /* Centred on the greeting's last line (46px × 1.25 tall, the buttons 44px) */
  margin-bottom: 7px;
`;

/* Phones and tablets: the mic and the sliders in the top bar, plain like the bell */
const BarBtn = styled.button<{ $on: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-secondary)')};
  cursor: pointer;
  &:hover { color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Voice: a quiet button — the mic and the word, no outline, never a darker fill
   (open: the accent; hover: brighter text) */
const VoiceBtn = styled.button<{ $on: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 22px 0 18px;
  border: 1px solid var(--border-card);
  border-radius: 999px;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 500;
  color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-secondary)')};
  cursor: pointer;
  &:hover { color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-primary)')}; border-color: var(--control-border); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* On a wallpaper: a glass pill with white text (the accent while open) */
  ${glassPill}
  html[data-wallpaper] &[aria-expanded="true"], html[data-wallpaper] &[aria-pressed="true"] { border-color: #fff; }
  html[data-wallpaper][data-theme='light'] &[aria-expanded="true"], html[data-wallpaper][data-theme='light'] &[aria-pressed="true"] { border-color: var(--color-accent-line); }
`;

/* View options: a round sliders button — no darker fill when open or hovered
   (open: the accent; hover: brighter) */
const ViewBtn = styled.button<{ $on: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--border-card);
  border-radius: 50%;
  background: transparent;
  color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-secondary)')};
  cursor: pointer;
  &:hover { color: ${({ $on }) => ($on ? 'var(--color-accent-link)' : 'var(--text-primary)')}; border-color: var(--control-border); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  ${glassPill}
  html[data-wallpaper] &[aria-expanded="true"], html[data-wallpaper] &[aria-pressed="true"] { border-color: #fff; }
  html[data-wallpaper][data-theme='light'] &[aria-expanded="true"], html[data-wallpaper][data-theme='light'] &[aria-pressed="true"] { border-color: var(--color-accent-line); }
`;

/* All widgets | List view: one outlined pill of two halves with a rule between them (dark only: it read white on the photo in light), the chosen
   half's icon in the accent on a faint tint of it (never a darker fill). `$bare`: in the phone /
   tablet top bar, smaller, with a light outline of its own */
const ViewSeg = styled.div<{ $bare?: boolean }>`
  display: inline-flex;
  align-items: stretch;
  height: ${({ $bare }) => ($bare ? 36 : 44)}px;
  border: 1px solid ${({ $bare }) => ($bare ? 'var(--border-strong)' : 'var(--border-card)')};
  border-radius: 999px;
  overflow: hidden;
  color: var(--text-secondary);
  ${({ $bare }) => ($bare ? '' : glassPill)}
  & > button {
    display: grid;
    place-items: center;
    width: ${({ $bare }) => ($bare ? 38 : 46)}px;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.75;
    cursor: pointer;
  }
  & > button + button { border-left: 1px solid ${({ $bare }) => ($bare ? 'var(--border-strong)' : 'var(--border-card)')}; }
  html[data-theme='light'] & > button + button { border-left: none; }
  & > button:hover { opacity: 1; }
  & > button[aria-pressed='true'] { opacity: 1; color: var(--color-accent-link); background: color-mix(in srgb, var(--color-accent) 14%, transparent); }
  html[data-wallpaper] & > button[aria-pressed='true'] { color: inherit; background: rgba(255, 255, 255, 0.22); }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -3px; }
`;

/* The theme switch at the top of the Theme and layout panel, at most 380px wide */
const ThemeRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 2px 0 22px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  & > span { font-size: 16px; color: var(--text-secondary); }
`;

/* Light | Dark | Auto: one rounded pill, an icon before each, the chosen one on
   a grey pill in the body colour (no accent) */
const ThemeSwitch = styled.div`
  display: flex;
  gap: 2px;
  height: 42px;
  padding: 4px;
  border: 1px solid var(--border-card);
  border-radius: 999px;
  background: var(--bg-control, transparent);
`;

const ThemeOpt = styled.button<{ $on: boolean }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 999px;
  background: ${({ $on }) => ($on ? 'var(--bg-active)' : 'transparent')};
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: ${({ $on }) => ($on ? 500 : 400)};
  color: ${({ $on }) => ($on ? 'var(--text-primary)' : 'var(--text-soft)')};
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const THEME_ICON = { light: 'light_mode', dark: 'dark_mode', auto: 'contrast' } as const;

const OutlineBtn = styled.button`
  height: 38px;
  padding: 0 16px;
  border: 1px solid var(--border-card);
  border-radius: 10px;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
  cursor: pointer;
  &:hover { border-color: var(--control-border); }
`;

/* Next up | Wellness check-in */
/* The daily quote and the world clocks on one line straight on the page, no
   card: the quote on the left ("~ Author" muted after it), then the cities —
   home first, its name in the accent — as many as fit, and "All N cities",
   which opens the grid of city tiles (four across, wrapping) under the line.
   Phones: the line moves to the foot of the page, the quote over the clocks. */
const MAX_PLACES = 8;

/* Both on: the quote takes two thirds, the clocks the last third (right-aligned);
   either alone takes the whole line */
/* The daily quote's card: the quote in thin italic Work Sans, "~ Author" muted under it */
const QuoteText = styled.blockquote`
  margin: 0;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 300;
  font-style: italic;
  line-height: 1.5;
  /* A step back from full brightness */
  color: color-mix(in srgb, var(--text-primary) 72%, transparent);
  @media (max-width: 480px) { font-size: 18px; }
`;

/* Under the quote: the author on the left, the ‹ › arrows in the bottom-right corner */
const QuoteFoot = styled.div`
  display: flex;
  /* The author stays right under the quote; the arrows sit lower, with room above and below them */
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  & > p { min-width: 0; }
`;
const QuoteNav = styled.div`
  flex: none;
  display: flex;
  gap: 2px;
  padding-top: 34px;
  /* Tucked into the card's bottom-right corner */
  margin: 0 -16px -14px 0;
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
  }
  button:hover { color: var(--text-primary); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;
const QuoteBy = styled.p`
  margin: 10px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-muted);
`;

/* The full-width wellness check-in, between the add row and Day at a glance */

/* Three columns over shared rows (each column a subgrid spanning them, --rows),
   so the cards side by side in a row are the same height */
/* The zone above the clocks: no room of its own until a card is in it */
/* The cards' area under the header */
const MasonryZone = styled.div`
  margin-top: 20px;
`;

/* The widget cards have no background — no fill or shadow — just a light
   outline all the way round */
const WidgetCard = styled.div<{ $collapsed: boolean; $plain?: boolean; $open?: boolean; $wide?: boolean }>`
  position: relative;
  min-width: 0;
  padding: 34px 32px 30px;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  /* The panel colour with a light shadow */
  background: var(--bg-panel);
  box-shadow: var(--shadow-card);
  @media (max-width: 480px) { padding: 24px 22px 22px; }
  /* The cards across both columns (quote, On the menu): the panel and light shadow, no outline */
  ${({ $wide }) => ($wide ? 'border-color: transparent;' : '')}
  /* Light: the edge is the ring drawn with the shadow (--shadow-card), on every card alike */
  html[data-theme='light'] & { border-color: transparent; }
  /* The title row is the chevron's 30px tall, its link centred, so the link and chevron line up */
  /* Room for the grip and fold arrow only, so the title row's link sits right beside them */
  & > section > :first-child { align-items: center; padding-right: 54px; }
  @media (max-width: 480px) { & > section > :first-child { padding-right: 56px; } }

  && > section > :first-child { margin-bottom: 6px; }
  /* Titles: the dashboards' card label (small tracked grey capitals), on the chevron's 30px line */
  & > section > :first-child h2 {
    margin: 0;
    line-height: 30px;
    ${cardLabel}
  }
  /* $open (every card but the daily quote and the wellness check-in): its panel as usual, with
     its title in the style of Your Agenda's Schedule heading — the card label (small tracked grey
     capitals, cardLabel) over the hairline */
  ${({ $open }) => ($open ? `
    /* Room above and below the title's hairline (as under Schedule) */
    /* (18px under the title — or the line of description under it — before the hairline) */
    && > section > :first-child { margin-bottom: 16px; padding-bottom: 18px; }
    /* In a narrow column the title stays on one line and its links and controls
       (View journal, All 7 cities, Meal | Exercise…) drop under it, left-aligned */
    && > section > :first-child { flex-wrap: wrap; row-gap: 6px; }
    && > section > :first-child > h2,
    && > section > :first-child > label {
      flex: 0 1 auto;
      min-width: 0;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    /* Every widget's title, the same: 18px sentence-case Work Sans Light (WidgetHead's — Today's Focus,
       Wellness Check-in and Habits add an icon and a line under it), over its hairline */
    && > section > :first-child h2,
    && > section > :first-child label > span {
      font-family: var(--font-display);
      font-size: 18px;
      font-weight: 300;
      letter-spacing: 0;
      text-transform: none;
      line-height: 30px;
      color: var(--text-primary);
    }
    /* A little less room above the title than the card's usual padding */
    padding-top: 20px;
    @media (max-width: 480px) { padding-top: 14px; }
    /* Grip and chevron on the title's 30px line */
    & > button { top: 20px; }
    @media (max-width: 480px) { & > button { top: 14px; } }
  ` : '')}
  /* $plain (Wellness check-in): no panel, title or fold — its four-square box as it is,
     with only the grip, tucked into the box's top-right corner */
  ${({ $plain }) => ($plain ? `
    padding: 0 !important;
    border: none !important;
    box-shadow: none !important;
    background: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
    &&& > section > :first-child { padding-right: 0; margin-bottom: 0; }
    /* The box fills the card, so the grip (in the card's corner) sits inside the box */
    && > section, && > section > * { width: 100%; min-width: 0; box-sizing: border-box; }
    & > button { top: 12px; right: 12px; z-index: 1; }
    @media (max-width: 480px) { & > button { top: 8px; right: 8px; } }
  ` : '')}
  ${({ $collapsed }) => ($collapsed ? `
    /* Only its title row tall, not stretched to the row's height — but still the full
       width (in a flex column, align-self: start would shrink it to its title) */
    align-self: start;
    width: 100%;
    box-sizing: border-box;
    padding-top: 16px;
    padding-bottom: 16px;
    /* Folded: no fill or outline — just its title row, edge to edge across the
       column (the label at the left edge, the grip and chevron at the right) */
    padding-left: 0;
    padding-right: 0;
    border-color: transparent !important;
    /* …with a hairline under the title row, edge to edge */
    border-bottom-color: var(--border-subtle) !important;
    border-radius: 0;
    box-shadow: none !important;
    background: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
    & > button[aria-expanded] { right: -6px; }
    & > button[aria-label^="Move"] { right: 28px; }
    & > section > :not(:first-child) { display: none; }
    /* …and the line under a title (WidgetHead's) */
    & > section > :first-child > p { display: none; }
    /* Folded: the title fades back, so the open cards lead */
    && > section > :first-child h2,
    && > section > :first-child label > span { color: var(--text-muted); opacity: 0.75; }
    && > section > :first-child { padding-bottom: 0; margin-bottom: 0; border-bottom: none; }
    /* Controls that only make sense open (the Quick log's Meal | Exercise) go too */
    & [data-fold-hide] { display: none; }
    /* Grip and chevron centred on the folded card's one row */
    & > button { top: 50% !important; transform: translateY(-50%); }
  ` : '')}
  /* Light: the card colour with a lighter edge (a folded card keeps no fill or edge) — after glassCard / $open rules */
  ${({ $collapsed }) => ($collapsed ? '' : "html[data-theme='light'] && { box-shadow: 0 0 0 1px var(--edge-widget-light), var(--shadow-soft); }")}
`;

/* The grip to drag a card by, at the right end of its title row, just inside its fold arrow (the arrow
   always outermost, on every card) */
/* The wellness check-in's holder: nothing of its own (no padding, fill or outline) — the box is
   the card — with the grip inside the box's top-right corner */
const PlainCard = styled.div`
  position: relative;
  min-width: 0;
  & > section { width: 100%; }
  && > button[aria-label^="Move"] { top: 14px; right: 14px; z-index: 1; }
  /* In Your Agenda's right column: room at the right for the grip, level with the list's heading */
  &[data-agenda] { padding-right: 34px; }
  &[data-agenda] > button[aria-label^="Move"] { top: 0; right: 0; }
  /* Today's Plan: its grip level with the title's line (the panel's 24px top padding, a 34px line),
     at the end of the title row */
  &&[data-key='glance'] > button[aria-label^="Move"] { top: 26px; right: 28px; }
  @media (max-width: 760px) { &&[data-key='glance'] > button[aria-label^="Move"] { top: 22px; right: 12px; } }
`;


const DragHandle = styled.button`
  position: absolute;
  top: 34px;
  right: 52px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-faint);
  cursor: grab;
  touch-action: none;
  html[data-theme='dark'] & { color: var(--text-disabled); }
  &:hover { color: var(--text-primary); }
  &:active { cursor: grabbing; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @media (max-width: 480px) { top: 24px; right: 44px; }
`;

const FoldBtn = styled.button<{ $collapsed: boolean }>`
  position: absolute;
  top: 34px;
  right: 22px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  svg { transition: transform 150ms ease; transform: rotate(${({ $collapsed }) => ($collapsed ? 0 : 180)}deg); }
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @media (max-width: 480px) { top: 24px; right: 14px; }
`;

/* ── Customize panel ── */

const CustomizeHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  /* A rule under the head, then room before the theme row */
  padding-bottom: 16px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  h3 { margin: 0 !important; }
`;

const Customize = styled.div`
  margin-top: 24px;
  padding: 20px 22px 22px;
  background: var(--bg-panel);
  border-radius: 12px;
  font-family: var(--font-sans);
  h3 { margin: 0 0 12px; font-size: 18px; font-weight: 500; color: var(--text-primary); }
  /* A section's line under its heading */
  h3 + p { margin: -4px 0 16px; font-size: 15px; color: var(--text-secondary); }
  /* A quieter heading, like the theme row's name ("Show on this page") */
  h3.sub { margin-bottom: 10px; font-size: 16px; font-weight: 400; color: var(--text-secondary); }
`;

/* Between the panel's sections */
const PanelRule = styled.hr`
  margin: 8px 0 24px;
  border: none;
  border-top: 1px solid var(--border-subtle);
`;

const ToggleGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  /* Two columns of a name and its switch (the user's mockup): roomy rows, the switch at the right */
  gap: 16px 40px;
  align-items: start;
  margin-bottom: 24px;
  label { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; font-size: 16px; color: var(--text-secondary); }
  @media (max-width: 640px) { grid-template-columns: minmax(0, 1fr); }
`;

/* A city: its grip, its name (the home one with a house) over its time zone, and Home or × at the right */
const PlaceRow = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 6px 0;
  font-family: var(--font-sans);
  & > .grip { flex: none; display: grid; place-items: center; width: 24px; height: 32px; padding: 0; border: none; background: none; color: var(--text-faint); cursor: grab; touch-action: none; }
  & > .grip:hover { color: var(--text-secondary); }
  & > .name { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  & > .name > b { display: inline-flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 400; color: var(--text-primary); }
  & > .name > b > span { color: var(--color-accent-soft); }
  & > .name > small { font-size: 14px; color: var(--text-muted); }
  & > .home { flex: none; font-size: 15px; color: var(--color-accent-soft); }
  & > .remove { flex: none; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: 6px; background: none; color: var(--text-muted); cursor: pointer; }
  & > .remove:hover { color: var(--color-danger); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Search for a city: an outlined box with a search icon, Add city beside it */
const AddPlace = styled.form`
  display: flex;
  gap: 12px;
  margin-top: 8px;
  padding-top: 24px;
  border-top: 1px solid var(--border-subtle);
  label {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 48px;
    padding: 0 14px;
    border: 1px solid var(--border-control, var(--border-card));
    border-radius: 10px;
    color: var(--text-muted);
  }
  label:focus-within { border-color: var(--color-accent-line); }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-primary);
  }
`;

/* "Your city list is encrypted…": a lock and the note */
const PrivacyNote = styled.p`
  display: flex;
  gap: 10px;
  margin: 18px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.5;
  color: var(--text-secondary);
  & > span:first-child { flex: none; margin-top: 2px; color: var(--text-muted); }
`;

/** A city's time zone in words: "Pacific Time", "Central European Time" (else its IANA name) */
function zoneName(timezone: string): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date()).find(x => x.type === 'timeZoneName')?.value;
    if (part && !/^GMT/.test(part)) return part;
  } catch { /* an unknown zone */ }
  return timezone.replace(/_/g, ' ').replace(/^.*\//, '');
}

/** One city in the list, dragged by its grip to another place (the first is home) */
function SortablePlace({ id, place, home, onRemove }: { id: string; place: Place; home: boolean; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <PlaceRow ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, position: 'relative', zIndex: isDragging ? 2 : undefined, opacity: isDragging ? 0.7 : 1 }}>
      <button type="button" className="grip" ref={setActivatorNodeRef} {...attributes} {...listeners}
        aria-label={`Move ${place.name}`} title="Drag to reorder (the first is home)">
        <Icon name="grip" size={16} strokeWidth={2.6} />
      </button>
      <span className="name">
        <b>{place.name}{home && <MaterialIcon $size={18} aria-hidden="true">home</MaterialIcon>}</b>
        <small>{zoneName(place.timezone)}</small>
      </span>
      {home
        ? <span className="home">Home</span>
        : <button type="button" className="remove" aria-label={`Remove ${place.name}`} title="Remove" onClick={onRemove}><Icon name="x" size={16} strokeWidth={1.8} /></button>}
    </PlaceRow>
  );
}

/* ── View ── */

/* A card that can be dragged by its grip (only the grip starts a drag, so the card's own controls work as usual) */
function SortableCard({ id, collapsed, label, plain, open, wide, spaced, agenda, children }: { id: SectionKey; collapsed: boolean; label: string; plain?: boolean; open?: boolean; wide?: boolean; spaced?: boolean; agenda?: boolean; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  // The wellness check-in (and the other cards with a look of their own): none of a card's padding
  // or look — the box is the card, the grip inside its corner. In Your Agenda's right column, the
  // grip sits in the gutter at its right, clear of the list's own links
  if (plain) return (
    <PlainCard ref={setNodeRef} data-agenda={agenda || undefined} data-key={id}
      // The wellness check-in gets extra room above and below
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1, zIndex: isDragging ? 2 : undefined, ...(spaced ? { margin: '28px 0 0' } : {}) }}>
      {children}
            <DragHandle ref={setActivatorNodeRef} type="button" aria-label={`Move ${label}`} {...attributes} {...listeners}>
        <Icon name="grip" size={18} strokeWidth={2.6} />
      </DragHandle>
    </PlainCard>
  );
  return (
    <WidgetCard ref={setNodeRef} $collapsed={collapsed} $plain={plain} $open={open} $wide={wide} data-agenda={agenda || undefined}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1, zIndex: isDragging ? 2 : undefined }}>
      {children}
            <DragHandle ref={setActivatorNodeRef} type="button" aria-label={`Move ${label}`} {...attributes} {...listeners}>
        <Icon name="grip" size={18} strokeWidth={2.6} />
      </DragHandle>
    </WidgetCard>
  );
}

type DashView = 'tabs' | 'all';
/* v2: List view became everyone's default (2026-12-26), so a choice remembered before it is dropped once */
const DASH_VIEW_KEY = 'dashboard-view-v2';
/** The dashboard's two views, as the icon buttons beside Voice name them */
const DASH_VIEWS: { value: DashView; label: string; icon: 'layout-grid' | 'list' }[] = [{ value: 'all', label: 'All widgets', icon: 'layout-grid' }, { value: 'tabs', label: 'List view', icon: 'list' }];

export function DashboardView() {
  const { isReady, isLoading } = useInitializeData();
  const ff = useEntriesStore(s => s.featureFlags);
  const quoteEntries = useEntriesStore(s => s.decryptedEntries);
  const quoteTopics = useEntriesStore(s => s.allTopics);
  // Quotes of your own (a Quote or Quotes topic, when there is one) take turns with the built-in ones
  const myQuotes = useMemo<Quote[]>(() => {
    const ids = new Set(quoteTopics.filter(t => ['quote', 'quotes'].includes(t.name.toLowerCase())).map(t => t.id));
    if (!ids.size) return [];
    return quoteEntries
      .filter(e => ids.has((e.metadata as Record<string, unknown> | undefined)?._taxonomyId as number))
      .sort((a, b) => a.id - b.id)
      .flatMap(e => parseQuoteText(stripHtml(e.content)) ?? []);
  }, [quoteEntries, quoteTopics]);
  const [storedConfig, saveConfig, configLoaded] = useEncryptedSetting<DashboardConfig>('dashboardConfig', DEFAULT_CONFIG);
  // The page works from the up-to-date config (migratedDashboard), so every save carries its
  // one-time steps too: one made before the migration's own save landed (or after it failed)
  // can't leave a layout that the next load's migration then clears
  const pendingMigration = useMemo(() => (configLoaded ? migratedDashboard(storedConfig) : null), [configLoaded, storedConfig]);
  const config = pendingMigration ?? storedConfig;
  // A change to the dashboard's own setup (layout, folds, switches) that didn't save says so,
  // rather than leaving an unhandled rejection and quietly going back on the next load
  const saveDash = (next: DashboardConfig) => saveConfig(next).catch(err => {
    console.warn('Couldn’t save the dashboard’s setup:', err instanceof Error ? err.message : err);
    showFlash('Couldn’t save that change to your dashboard. Try again.');
  });
  const onPhone = useMediaQuery('(max-width: 768px)');
  // (Hooks: kept above the loading return below, so every render runs the same ones)
  // Tabs (the day's widgets one at a time) or every card laid out. A link's ?view= leads; else what was
  // chosen last in this browser; else tabs, on every screen
  const [viewParams, setViewParams] = useSearchParams();
  const askedView = viewParams.get('view');
  const [savedView, setSavedView] = useState<string | null>(() => { try { return localStorage.getItem(DASH_VIEW_KEY); } catch { return null; } });
  const dashView: DashView = askedView === 'tabs' || askedView === 'all' ? askedView : savedView === 'tabs' || savedView === 'all' ? savedView : 'tabs';
  const chooseDashView = (next: DashView) => {
    setSavedView(next);
    try { localStorage.setItem(DASH_VIEW_KEY, next); } catch { /* storage unavailable */ }
    if (askedView) setViewParams(prev => { const out = new URLSearchParams(prev); out.delete('view'); return out; }, { replace: true });
  };

  const [customizing, setCustomizing] = useState(false);
  // The buttons move into the top bar on phones and tablets
  const compactNav = useMediaQuery(NAV_COMPACT_QUERY);
  const pageRef = useRef<HTMLDivElement>(null);
  // Voice commands: only where the browser can do speech (not Firefox). One
  // tap opens the panel and starts listening (the session lives here so the
  // mic starts inside the tap)
  const voice = useVoiceSession();
  // The assistant takes Voice's place in the header while In-App AI and its chat are on here
  const sam = useAssistantMain();
  const samOn = useAiOnHere() && sam.chatOn;
  const displayName = useUIStore(s => s.displayName) ?? '';
  const { user } = useAuth();
  // Focus sounds is a preview: shown only to the accounts the server lists
  const canFocus = !!user?.previews?.includes('focus');
  const themePreference = useUIStore(s => s.themePreference);
  const setThemePreference = useUIStore(s => s.setThemePreference);
  const changeTheme = (pref: ThemePreference) => {
    if (pref === themePreference) return;
    setThemePreference(pref);
    void settingsApi.upsert('themeMode', pref).catch(() => {});
  };
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeError, setPlaceError] = useState('');
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(id); }, []);
  const medsOn = ff.medicationEnabled !== false;

  /* ── Onboarding: the welcome tour on a new account's first visit, then the
     Getting started checklist (utils/onboarding; the encrypted `onboarding` setting) ── */
  const location = useLocation();
  const routerNavigate = useNavigate();
  const [onboarding, saveOnboarding, onboardingLoaded] = useEncryptedSetting<OnboardingState | null>('onboarding', null);
  const onboardingRef = useRef(onboarding);
  onboardingRef.current = onboarding;
  function markOnboarding(patch: OnboardingState) {
    const cur = onboardingRef.current ?? {};
    if (Object.entries(patch).every(([k, v]) => cur[k as keyof OnboardingState] === v)) return;
    const next = { ...cur, ...patch };
    onboardingRef.current = next;
    void saveOnboarding(next).catch(() => {});
  }
  const [tourOpen, setTourOpen] = useState(false);
  const firstRunDone = useRef(false);
  useEffect(() => {
    if (firstRunDone.current || !isReady || !onboardingLoaded) return;
    firstRunDone.current = true;
    const run = firstRun(onboarding, quoteEntries.length);
    // An account that already had entries skips it quietly
    if (run === 'existing') markOnboarding({ tourDone: true, checklistDismissed: true });
    if (run === 'tour') setTourOpen(true);
  }, [isReady, onboardingLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  // Settings → "Show the welcome tour"
  useEffect(() => {
    if (!onboardingLoaded || !(location.state as { showTour?: boolean } | null)?.showTour) return;
    setTourOpen(true);
    // A replay starts the checklist fresh
    markOnboarding({ checklistDismissed: false, ticked: [] });
    routerNavigate(location.pathname, { replace: true, state: null });
  }, [location.state, onboardingLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeTour = () => { setTourOpen(false); markOnboarding({ tourDone: true }); };
  const setFeatureFlags = useEntriesStore(s => s.setFeatureFlags);
  const { savePrivateSetting } = usePrivateSettings();
  const featureOn = (flag: string) => (flag === 'financeEnabled' || flag === 'reconcileEnabled' ? ff[flag] === true : ff[flag] !== false);
  const setFeature = (flags: string[], on: boolean) => {
    setFeatureFlags({ ...ff, ...Object.fromEntries(flags.map(f => [f, on])) });
    for (const f of flags) void savePrivateSetting(f as PrivateSettingKey, on).catch(() => {});
  };

  const places = config.places ?? NO_PLACES;


  // An older saved dashboard is brought up to date once (see migratedDashboard)
  useEffect(() => {
    if (pendingMigration) void saveConfig(pendingMigration).catch(err => console.warn('Couldn’t bring the saved dashboard up to date:', err instanceof Error ? err.message : err));
  }, [pendingMigration]); // eslint-disable-line react-hooks/exhaustive-deps

  // A passkey is offered only where this browser can open the journal with one.
  // Every hook sits above the early return below: these two once came after
  // it, so the loading render had fewer hooks than the ready one
  const [passkeySupported, setPasskeySupported] = useState(false);
  useEffect(() => { void passkeysAvailable().then(setPasskeySupported); }, []);

  // The daily quote (above the early return, like every hook here)
  const dailyQuote = useDailyQuote(now, myQuotes, isReady);

  // Back from editing an entry opened here (the journal's modal or editor): the same place on the page
  useScrollMemory(pageRef, 'dashboard', !isLoading && isReady && configLoaded);

  // The cities' drag sensors (a hook: above the early return)
  const placeSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (isLoading || !isReady || !configLoaded) return (
    <ContentTemplate><div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}><Spinner size={40} /></div></ContentTemplate>
  );

  // Cards off until switched on (Focus sounds); the rest are on until hidden
  const shown = (k: SectionKey) => (OFF_BY_DEFAULT.includes(k) ? (config.turnedOn ?? []).includes(k) : !(config.hidden ?? []).includes(k));
  const onboardingState = onboarding ?? {};
  // Opened from the Home Screen already, or in Smith (the native app): the Home Screen item isn't needed
  const installed = isNativeApp() || (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true));
  const checklist = gettingStarted({ state: onboardingState, voiceSupported: voice.supported, passkeySupported, installed, mediaOff: ff.entertainmentEnabled === false });
  const toggleChecklist = (key: ChecklistKey) => markOnboarding({ ticked: toggleTicked(onboardingState, key) });
  const checklistAction = (key: ChecklistKey) => {
    // Passkeys are in Settings → Security, the AI in Settings → In-App AI
    if (key === 'name' || key === 'passkey' || key === 'ai') routerNavigate('/settings');
    else if (key === 'city') {
      // Customize view, down to the box where a city is typed
      setCustomizing(true);
      setTimeout(() => {
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Add a city"]');
        const target = input ?? document.querySelector('[aria-label="Customize view"]');
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input?.focus({ preventScroll: true });
      }, 50);
    }
    else if (key === 'entry') {
      // A new entry in the journal
      routerNavigate('/journal', { state: { newEntry: Date.now() } });
    } else if (key === 'health') routerNavigate('/health');
    // Planning opens on Vision, where it starts; the Kitchen on its dashboard
    else if (key === 'planning') routerNavigate('/goals/overview');
    else if (key === 'kitchen') routerNavigate('/kitchen');
    else if (key === 'media') routerNavigate('/media');
    else if (key === 'voice') {
      voice.openAndListen();
      // Up to the voice panel, under the header
      requestAnimationFrame(() => document.querySelector('[aria-label="Voice command"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    else if (key === 'recovery' && !(onboardingState.ticked ?? []).includes('recovery')) markOnboarding({ ticked: toggleTicked(onboardingState, 'recovery') });
  };
  const financeOn = ff.financeEnabled === true;
  // "Good evening, Alex" — the display name, else the username
  const helloName = displayName.trim() || user?.username?.trim() || '';
  const hello = `${helloName ? `${greeting(now)}, ${helloName}` : greeting(now)}.`;
  const { quote, step: stepQuote } = dailyQuote;
  const kitchenOn = true;

  const toggleSection = (k: SectionKey, on: boolean) => {
    if (OFF_BY_DEFAULT.includes(k)) {
      const turnedOn = (config.turnedOn ?? []).filter(x => x !== k);
      void saveDash({ ...config, turnedOn: on ? [...turnedOn, k] : turnedOn });
      return;
    }
    void saveDash({ ...config, hidden: on ? (config.hidden ?? []).filter(x => x !== k) : [...(config.hidden ?? []), k] });
  };
  // The cities, dragged into order by their grips (the first is home)
  const placeIds = places.map((p, i) => `${p.latitude},${p.longitude},${i}`);
  const addPlace = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = placeQuery.trim();
    if (!q) return;
    setPlaceError('');
    try {
      const p = await findPlace(q);
      await saveConfig({ ...config, places: [...places, p].slice(0, MAX_PLACES) });
      setPlaceQuery('');
    } catch (err) {
      setPlaceError(err instanceof Error ? err.message : 'Couldn’t find that place');
    }
  };

  // Phones start with every card folded (their own list of opened cards); wider screens keep `collapsed`
  const openOnPhone = new Set(config.openOnPhone ?? []);
  const collapsed = new Set(onPhone ? COLS.flatMap(c => DEFAULT_LAYOUT[c]).filter(k => !openOnPhone.has(k)) : config.collapsed ?? []);
  const toggleFold = (k: SectionKey) => {
    if (onPhone) {
      void saveDash({ ...config, openOnPhone: openOnPhone.has(k) ? [...openOnPhone].filter(x => x !== k) : [...openOnPhone, k] });
      return;
    }
    const folded = new Set(config.collapsed ?? []);
    void saveDash({ ...config, collapsed: folded.has(k) ? [...folded].filter(x => x !== k) : [...folded, k] });
  };
  // Every draggable card: its name (for the buttons' labels), whether it's on, and what it shows
  const saveShoppingShow = (next: string) => { saveConfig({ ...config, shoppingShow: next }).catch(err => console.warn('Couldn’t save the Shopping list card’s choice:', err instanceof Error ? err.message : 'unknown error')); };
  const widgets: Partial<Record<SectionKey, { label: string; on: boolean; node: ReactNode }>> = {
    quote: {
      label: 'daily quote', on: shown('quote'),
      node: (
        <section aria-label="Daily quote">
          {/* Just the quote — no title row; it keeps clear of the grip and chevron.
              Folded, it's just its title, "Daily quote", like the other folded cards */}
          {collapsed.has('quote') && <div style={{ display: 'flex' }}><h2>Daily quote</h2></div>}
          <QuoteText>{quote.text}</QuoteText>
          {/* The author, and ‹ › in the bottom-right corner (plain arrows, no circles) */}
          <QuoteFoot>
            {quote.author ? <QuoteBy>~ {quote.author}</QuoteBy> : <span />}
            {!collapsed.has('quote') && dailyQuote.count > 1 && (
              <QuoteNav>
                <button type="button" aria-label="Previous quote" onClick={() => stepQuote(-1)}>
                  <Icon name="chevron-left" size={18} strokeWidth={2} />
                </button>
                <button type="button" aria-label="Next quote" onClick={() => stepQuote(1)}>
                  <Icon name="chevron-right" size={18} strokeWidth={2} />
                </button>
              </QuoteNav>
            )}
          </QuoteFoot>
        </section>
      ),
    },
    // World clocks are a full-width strip under the header, not a card
    // The world clocks strip: a card of its own above Your Agenda (the head row), draggable like the others
    clocks: { label: 'world clocks', on: shown('clocks'), node: <WorldClocksStrip places={places} now={now} open={!!config.clocksExpanded} onToggle={() => void saveDash({ ...config, clocksExpanded: !config.clocksExpanded })} /> },
    // The wellness check-in sits full width above Day at a glance, not in the columns
    // One row — Water, Sleep, Mood, each opening its choices across the row — over Your day's bar
    // (the four-cell check-in is the Health dashboard's and the journal's)
    wellness: { label: 'wellness check-in', on: shown('wellness'), node: <WellnessCheckIn title="Wellness Check-in" variant="summary" /> },
    // Next up, Wins and Tasks are no longer cards on the home dashboard (Wins lives in Day at a glance)
    nextUp: { label: 'next up', on: false, node: null },
    // Priorities and Wins: Your Agenda's right column to start (compact there), or anywhere
    // Today's Focus, Wins, Habits, Medications and the Shopping list: the same components as the tab view (organisms/today)
    priorities: { label: 'today’s focus', on: shown('priorities'), node: <TodayWidget icon="target" title="Today’s Focus"><FocusTab /></TodayWidget> },
    wins: { label: 'wins', on: shown('wins'), node: <TodayWidget icon="trophy" title="What went well today?"><WinsTab /></TodayWidget> },
    // The tasks with no day: drawn by Your Agenda (it carries them onto the schedule), placed like a card
    // The tasks with no day are the agenda's No day tab now, not a card
    noDay: { label: 'tasks with no day', on: false, node: null },
    // The agenda (Today's Plan): a card among the others, in its own panel — always on
    glance: {
      label: 'today’s plan', on: true,
      node: <DayGlance financeOn={financeOn} medsOn={medsOn} exerciseOn={ff.exerciseEnabled !== false} />,
    },
    stats: {
      label: 'stats', on: shown('stats'),
      // A widget card like the others: the period picker its title, folded by the card's arrow
      node: <Stats meals={ff.foodEnabled !== false} meds={medsOn} exercise={ff.exerciseEnabled !== false} />,
    },
    tasks: { label: 'tasks', on: false, node: null },
    // Coming up: a widget card again (out of Your Agenda)
    // Coming up is no longer a card: it is the agenda's Coming up tab
    comingUp: { label: 'coming up', on: false, node: null },
    habits: { label: 'habits', on: shown('habits'), node: <TodayWidget icon="repeat" title="Habits" status={false}><HabitsTab /></TodayWidget> },
    // Chips to the pages used most; across both columns to start, or in either column
    shortcuts: { label: 'shortcuts', on: shown('shortcuts'), node: <Shortcuts links={config.shortcuts} onChange={next => void saveConfig({ ...config, shortcuts: next }).catch(() => {})} /> },
    // Exercise schedule and Medications are no longer on the home dashboard (Day at a glance has Meds / Move; the Health dashboard keeps both lists)
    exercise: { label: 'exercise schedule', on: false, node: null },
    quickLog: {
      label: 'quick log',
      // Meal | Exercise | Symptom (the Log a symptom card is its Symptom tab now)
      on: shown('quickLog'),
      // Meal | Exercise | Symptom here: no Medication tab (as-needed doses are taken from the agenda's Meds list)
      node: <QuickLog variant="home" meal={ff.foodEnabled !== false} exercise={ff.exerciseEnabled !== false} medication={false} />,
    },
    recent: { label: 'recent entries', on: shown('recent'), node: <RecentEntries /> },
    time: { label: 'time tracked', on: shown('time'), node: <TimeTracked /> },
    // Focus sounds: a preview, only for the accounts the server names
    focus: { label: 'focus sounds', on: shown('focus') && canFocus, node: <FocusSounds /> },
    // Mantras are no longer on the home dashboard
    mantra: { label: 'mantra', on: false, node: null },
    // The shopping list: a widget card again (out of Your Agenda)
    shopping: { label: 'shopping list', on: shown('shopping'), node: <TodayWidget icon="shopping_cart" title="Lists"><ListsTab show={config.shoppingShow ?? 'latest'} onShow={saveShoppingShow} /></TodayWidget> },
    menu: { label: 'on the menu', on: shown('menu') && kitchenOn, node: <TodayMenu /> },
    // Today's doses, a card a dose (back on the home dashboard, as the tab view's Meds tab shows them)
    meds: { label: 'medications', on: shown('meds') && medsOn, node: <TodayWidget icon="medication" title="Meds"><MedsWidget /></TodayWidget> },
    symptom: { label: 'log a symptom', on: false, node: null },
    // The goals card (Week at a glance) was removed
    progress: { label: 'week at a glance', on: false, node: null },
  };
  const visible = (k: SectionKey) => !!widgets[k]?.on;
  // fullLayout again at render: a card the in-memory order doesn't know yet (a new
  // card, or an order kept across a reload of the code) still shows, in its default place
  const placed = fullLayout(config.layout);
  const shownCards = placed.top.filter(visible);
  // The one widget area: the cards showing, in order, each with its width and column
  const masonry = masonryOf(config, shownCards);
  /** A card was dropped somewhere or its width changed: saved as the cards' order, widths and columns
   *  (cards that aren't showing keep their places at the end, and their own widths and columns) */
  const saveMasonry = (next: Masonry) => {
    const top = [...next.order as SectionKey[], ...placed.top.filter(k => !next.order.includes(k))];
    void saveDash({ ...config, layout: { top }, cardWidths: { ...config.cardWidths, ...next.widths }, cardCols: { ...config.cardCols, ...next.cols } });
  };
  /** One card. `w`: its width (a third, two thirds, full) */
  const card = (k: SectionKey, w = 3) => {
    const wd = widgets[k]!;
    const body = (
      // The clocks as a list of cities in a column (the strip is for a wide row)
      k === 'clocks' && w === 1 ? <WorldClocksList places={places} now={now} open={!!config.clocksExpanded} onToggle={() => void saveDash({ ...config, clocksExpanded: !config.clocksExpanded })} />
      : wd.node);
    // Every card has its panel, title and fold (Priorities and Wins in their compact rows in Your
    // Agenda's column, the wellness check-in with its title row); only the clocks strip and Stats keep their own look
    const plain = k === 'glance' || (k === 'clocks' && w !== 1);
    // Those keep their own look: moved by their grip, never folded here
    if (plain) return <SortableCard key={k} id={k} collapsed={false} label={wd.label} plain>{body}</SortableCard>;
    return (
      <SortableCard key={k} id={k} collapsed={collapsed.has(k)} label={wd.label} open={k !== 'quote' || collapsed.has(k)}
        wide>
        {body}
        <FoldBtn type="button" $collapsed={collapsed.has(k)} aria-expanded={!collapsed.has(k)}
          aria-label={collapsed.has(k) ? `Show ${wd.label}` : `Fold ${wd.label}`} onClick={() => toggleFold(k)}>
          <Icon name="chevron-down" size={18} strokeWidth={1.8} />
        </FoldBtn>
      </SortableCard>
    );
  };

  // Every card in the one widget area (masonry: no rows or sections)
  const widgetColumns = <DashboardMasonry masonry={masonry} render={(k, w) => card(k as SectionKey, w)}
    label={k => widgets[k as SectionKey]?.label ?? 'card'} onChange={saveMasonry} />;


  const voiceBtnLabel = voice.open ? 'Close voice commands' : 'Voice commands';

  // All widgets | List view: one control of two joined halves, like tabs
  const viewSwitch = (
    <ViewSeg role="group" aria-label="Show the dashboard as" $bare={compactNav}>
      {DASH_VIEWS.map(v => (
        <button key={v.value} type="button" aria-pressed={dashView === v.value} aria-label={v.label} title={v.label} onClick={() => chooseDashView(v.value)}>
          <Icon name={v.icon} size={19} strokeWidth={1.7} aria-hidden="true" />
        </button>
      ))}
    </ViewSeg>
  );

  return (
    <ContentTemplate>
      <Page ref={pageRef}>
        <Inner>
          <Head>
            <DateBlock $below={!compactNav}>
              {/* The assistant's chat on: its orb beside the greeting */}
              {samOn ? (
                <SamGreeting>
                  <HelloDate>{now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</HelloDate>
                  <Hello>{hello}</Hello>
                </SamGreeting>
              ) : (<>
                <HelloDate>{now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</HelloDate>
                <Hello>{hello}</Hello>
              </>)}
            </DateBlock>
            {compactNav ? (
              <TopBarAction>
                {/* (The assistant, while its chat is on, is already in the top bar: no mic beside it) */}
                {voice.supported && !samOn && (
                  <BarBtn type="button" $on={voice.open} aria-label={voiceBtnLabel} title="Voice" aria-expanded={voice.open}
                    onClick={() => (voice.open ? voice.close() : voice.openAndListen())}>
                    <MaterialIcon $size={22} aria-hidden="true">mic</MaterialIcon>
                  </BarBtn>
                )}
                {viewSwitch}
                <BarBtn type="button" $on={customizing} aria-label="Theme and layout" title="Theme and layout"
                  aria-expanded={customizing} onClick={() => setCustomizing(o => !o)}>
                  <MaterialIcon $size={22} aria-hidden="true">tune</MaterialIcon>
                </BarBtn>
              </TopBarAction>
            ) : (
              <HeadActions>
                {/* (While the assistant's chat is on it is beside the greeting, in Voice's place) */}
                {!samOn && voice.supported && (
                  <VoiceBtn type="button" $on={voice.open} aria-expanded={voice.open} onClick={() => (voice.open ? voice.close() : voice.openAndListen())}>
                    <MaterialIcon $size={20} aria-hidden="true">mic</MaterialIcon>Voice
                  </VoiceBtn>
                )}
                {/* All widgets | List view (one widget at a time, in tabs): one joined control beside Voice */}
                {viewSwitch}
                <ViewBtn type="button" $on={customizing} aria-label="Theme and layout" title="Theme and layout"
                  aria-expanded={customizing} onClick={() => setCustomizing(o => !o)}>
                  <MaterialIcon $size={22} aria-hidden="true">tune</MaterialIcon>
                </ViewBtn>
                {/* The reminders bell, in line with Voice and the sliders (other pages: the top-right corner) */}
                <ErrorBoundary fallback="none">
                  <NotificationBell variant="corner" trigger={({ count, ...p }) => (
                    <ViewBtn type="button" $on={p['aria-expanded']} title="Reminders" style={{ position: 'relative' }} {...p}>
                      <MaterialIcon $size={22} aria-hidden="true">notifications</MaterialIcon>
                      {count > 0 && <BellDot aria-hidden="true" $at={1} />}
                    </ViewBtn>
                  )} />
                </ErrorBoundary>
              </HeadActions>
            )}
          </Head>
          {/* Where the photo's solid part ends when the Quick entry is off */}

          {voice.open && <VoiceCommand session={voice} />}
          {tourOpen && (
            <OnboardingTour onClose={closeTour} themePreference={themePreference} onTheme={changeTheme}
              isOn={featureOn} onFeature={setFeature} />
          )}

          {customizing && (
            <Customize aria-label="Theme and layout">
              <CustomizeHead>
                <h3>Customize dashboard</h3>
                <OutlineBtn type="button" onClick={() => setCustomizing(false)}>Done</OutlineBtn>
              </CustomizeHead>
              {/* Theme: its name at the left, Light | Dark | Auto at the right, a hairline under the row */}
              <ThemeRow>
                <span id="customize-theme">Theme</span>
                <ThemeSwitch role="group" aria-labelledby="customize-theme">
                  {(['light', 'dark', 'auto'] as const).map(m => (
                    <ThemeOpt key={m} type="button" $on={themePreference === m} aria-pressed={themePreference === m} onClick={() => changeTheme(m)}
                      title={m === 'auto' ? 'Light from 7 AM, dark from 7 PM' : undefined}>
                      <MaterialIcon $size={16} aria-hidden="true">{THEME_ICON[m]}</MaterialIcon>
                      {m === 'light' ? 'Light' : m === 'dark' ? 'Dark' : 'Auto'}
                    </ThemeOpt>
                  ))}
                </ThemeSwitch>
              </ThemeRow>
              <h3 className="sub">Show on this page</h3>
              <ToggleGrid>
                {SECTIONS.filter(s => s.key !== 'focus' || canFocus).map(s => <label key={s.key}>{s.label}<Toggle look="soft" checked={shown(s.key)} aria-label={s.label} onChange={v => toggleSection(s.key, v)} /></label>)}
              </ToggleGrid>
              <PanelRule />
              <h3>World clocks &amp; weather</h3>
              <p>Choose your locations and arrange their display order.</p>
              {places.length === 0 && <Muted style={{ marginTop: 0 }}>Add your city for the weather, then up to seven more for world clocks.</Muted>}
              <DndContext sensors={placeSensors} collisionDetection={closestCenter}
                onDragEnd={({ active, over }) => {
                  if (!over || active.id === over.id) return;
                  const from = placeIds.indexOf(String(active.id)), to = placeIds.indexOf(String(over.id));
                  if (from < 0 || to < 0) return;
                  void saveDash({ ...config, places: arrayMove(places, from, to) });
                }}>
                <SortableContext items={placeIds} strategy={verticalListSortingStrategy}>
                  {places.map((p, i) => (
                    <SortablePlace key={placeIds[i]} id={placeIds[i]} place={p} home={i === 0}
                      onRemove={() => void saveDash({ ...config, places: places.filter((_, j) => j !== i) })} />
                  ))}
                </SortableContext>
              </DndContext>
              {places.length < MAX_PLACES && (
                <AddPlace onSubmit={e => void addPlace(e)}>
                  <label>
                    <MaterialIcon $size={20} aria-hidden="true">search</MaterialIcon>
                    <input value={placeQuery} onChange={e => setPlaceQuery(e.target.value)} placeholder="Search for a city" aria-label="Search for a city" />
                  </label>
                  <PillButton type="submit" disabled={!placeQuery.trim()}>Add city</PillButton>
                </AddPlace>
              )}
              {placeError && <Muted style={{ color: 'var(--color-danger)' }}>{placeError}</Muted>}
              <PrivacyNote>
                <MaterialIcon $size={16} aria-hidden="true">lock</MaterialIcon>
                <span>Your city list is encrypted. Only coordinates are shared with Open-Meteo for weather information.</span>
              </PrivacyNote>
            </Customize>
          )}

          {/* (No Quick entry on the dashboard any more: New in the sidebar, and the journal's own New entry) */}

          {/* Getting started: under the greeting, on every screen size */}
          {showChecklist(onboarding) && (
            <GettingStarted items={checklist} onAction={checklistAction} onToggle={toggleChecklist} onDismiss={() => markOnboarding({ checklistDismissed: true })} />
          )}

          {/* The day's widgets a tab at a time, or every card laid out: the same widgets either way */}
          {dashView === 'tabs' ? (
            <MasonryZone>
              <TodayPanel financeOn={financeOn} medsOn={medsOn} exerciseOn={ff.exerciseEnabled !== false}
                shoppingShow={config.shoppingShow ?? 'latest'} onShoppingShow={saveShoppingShow} />
            </MasonryZone>
          ) : (
            /* Every card — Today's Plan too — in one widget area, like masonry */
            <MasonryZone>{widgetColumns}</MasonryZone>
          )}






        </Inner>
      </Page>
    </ContentTemplate>
  );
}

const NO_PLACES: Place[] = [];
