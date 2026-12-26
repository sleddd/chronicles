import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme, darkTheme } from '@shared/theme/tokens';
import { useUIStore } from './stores/uiStore.js';
import { GlobalStyle } from './styles/GlobalStyle.js';
import { AuthProvider, useAuth } from './contexts/AuthContext.js';
import { flushDrafts } from './services/drafts.js';
import { useIdleSignOut } from './hooks/useIdleSignOut.js';
import { onSessionEnded } from './services/api.js';
import { EncryptionProvider, useEncryption } from './contexts/EncryptionContext.js';
import { ProtectedRoute } from './components/organisms/ProtectedRoute.js';
import { RekeyOverlay } from './components/organisms/RekeyOverlay.js';
import { usePublicShelfSync } from './hooks/usePublicShelfSync.js';
import { useCalendarSync } from './hooks/useCalendarSync.js';
import { useAppleHealthSync } from './hooks/useAppleHealthSync.js';
import { useEntrySync } from './hooks/useEntrySync.js';
import { LoginView } from './views/LoginView.js';
import { NoticeBanner } from './components/organisms/NoticeBanner.js';
import { AppDeletionsNotice } from './components/organisms/AppDeletionsNotice.js';
import { ErrorBoundary } from './components/atoms/ErrorBoundary.js';
import { JournalView } from './views/JournalView.js';
import { useHabitStore } from './stores/habitStore.js';
import { RecipeFromIngredientsButton } from './components/organisms/AiRecipeFromIngredients.js';
import { DashboardView } from './views/DashboardView.js';
import { useAiChatEnabled } from './hooks/useAiReady.js';
import { FlashNotice } from './components/organisms/FlashNotice.js';
import { UpdatePrompt } from './components/organisms/UpdatePrompt.js';
import { pageTitleFor } from './utils/pageTitle.js';
import { IdleWarning } from './components/organisms/IdleWarning.js';
import { KITCHEN_TITLE, MealsTabBar } from './components/molecules/MealsTabBar.js';
import { RECIPE_COLUMNS, recipeNote } from './components/organisms/kitchenTables.js';
import { autoThemeFor, PAGE_COLOR } from './utils/autoTheme.js';
import { DEFAULT_ACCENT_COLOR, accentFor, vivid } from './styles/accent.js';
import { useEncryptedSetting } from './hooks/useEncryptedSetting.js';
import { resolveWallpaper, customWallpaperFrom, type WallpaperSetting } from './utils/wallpapers.js';
import { pinImageKeys } from './services/imageStorage.js';
import { useWallpaperCopy } from './hooks/useWallpaperCopy.js';
import { storedImageKeys } from './utils/storedImage.js';
import { areaImageKeys, parseGoalCategories, EMPTY_GOAL_CATEGORIES, type GoalCategoryConfig } from './utils/goalCategories.js';
import { useTimeStore } from './stores/timeStore.js';
import { RunningTimer } from './components/organisms/RunningTimer.js';
import { NotificationBell } from './components/organisms/NotificationBell.js';
import { NativeAppBridge } from './components/organisms/NativeAppBridge.js';
import { isNativeApp } from './services/nativeBridge.js';
import { remindersAvailable } from './services/nativeFeatures.js';
import { useNativeReminderSync } from './hooks/useNativeReminderSync.js';

/* The public home page is its own chunk, loaded only in a browser tab: the
   installed app (display-mode: standalone) goes straight to the dashboard and
   never downloads it, and the service worker doesn't precache it */
const LandingView = lazy(() => import('./views/LandingView.js').then(m => ({ default: m.LandingView })));

/* Every page but the dashboard, the journal and sign-in is a chunk of its own,
   loaded the first time it is opened (the service worker precaches them all, so
   an installed app has them offline). One script for the whole app meant every
   visitor — to the landing page, the sign-in page, a public shelf — downloaded
   Settings, Finance, Planning, the reports and the chat before anything showed.
   A chunk that fails to load reloads the page once (vite:preloadError, main.tsx) */
const BugReportView = lazy(() => import('./views/BugReportView.js').then(m => ({ default: m.BugReportView })));
const NotFoundView = lazy(() => import('./views/NotFoundView.js').then(m => ({ default: m.NotFoundView })));
const MedHistoryView = lazy(() => import('./views/MedHistoryView.js').then(m => ({ default: m.MedHistoryView })));
const MediaView = lazy(() => import('./views/MediaView.js').then(m => ({ default: m.MediaView })));
const PublicShelfView = lazy(() => import('./views/PublicShelfView.js').then(m => ({ default: m.PublicShelfView })));
const RegisterView = lazy(() => import('./views/RegisterView.js').then(m => ({ default: m.RegisterView })));
const HealthPrivacyView = lazy(() => import('./views/HealthPrivacyView.js').then(m => ({ default: m.HealthPrivacyView })));
const TermsView = lazy(() => import('./views/TermsView.js').then(m => ({ default: m.TermsView })));
const LicenseView = lazy(() => import('./views/LicenseView.js').then(m => ({ default: m.LicenseView })));
const RecoverView = lazy(() => import('./views/RecoverView.js').then(m => ({ default: m.RecoverView })));
const SettingsView = lazy(() => import('./views/SettingsView.js').then(m => ({ default: m.SettingsView })));
const SharedEntryView = lazy(() => import('./views/SharedEntryView.js').then(m => ({ default: m.SharedEntryView })));
const TopicsView = lazy(() => import('./views/TopicsView.js').then(m => ({ default: m.TopicsView })));
const TopicDetailView = lazy(() => import('./views/TopicDetailView.js').then(m => ({ default: m.TopicDetailView })));
const CalendarView = lazy(() => import('./views/CalendarView.js').then(m => ({ default: m.CalendarView })));
const GoalsView = lazy(() => import('./views/GoalsView.js').then(m => ({ default: m.GoalsView })));
const FinanceBudgetView = lazy(() => import('./views/FinanceBudgetView.js').then(m => ({ default: m.FinanceBudgetView })));
const FinanceGoalsView = lazy(() => import('./views/FinanceGoalsView.js').then(m => ({ default: m.FinanceGoalsView })));
const FinanceSavingsView = lazy(() => import('./views/FinanceSavingsView.js').then(m => ({ default: m.FinanceSavingsView })));
const FinanceDebtsView = lazy(() => import('./views/FinanceDebtsView.js').then(m => ({ default: m.FinanceDebtsView })));
const FinanceReportsView = lazy(() => import('./views/FinanceReportsView.js').then(m => ({ default: m.FinanceReportsView })));
const PlannerFilterView = lazy(() => import('./views/PlannerFilterView.js').then(m => ({ default: m.PlannerFilterView })));
const PlanRoadmapView = lazy(() => import('./views/PlanRoadmapView.js').then(m => ({ default: m.PlanRoadmapView })));
const PlanningOverviewView = lazy(() => import('./views/PlanningOverviewView.js').then(m => ({ default: m.PlanningOverviewView })));
const PlannerView = lazy(() => import('./views/PlannerView.js').then(m => ({ default: m.PlannerView })));
const HabitsView = lazy(() => import('./views/HabitsView.js').then(m => ({ default: m.HabitsView })));
const TopicEntriesView = lazy(() => import('./views/TopicEntriesView.js').then(m => ({ default: m.TopicEntriesView })));
const HealthView = lazy(() => import('./views/HealthView.js').then(m => ({ default: m.HealthView })));
const TrainingView = lazy(() => import('./views/TrainingView.js').then(m => ({ default: m.TrainingView })));
const ExerciseHistoryView = lazy(() => import('./views/ExerciseHistoryView.js').then(m => ({ default: m.ExerciseHistoryView })));
const SymptomHistoryView = lazy(() => import('./views/SymptomHistoryView.js').then(m => ({ default: m.SymptomHistoryView })));
const ExerciseScheduleView = lazy(() => import('./views/ExerciseScheduleView.js').then(m => ({ default: m.ExerciseScheduleView })));
const HealthDashboardView = lazy(() => import('./views/HealthDashboardView.js').then(m => ({ default: m.HealthDashboardView })));
const MealsLogView = lazy(() => import('./views/MealsLogView.js').then(m => ({ default: m.MealsLogView })));
const KitchenDashboardView = lazy(() => import('./views/KitchenDashboardView.js').then(m => ({ default: m.KitchenDashboardView })));
const DoctorReportView = lazy(() => import('./views/DoctorReportView.js').then(m => ({ default: m.DoctorReportView })));
const HealthReportingView = lazy(() => import('./views/HealthReportingView.js').then(m => ({ default: m.HealthReportingView })));
const AppleHealthView = lazy(() => import('./views/AppleHealthView.js').then(m => ({ default: m.AppleHealthView })));
const MoreView = lazy(() => import('./views/MoreView.js').then(m => ({ default: m.MoreView })));
const MenuView = lazy(() => import('./views/MenuView.js').then(m => ({ default: m.MenuView })));
const ShoppingListsView = lazy(() => import('./views/ShoppingListsView.js').then(m => ({ default: m.ShoppingListsView })));
const AiChat = lazy(() => import('./components/organisms/AiChat.js').then(m => ({ default: m.AiChat })));
const LettersView = lazy(() => import('./views/LettersView.js').then(m => ({ default: m.LettersView })));
const AssistantView = lazy(() => import('./views/AssistantView.js').then(m => ({ default: m.AssistantView })));
const AssistantSync = lazy(() => import('./components/organisms/AssistantSync.js').then(m => ({ default: m.AssistantSync })));

/** The installed web app (display-mode: standalone), or Smith, the native app */
function isInstalledApp(): boolean {
  if (isNativeApp()) return true;
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
}

/** Tells the key holder which page shows: a keyless page (services/keyHandoff.ts) waits to ask other tabs for the key */
/** Entries written on another device or by the Chronicles AI app reach the open tab */
function EntrySync() {
  useEntrySync();
  return null;
}

function KeylessPageWatch() {
  const { pathname } = useLocation();
  const { notePage } = useEncryption();
  useEffect(() => { notePage(pathname); }, [pathname, notePage]);
  return null;
}

/** Each page names itself in the browser tab ("Health · Chronicles") */
function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    const title = pageTitleFor(pathname);
    if (title) document.title = title;
  }, [pathname]);
  return null;
}

function HomeRoute() {
  if (isInstalledApp()) return <Navigate to="/dashboard" replace />;
  return <Suspense fallback={null}><LandingView /></Suspense>;
}

/* ── Design token CSS variable sets ─────────────────────────────────────────
   Chronicles design tokens. Both themes use Canvas, Workspace, and Recessed
   surface roles. Canvas is cool off-white in light and uses the widget tone in dark.

   Legacy aliases (--paper*, --ink*, --rule*, --btn-*, --accent-fill*) are kept
   pointing at the DS values so the ~147 existing components recolor without
   per-component edits. New/restructured components should reference the DS
   names (--bg-*, --text-*, --border-*, --color-accent*) directly.
   ─────────────────────────────────────────────────────────────────────────── */

const LIGHT_CSS_VARS: Record<string, string> = {
  /* Light theme colours from the user's palette (2026-12-06 — a cool blue-grey; it replaces the
     warm cream of 2026-11-26): page #edf2f7, rail #e3eaf1, cards #fcfdff, tiles #eaf0f6,
     the chosen item #e3eaf1, borders #d6dfe8, ink #263648 (the mockup's accent is #367f82; the
     accent itself stays the person's own choice). The steps between them (hover #f3f6fa,
     hairlines #dee5ec, body #4f5f72, labels and hints #5b6b7d, control outlines #788797)
     are worked out from those. */
  /* The three global surface roles (light): every page's ground is one of them.
     Canvas — topics, the journal editor, the roadmap, tables, media.
     Workspace — the dashboards, widget-based views and secondary panes (the page's default).
     Recessed — navigation, nested controls and inactive surfaces. */
  '--surface-canvas':    '#fafcfe',  /* a white with a touch of the palette's blue: pure #ffffff read warm beside the cool Workspace and rail (the user's call, 2026-12-06) */
  '--surface-workspace': '#f5f7fa',
  '--surface-recessed':  '#eef2f6',
  /* DS semantic surfaces */
  '--bg-app':            '#f5f7fa',  /* = workspace; a canvas page sets it to canvas for everything inside (ContentTemplate surface="canvas") */
  '--bg-surface':        '#fcfdff',
  '--bg-panel':          '#fcfdff', /* report panels (Health → Reports) */
  '--border-control':    '#788797', /* outlined controls: filter pills, switches, search boxes, month pills */
  '--bg-menu':           '#fcfdff', /* floating drop-down menus (⋯ menus, pickers, type-aheads) */
  '--bg-dash-panel':     '#fcfdff', /* the widget panels on the dashboards other than home (Health, Kitchen, Planning's Vision): no fill, just their edge */
  '--bg-elevated':       '#fcfdff',
  '--bg-sunken':         '#eef2f6',  /* = recessed (nested controls: filled inputs) */
  '--bg-hover':          '#f3f6fa',
  '--bg-active':         '#e3eaf1',
  '--bg-tab-active':     '#e3eaf1',  /* the chosen sub-tab / segmented option — lighter than --bg-active so its text reads */
  '--bg-inverse':        '#1b1d26',
  /* DS text */
  '--text-primary':      '#263648',
  '--text-secondary':    '#263648',
  '--text-tertiary':     '#33455a',
  '--text-disabled':     '#7e8b9a',
  '--text-tab':          '#3d4d61',  /* inactive section tabs */
  '--text-meta':         '#5b6b7d',  /* list-row topic + date: recede behind the entry */
  '--text-muted':        '#5b6b7d',  /* card subtitles, chevrons, + icons */
  '--text-placeholder':  '#5b6b7d',
  '--control-border':    '#788797',  /* unticked round checks */
  '--border-card':       '#d6dfe8',  /* card outlines + their inner rules/boxes */
  '--bg-row-hover':      '#f3f6fa',  /* a row lifting inside a card on hover */
  '--text-soft':         '#4f5f72',  /* toolbar text buttons, chevrons */
  '--text-faint':        '#a4afbc',  /* quiet + marks in empty slots */
  '--bg-tile':           '#f4f6f9',  /* a filled tile inside a widget or on the canvas: a lighter grey (the user's call, 2026-12-26; #eef1f5 before) */
  '--bg-lane':           '#eef1f5',  /* planning board swim lanes */
  '--bg-lane-over':      '#dde5ee',  /* a lane while a card is dragged over it: the lane's own colour (#eaf0f6) a step deeper */
  '--bg-lane-card':      '#fcfdff',  /* cards sitting in a lane */
  '--bg-today-col':      '#e8eef4',  /* today's column band */
  '--border-pop':        '#d6dfe8',  /* floating menus' outline */
  '--border-dashed':     '#c9d3de',  /* dashed outline of an empty slot on hover */
  '--text-hint':         '#5b6b7d',  /* placeholders in borderless fields, shared forms, and search */
  '--text-inverse':      '#ffffff',
  /* DS borders — hairlines only */
  '--border-subtle':     '#dee5ec',
  '--border-faint':      '#f3f6fa', /* the lightest hairline (topic picker) */
  '--border-pill':       '#788797',  /* pills, ± buttons, round controls (light only) */
  '--focus-ring':        '#7e8b9a',  /* keyboard focus: a neutral grey ring, never the accent (3.4:1) */
  '--progress-track':    '#e3eaf1',  /* empty part of a progress rule or roadmap bar: the agenda's tile colour, never yellow */
  '--bg-control':        'transparent',  /* pills, chips, the topic picker, ± buttons: outlines only — never a fill */
  '--bg-tracker':        '#fcfdff',  /* the wellness four-square card (light only) */
  '--border-default':    '#c9d3de',
  '--border-strong':     '#bfcad6',
  '--border-field':      '#c3cdd8',  /* faint outline on styled-form boxes + nutrition panel */
  /* Nav rail — its own toned panel: darker logo cell, active item lifted */
  '--bg-rail':           '#eef2f6',  /* = recessed */
  /* The open section's row: a light step from the rail toward the tile
     colour, worked out from the rail's own colour — never a fixed grey */
  '--bg-rail-logo':      'color-mix(in srgb, var(--bg-rail) 30%, #eef1f5)', /* a lighter shade of the tile colour (#eaf0f6): about #edf1f6 */
  '--bg-rail-active':    'var(--bg-rail-logo)', /* the current page's row: the same light shade as an open section's row */
  /* Chart series — muted, same chroma as the accent presets */
  '--chart-blue':        '#4f8fd1',
  '--chart-violet':      '#8a6fd1',
  '--chart-amber':       '#c98f3e',
  '--chart-green':       '#4f9e74',
  '--chart-ghost':       '#c7d0da',  /* the pale comparison line on report charts */
  /* Mood faces, very low → great (wellness check-in) */
  '--mood-1': '#cf6a62', '--mood-2': '#d48a63', '--mood-3': '#c49a45', '--mood-4': '#5c9e78', '--mood-5': '#3f9a8c',
  /* Status */
  '--color-success':     '#2f9e6b',  '--color-success-subtle': '#e2f4eb',
  '--color-warning':     '#d8941f',  '--color-warning-subtle': '#fbefd7',
  '--color-danger':      '#c23b33',  '--color-danger-subtle':  '#fae4e2',
  '--color-info':        '#2f7fd8',  '--color-info-subtle':    '#e1eefb',

  /* DS neutral grays for light theme */
  '--neutral-300': '#d6dfe8',
  '--neutral-700': '#a4afbc',

  /* ── Legacy aliases → DS values ── */
  '--paper':             '#f5f7fa',
  '--paper-deep':        '#eef1f5',
  '--paper-surface':     '#fcfdff',
  '--paper-well':        '#eef1f5',
  '--paper-hover':       '#f3f6fa',
  '--ink':               '#263648',
  '--ink-2':             '#263648',
  '--ink-3':             '#3d4d61',
  '--ink-4':             '#5b6b7d',
  '--rule':              '#d6dfe8',
  '--rule-2':            '#d6dfe8',
  '--btn-primary':       '#263648',
  '--btn-primary-ink':   '#ffffff',
  '--btn-primary-hover': '#33455a',
  '--accent-fill':       '#263648',
  '--accent-fill-ink':   '#ffffff',
  '--danger':            '#d8483f',
  '--success':           '#2f9e6b',
  '--warning':           '#d8941f',
  '--info':              '#2f7fd8',
  /* Panels are flat — no resting shadow. Overlays use --shadow-lg/xl below. */
  '--shadow-1':          'none',
  '--shadow-2':          '0 1px 2px rgba(20,20,30,0.04)',
  '--shadow-3':          '0 6px 24px rgba(20,20,30,0.12)',
  '--shadow-lg':         '0 8px 28px rgba(20,20,30,0.14)',
  '--shadow-xl':         '0 16px 48px rgba(20,20,30,0.18)',
  /* Dashboard cards' soft shadow: even on every side, never offset to one corner */
  /* …with a light edge drawn round it (a 1px ring in the card-edge colour): on
     the cream page a card set off by its shadow alone had no edge to speak of */
  '--edge-card':         'rgba(38, 54, 72, 0.12)', /* a card's edge: see-through, so it reads darker than whatever is behind (on the page ≈ #d6dfe8, the palette's border) */
  '--edge-card-firm':    '#c3cdd8', /* the finance cards' edge: one solid colour all round, firm enough to show where a card sits on the photo */
  '--shadow-soft':       '0 2px 8px rgba(38, 54, 72, 0.05)', /* the very slight shadow under widgets (light) */
  '--shadow-card':       '0 0 0 1px var(--edge-card), var(--shadow-soft)', /* the card's edge and a very slight warm shadow */
};

const DARK_CSS_VARS: Record<string, string> = {
  /* Dark palette — the user's scale (2026-12-06, the final one: one neutral base stepped evenly,
     so every surface shares an undertone): navigation #111317 (−2), workspace #131519 (the base),
     widgets / canvas #181a1e (+5), nested surfaces #1d1f23 (+10), hover #222428 (+15), dividers
     #27292d (+20). Worked out on the same scale: borders #2c2e33, strong border #3a3c42; inputs
     sit on the base. Text and status colours are unchanged. */
  '--surface-canvas':    '#181a1e',
  '--surface-workspace': '#131519',
  '--surface-recessed':  '#111317',
  '--bg-app':            '#131519',
  '--bg-surface':        '#181a1e',
  '--bg-panel':          '#181a1e', /* cards and panels (widgets): the colour the user chose. Do not retint */
  '--bg-dash-panel':     '#181a1e', /* = --bg-panel in dark */
  '--border-control':    '#27292d', /* outlined controls (filter pills, switches, search boxes, the ⋯ button): a faint outline, the divider colour */
  '--bg-menu':           '#1d1f23', /* floating menus: the secondary surface (the tiles have their own colour) */
  '--bg-elevated':       '#1d1f23',
  '--bg-sunken':         '#131519',
  '--bg-hover':          '#222428',
  '--bg-active':         '#222428', /* chosen toggles: one solid colour (the user's value), never a see-through veil */
  '--bg-tab-active':     '#222428',
  '--bg-inverse':        '#e6e9ed',
  '--text-primary':      '#e6e9ed',
  '--text-secondary':    '#cdd2d9',
  '--text-tertiary':     '#aab2bc',
  '--text-disabled':     '#949eaa',
  '--text-tab':          '#aab2bc',  /* inactive section tabs — a step under tertiary */
  '--text-meta':         '#aab2bc',  /* list-row topic + date: recede behind the entry */
  '--text-muted':        '#949eaa',  /* card subtitles, chevrons, + icons (5.2:1 on cards) */
  '--text-placeholder':  '#8f99a6',  /* 4.7:1 on cards, a touch dimmer than muted text */
  '--control-border':    '#6b7684',  /* unticked round checks (3.5:1) */
  '--border-card':       '#2c2e33',  /* card outlines + their inner rules/boxes */
  '--bg-row-hover':      '#222428',  /* a row lifting inside a card on hover */
  '--text-soft':         '#aab2bc',  /* toolbar text buttons, chevrons */
  '--text-faint':        '#4b4f59',  /* quiet + marks in empty slots */
  '--bg-tile':           '#1d1f23',  /* a filled tile on the canvas (menu meals) */
  '--bg-lane':           '#111317',  /* planning board swim lanes */
  '--bg-lane-over':      '#1d1f23',  /* a lane while a card is dragged over it */
  '--bg-lane-card':      '#181a1e',  /* cards sitting in a lane */
  '--bg-today-col':      '#1d1f23',  /* today's column band */
  '--border-pop':        '#2c2e33',  /* floating menus' outline */
  '--border-dashed':     '#3a3c42',  /* dashed outline of an empty slot on hover */
  '--text-hint':         '#8f99a6',  /* placeholders in big borderless fields (4.7:1) */
  '--text-inverse':      '#131519',
  '--border-subtle':     '#27292d',
  '--border-faint':      '#27292d', /* same as --border-subtle in dark */
  '--border-default':    '#2c2e33',
  /* Light-only tokens: empty = unset, so components use their own dark values */
  '--border-pill':       '',
  '--focus-ring':        '#949eaa',  /* keyboard focus: a neutral grey ring, never the accent (5.2:1) */
  '--progress-track':    '',
  '--bg-control':        '',
  '--bg-tracker':        '',
  '--border-strong':     '#3a3c42',
  '--border-field':      '#2c2e33',  /* faint outline on styled-form boxes + nutrition panel */
  /* Nav rail — one strip a shade darker than the page with the logo in it (no darker cell); the active
     item is its white icon and name, a thin accent bar and a slightly darker row, never a lifted block */
  '--bg-rail':           '#111317',
  /* The current page's row and an open section's row: a little darker than the rail
     (the user's call), worked out from the rail's own colour */
  '--bg-rail-logo':      'color-mix(in srgb, var(--bg-rail) 82%, #000)',
  '--bg-rail-active':    'var(--bg-rail-logo)',
  /* Chart series — brightened a notch for the slate canvas */
  '--chart-blue':        '#6aa6e6',
  '--chart-violet':      '#a68cf0',
  '--chart-amber':       '#e0ae68',
  '--chart-green':       '#6cc093',
  '--chart-ghost':       '#5f6b7a',
  '--mood-1': '#ea8a83', '--mood-2': '#eba584', '--mood-3': '#e0b468', '--mood-4': '#7cc49a', '--mood-5': '#6cc4b4',
  '--color-success':     '#2f9e6b',  '--color-success-subtle': '#1c3a2c',
  '--color-warning':     '#d5b16e',  '--color-warning-subtle': '#3a3222',
  '--color-danger':      '#d48181',  '--color-danger-subtle':  '#3a2426',
  '--color-info':        '#86a9ce',  '--color-info-subtle':    '#1f2c3a',

  /* DS neutral grays for dark theme */
  '--neutral-300': '#3a3c42',
  '--neutral-700': '#aab2bc',

  /* ── Legacy aliases → DS values ── */
  '--paper':             '#131519',
  '--paper-deep':        '#111317',
  '--paper-surface':     '#181a1e',
  '--paper-well':        '#1d1f23',
  '--paper-hover':       '#222428',
  '--ink':               '#e6e9ed',
  '--ink-2':             '#cdd2d9',
  '--ink-3':             '#aab2bc',
  '--ink-4':             '#949eaa',
  '--rule':              '#27292d',
  '--rule-2':            '#27292d',
  '--btn-primary':       '#e6e9ed',
  '--btn-primary-ink':   '#131519',
  '--btn-primary-hover': '#cdd2d9',
  '--accent-fill':       '#e6e9ed',
  '--accent-fill-ink':   '#131519',
  '--danger':            '#d48181',
  '--success':           '#2f9e6b',
  '--warning':           '#d5b16e',
  '--info':              '#86a9ce',
  '--shadow-1':          'none',
  '--shadow-2':          '0 1px 2px rgba(0,0,0,0.4)',
  '--shadow-3':          '0 8px 24px rgba(0,0,0,0.5)',
  '--shadow-lg':         '0 8px 28px rgba(0,0,0,0.55)',
  '--shadow-xl':         '0 16px 48px rgba(0,0,0,0.6)',
  /* Dashboard cards' soft shadow: even on every side, never offset to one corner */
  '--shadow-card':       '0 0 34px rgba(0, 0, 0, 0.15)',
};

/* Structural tokens that never change with theme or accent.
   Radii are the DS "sharp/squared" scale; fonts are Work Sans + Open Sans. */
const STATIC_CSS_VARS: Record<string, string> = {
  /* Legacy spacing tokens (--s-*) */
  '--r-sm':  '0',
  '--r-md':  '1px',
  '--r-lg':  '6px',
  '--r-xl':  '6px',
  '--r-full':'999px',
  '--s-1':   '4px',
  '--s-2':   '8px',
  '--s-3':   '12px',
  '--s-4':   '16px',
  '--s-5':   '20px',
  '--s-6':   '24px',
  '--s-7':   '32px',
  '--s-8':   '48px',
  '--s-9':   '64px',
  '--s-10':  '96px',

  /* Design system spacing tokens (--space-*) */
  '--space-1': '4px',
  '--space-2': '8px',
  '--space-3': '12px',
  '--space-4': '16px',
  '--space-5': '20px',
  '--space-8': '48px',

  /* Design system radius tokens (--radius-*) */
  '--radius-sm':   '0px',
  '--radius-md':   '1px',
  '--radius-lg':   '6px',
  '--radius-full': '999px',

  /* Design system text tokens (--text-*) */
  '--text-xs':     '13px',
  '--text-sm':     '14px',
  '--text-base':   '16px',
  '--text-md':     '17px',

  /* Design system font weight tokens */
  '--weight-medium':    '500',
  '--weight-semibold':  '600',

  /* Design system transition tokens */
  '--transition-colors': 'color 200ms ease-out, background-color 200ms ease-out, border-color 200ms ease-out',
  '--duration-instant':  '0ms',
  '--duration-fast':     '150ms',
  '--duration-base':     '200ms',
  '--ease-out':          'cubic-bezier(0.33, 0.66, 0.66, 1)',

  /* Design system shadow tokens */
  '--shadow-sm':    '0 1px 2px rgba(20, 20, 30, 0.04)',
  '--shadow-ring':  '0 0 0 2px var(--focus-ring, #80868f)',

  /* Design system tracking (letter-spacing) */
  '--tracking-tight': '-0.01em',
  '--leading-normal': '1.5',

  /* Design system color reference (neutral grays - these are overridden per theme below) */
  '--neutral-300': '#e4e6ec',
  '--neutral-700': '#2e3140',

  /* DS font roles */
  '--font-display': "'Work Sans', ui-sans-serif, system-ui, -apple-system, sans-serif",
  '--font-sans':    "'Open Sans', ui-sans-serif, system-ui, -apple-system, sans-serif",
  '--font-label':   "'Open Sans', ui-sans-serif, system-ui, sans-serif",
  /* Legacy font aliases → DS faces. --mono points at Open Sans because the DS
     sets metadata (dates/times/counts) in tracked-uppercase Open Sans, not a
     mono face; true monospace (code) is rare in this journaling app. */
  '--serif':  "'Work Sans', ui-sans-serif, system-ui, sans-serif",
  '--sans':   "'Open Sans', ui-sans-serif, system-ui, sans-serif",
  '--mono':   "'Open Sans', ui-sans-serif, system-ui, sans-serif",
  '--brand':  "'Work Sans', ui-sans-serif, system-ui, sans-serif",
  '--ui':     "'Open Sans', ui-sans-serif, system-ui, sans-serif",
};

/* Apply structural vars once at module load */
const root = document.documentElement;
Object.entries(STATIC_CSS_VARS).forEach(([k, v]) => root.style.setProperty(k, v));

/* ── Color derivation helpers ────────────────────────────────────────────── */

function hexToRgbParts(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function deriveAccentStroke(hex: string): string {
  const [r, g, b] = hexToRgbParts(hex);
  return `rgb(${Math.round(r * 0.75)},${Math.round(g * 0.75)},${Math.round(b * 0.75)})`;
}

function deriveDarker(hex: string, factor: number): string {
  const [r, g, b] = hexToRgbParts(hex);
  return `rgb(${Math.round(r * factor)},${Math.round(g * factor)},${Math.round(b * factor)})`;
}

/* Mix a hex color toward a target (white #fff or black #000) by `amt` (0..1). */
function mix(hex: string, target: number, amt: number): string {
  const [r, g, b] = hexToRgbParts(hex);
  const m = (c: number) => Math.round(c + (target - c) * amt);
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}


/** The text on an accent fill: whichever of white and near-black reads better on it — white on
    the deep light-theme shades, near-black on the lighter dark-theme ones. */
function onAccentFor(fill: string): string {
  return contrast('#ffffff', fill) >= contrast('#18181c', fill) ? '#ffffff' : '#18181c';
}

/* WCAG relative luminance / contrast of two hex colours. */
function luminance(hex: string): number {
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = hexToRgbParts(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/* Build the DS accent scale (--accent-100..800) from a single base hex.
   Lighter steps mix toward white, darker steps toward black — mirrors the
   tonal accent ramps of the original design system. */
function deriveAccentScale(base: string): Record<string, string> {
  return {
    '--accent-100': mix(base, 255, 0.86),
    '--accent-200': mix(base, 255, 0.72),
    '--accent-300': mix(base, 255, 0.48),
    '--accent-400': mix(base, 255, 0.22),
    '--accent-500': base,
    '--accent-600': mix(base, 0, 0.16),
    '--accent-700': mix(base, 0, 0.32),
    '--accent-800': mix(base, 0, 0.46),
  };
}

/** The landing page, sign-in screens, shares and legal pages — no chat or notice banner there */
const PUBLIC_PREFIXES = ['/login', '/sign-up', '/register', '/recover', '/share', '/public-shelf', '/health-privacy', '/terms', '/license', '/report-a-bug'];
function isPublicPage(pathname: string): boolean {
  return pathname === '/' || PUBLIC_PREFIXES.some(p => pathname.startsWith(p));
}

/** Keeps the owner's public shelf in step with the journal — signed in, unlocked, not on a public page */
function PublicShelfSync() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  const { pathname } = useLocation();
  usePublicShelfSync(isAuthenticated && isUnlocked && !isPublicPage(pathname));
  return null;
}

/** Ends the session after 15 minutes with nobody at any Chronicles tab (hooks/useIdleSignOut.ts) */
function IdleGate() {
  const { signOutAt, stay } = useIdleSignOut();
  // A minute before the idle sign-out: a warning with Stay signed in
  return signOutAt ? <IdleWarning signOutAt={signOutAt} onStay={stay} /> : null;
}

/** The server ended this browser's session (revoked, expired): retrying can't
 *  help, so lock, clear what this browser holds and go to sign-in with a note —
 *  instead of every load retrying behind a spinner.
 *  Cookies are shared by every tab, so first ask whether the browser's session
 *  is really over: another tab may already have signed in again, and then this
 *  answer was about the old one (the next requests use the new cookie). And it
 *  never calls the server's sign-out — the session is already dead, and that
 *  call ends whichever session the cookie holds now, which could be the new one. */
function SessionEndedGate() {
  const { isAuthenticated, dropUser } = useAuth();
  const { clearKey } = useEncryption();
  const navigate = useNavigate();
  const ending = useRef(false);
  useEffect(() => onSessionEnded(reason => {
    if (!isAuthenticated || ending.current) return;
    ending.current = true;
    void (async () => {
      try {
        const me = await fetch('/api/auth/me', { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
        if (me.ok) return; // signed in again (another tab): nothing to end
        const note = reason === 'Session expired'
          ? 'Your session expired. Sign in again to carry on.'
          : 'You were signed out on this browser. Sign in again to carry on.';
        // Unsaved writing is sealed first, while the key is still here
        await flushDrafts().catch(() => {});
        clearKey();
        // The key and everything decrypted leave this tab. What the browser
        // stores stays: it is ciphertext only (the encrypted cache, sealed
        // drafts), and no wrap of the key is stored here, so without signing in
        // again it opens nothing — and the writing a session ended under is
        // still there to restore. A different person signing in wipes it.
        dropUser();
        try { sessionStorage.clear(); } catch { /* storage blocked */ }
        navigate('/login', { replace: true, state: { signInNote: note } });
      } catch {
        // Offline: leave things as they are — the next answer will say again
      } finally {
        ending.current = false;
      }
    })();
  }), [isAuthenticated, dropUser, clearKey, navigate]);
  return null;
}

function ChatGate() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  const { pathname } = useLocation();
  const publicPage = isPublicPage(pathname);
  if (!isAuthenticated || !isUnlocked || publicPage) return null;
  return <ChatWhenOn />;
}

/** The assistant's settings (name, look, mode) and, in Extended, the daily summary once a session — while unlocked */
/** Inside Smith, with the journal open: reminders become local notifications (hooks/useNativeReminderSync.ts) */
function NativeReminderGate() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  if (!isAuthenticated || !isUnlocked || !remindersAvailable()) return null;
  return <NativeReminderSync />;
}

function NativeReminderSync() {
  useNativeReminderSync();
  return null;
}

function AssistantGate() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  if (!isAuthenticated || !isUnlocked) return null;
  return <ErrorBoundary fallback="none"><Suspense fallback={null}><AssistantSync /></Suspense></ErrorBoundary>;
}

/** The chat shows only once it's switched on (the assistant's page) */
function ChatWhenOn() {
  const chatOn = useAiChatEnabled();
  return chatOn ? <ErrorBoundary fallback="none"><Suspense fallback={null}><AiChat /></Suspense></ErrorBoundary> : null;
}

/** The saved wallpaper (the sealed `wallpaper` setting) into the store once
 *  it's opened — the browser's remembered copy shows until then. */
function WallpaperSync() {
  const [saved, , loaded] = useEncryptedSetting<WallpaperSetting>('wallpaper', null);
  const setWallpaper = useUIStore(s => s.setWallpaper);
  const setCustomWallpaper = useUIStore(s => s.setCustomWallpaper);
  useEffect(() => {
    if (!loaded) return;
    const custom = customWallpaperFrom(saved);
    setCustomWallpaper(custom);
    setWallpaper(resolveWallpaper(saved));
    // The person's own background may be an entry's photo: deleting that entry leaves it in the bucket
    pinImageKeys('wallpaper', storedImageKeys(custom));
  }, [loaded, saved, setWallpaper, setCustomWallpaper]);
  // The Smith app's copy of their own background photo
  useWallpaperCopy(saved, loaded);
  // The same for the Vision areas' own photos
  const [areas, , areasLoaded] = useEncryptedSetting<GoalCategoryConfig>('goalCategories', EMPTY_GOAL_CATEGORIES);
  useEffect(() => {
    if (areasLoaded) pinImageKeys('areas', areaImageKeys(parseGoalCategories(areas)));
  }, [areasLoaded, areas]);
  return null;
}

/** Time tracking: the sealed `timeLog` setting into the shared store once it's opened, and back on every change */
function TimeSync() {
  const [saved, save, loaded] = useEncryptedSetting<unknown>('timeLog', []);
  const hydrated = useRef(false);
  useEffect(() => {
    if (!loaded || hydrated.current) return;
    hydrated.current = true;
    useTimeStore.getState().hydrate(saved, sessions => save(sessions));
  }, [loaded, saved, save]);
  useEffect(() => () => useTimeStore.getState().reset(), []);
  return null;
}

/** Habit check-ins: the sealed `habitLog` setting into the shared store once it's opened, and back on every change */
function HabitSync() {
  const [saved, save, loaded] = useEncryptedSetting<unknown>('habitLog', {});
  const hydrated = useRef(false);
  useEffect(() => {
    if (!loaded || hydrated.current) return;
    hydrated.current = true;
    useHabitStore.getState().hydrate(saved, log => save(log));
  }, [loaded, saved, save]);
  useEffect(() => () => useHabitStore.getState().reset(), []);
  return null;
}

/** Time tracking for an unlocked journal: the store's sync and the floating timer */
function TimeGate() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  const { pathname } = useLocation();
  // The journal editor full width (Expand, or opened to edit from another view): no corner bell over it
  const editorFull = useUIStore(s => s.editorFocusMode);
  if (!isAuthenticated || !isUnlocked) return null;
  // The reminders bell sits in the top-right corner on wide screens (phones / tablets: their top bar)
  return <><TimeSync /><HabitSync />{!isPublicPage(pathname) && <>
    {/* Floating extras: one that fails isn't shown, and the page carries on */}
    <ErrorBoundary fallback="none"><RunningTimer /></ErrorBoundary>
    {/* The dashboard puts its own beside Voice and the sliders */}
    {pathname !== '/dashboard' && !editorFull && <ErrorBoundary fallback="none"><NotificationBell variant="corner" /></ErrorBoundary>}
  </>}</>;
}

function WallpaperGate() {
  const { isAuthenticated } = useAuth();
  const { isUnlocked } = useEncryption();
  if (!isAuthenticated || !isUnlocked) return null;
  return <WallpaperSync />;
}

/** The server-controlled notice banner — signed-in pages only. */
function NoticeGate() {
  const { isAuthenticated, user } = useAuth();
  const { pathname } = useLocation();
  const publicPage = isPublicPage(pathname);
  if (!isAuthenticated || publicPage) return null;
  return <>
    <ErrorBoundary fallback="none"><NoticeBanner /></ErrorBoundary>
    {/* Entries the Chronicles AI app deleted, waiting to be put back */}
    {user?.assistantAvailable && <ErrorBoundary fallback="none"><AppDeletionsNotice /></ErrorBoundary>}
  </>;
}

// Where a page that failed to show can send someone: places that may still open
const PAGE_LINKS = [
  { to: '/journal', label: 'Journal' },
  { to: '/settings', label: 'Settings' },
];

function R({ children }: { children: React.ReactNode }) {
  useCalendarSync();
  // Inside Smith (iPhone and iPad) only: Apple Health's days into the Apple Health topic
  useAppleHealthSync();
  const { pathname } = useLocation();
  // One page failing to show (an entry holding something it didn't expect)
  // stays that page's problem: the rest of the app, and Settings, still open
  return (
    <ProtectedRoute>
      <ErrorBoundary fallback="page" resetKey={pathname} links={PAGE_LINKS.filter(l => l.to !== pathname)}>{children}</ErrorBoundary>
    </ProtectedRoute>
  );
}

/** Recipes as the topic page's table: Prep, Cook, Serves, Difficulty; the description muted beside the name */
const RECIPE_TABLE = { label: 'Recipes', firstColumn: 'Recipe', columns: RECIPE_COLUMNS, noteOf: recipeNote, prefsKey: 'recipe-list-v1' };

export function App() {
  const accentColor = useUIStore(s => s.accentColor);
  const themeMode = useUIStore(s => s.themeMode);
  // A page can pin a theme while it shows (the sign-in pages: always dark)
  const forcedTheme = useUIStore(s => s.forcedTheme);
  const isDark = (forcedTheme ?? themeMode) === 'dark';
  const activeTheme = isDark ? darkTheme : lightTheme;

  // Auto theme: follow the clock (light 7 AM – 7 PM) — checked every minute and
  // whenever the tab comes back, so it flips on its own at the hour
  const themePreference = useUIStore(s => s.themePreference);
  useEffect(() => {
    if (themePreference !== 'auto') return;
    const tick = () => useUIStore.getState().setThemeMode(autoThemeFor());
    tick();
    const id = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [themePreference]);

  // Layout effect: the theme's tokens are on the page before it paints (no flash of the other theme)
  useLayoutEffect(() => {
    // The accent's shade for the theme showing: an identity's deeper light shade or its lighter dark one
    const color = accentFor(accentColor || DEFAULT_ACCENT_COLOR, isDark ? 'dark' : 'light');
    const [r, g, b] = hexToRgbParts(color);

    root.setAttribute('data-theme', isDark ? 'dark' : 'light');
    // The browser bar (and the page behind the app) in the theme's page colour
    root.style.backgroundColor = PAGE_COLOR[isDark ? 'dark' : 'light'];
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', PAGE_COLOR[isDark ? 'dark' : 'light']);

    /* Theme-based tokens (flip between light and dark) */
    const themeVars = isDark ? DARK_CSS_VARS : LIGHT_CSS_VARS;
    Object.entries(themeVars).forEach(([k, v]) => root.style.setProperty(k, v));

    /* DS accent scale (--accent-100..800) derived from the chosen hex */
    Object.entries(deriveAccentScale(color)).forEach(([k, v]) => root.style.setProperty(k, v));

    /* Logo ring (BrandMark) gradient, from its thick lower-left end to where it thins.
       Dark: the accent made vivid and light (the new logo's bright aqua for Classic teal)
       → the accent → a deeper shade, fading. Light: deep accent into the accent — pale
       tints would vanish on a light nav. */
    root.style.setProperty('--logo-top', isDark ? vivid(color) : mix(color, 0, 0.55));
    root.style.setProperty('--logo-mid', isDark ? color : mix(color, 0, 0.35));
    root.style.setProperty('--logo-end', isDark ? mix(color, 0, 0.15) : color);

    /* DS interactive accent tokens: the accent's shade for this theme (a deeper one in light, a
       lighter one in dark — the palette gives both), used as it is for fills, outlines and text.
       Hover/pressed step lighter in dark, darker in light. */
    // Text on a solid accent fill: white unless the accent is too light for it
    const onAccent = onAccentFor(color);
    root.style.setProperty('--color-accent',        color);
    root.style.setProperty('--color-accent-hover',  isDark ? mix(color, 255, 0.18) : deriveDarker(color, 0.85));
    root.style.setProperty('--color-accent-active', isDark ? mix(color, 255, 0.34) : deriveDarker(color, 0.70));
    root.style.setProperty('--color-accent-subtle', isDark ? `rgba(${r},${g},${b},0.22)` : `rgba(${r},${g},${b},0.10)`);
    root.style.setProperty('--color-accent-text', color);
    // Accent outlines + their text (pills, chosen chips, Save): a deeper accent in light so it holds on white (Teal → ~#23706e, 5.2–5.9:1)
    root.style.setProperty('--color-accent-line', color);
    // Progress-rule fills: the accent in dark; a touch deeper in light (Teal → ~#2c8b88, 4.1:1)
    root.style.setProperty('--color-accent-fill', color);
    // Chosen pill / mood behind its accent text — light only (Teal → ~#daefee); unset in dark
    // Chosen chips are an accent outline and text only — never a tinted fill, in either theme
    root.style.removeProperty('--bg-selected');
    root.style.setProperty('--on-accent', onAccent);
    // Lighter accent shades for text on dark (links, today's label); deeper in light
    root.style.setProperty('--color-accent-link', color);
    root.style.setProperty('--color-accent-soft', color);

    /* Nav accent (active rail icon + tab): the exact accent in dark, the deeper
       text accent in light */
    root.style.setProperty('--color-accent-nav', color);

    /* Legacy accent tokens (existing components still read these) */
    root.style.setProperty('--accent', color);
    root.style.setProperty('--accent-hover', isDark ? mix(color, 255, 0.18) : deriveDarker(color, 0.85));
    root.style.setProperty('--accent-tint', isDark ? `rgba(${r},${g},${b},0.22)` : `rgba(${r},${g},${b},0.12)`);
    root.style.setProperty('--accent-stroke', deriveAccentStroke(color));
    root.style.setProperty('--accent-fill', color);
    root.style.setProperty('--accent-fill-ink', onAccent);
    root.style.setProperty('--h-active', color);
    root.style.setProperty('--h-active-ink', onAccent);
    root.style.setProperty('--focus', `0 0 0 3px rgba(${r},${g},${b},0.28)`);
    root.style.setProperty('--ring', `rgba(${r},${g},${b},0.55)`);

    /* Legacy vars for existing components that depend on them */
    root.style.setProperty('--focus-color', color);
    root.style.setProperty('--focus-color-rgb', `${r},${g},${b}`);
    /* The token tables are deps too: when a hot reload re-creates them (a token
       added or changed in this file), the tokens are re-applied without a full
       page reload — otherwise a new token is missing until the next reload. */
  }, [accentColor, isDark, LIGHT_CSS_VARS, DARK_CSS_VARS]);

  return (
    <ThemeProvider theme={activeTheme}>
      <GlobalStyle />
      <AuthProvider>
        <EncryptionProvider>
          <BrowserRouter>
            <KeylessPageWatch />
            <NativeAppBridge />
            <EntrySync />
            <PageTitle />
            {/* A page's chunk on its way: nothing for a moment, then the page (its own spinner once mounted) */}
            <Suspense fallback={null}>
            <Routes>
              {/* Public */}
              <Route path="/login" element={<LoginView />} />
              <Route path="/" element={<HomeRoute />} />
              <Route path="/sign-up" element={<RegisterView />} />
              <Route path="/register" element={<Navigate to="/sign-up" replace />} />
              <Route path="/recover" element={<RecoverView />} />
              <Route path="/share/:token" element={<SharedEntryView />} />
              <Route path="/public-shelf/:token" element={<PublicShelfView />} />
              <Route path="/health-privacy" element={<HealthPrivacyView />} />
              <Route path="/terms" element={<TermsView />} />
              <Route path="/license" element={<LicenseView />} />
              <Route path="/report-a-bug" element={<BugReportView />} />

              {/* Core */}
              <Route path="/journal" element={<R><JournalView /></R>} />
              <Route path="/dashboard" element={<R><DashboardView /></R>} />
              <Route path="/settings" element={<R><SettingsView /></R>} />
              {/* Every part of the app as a list: Smith's iPhone tab bar's More */}
              <Route path="/more" element={<R><MoreView /></R>} />
              {/* The day's tab view is the dashboard's own (its Tabs | Dashboard switch) */}
              <Route path="/today" element={<Navigate to="/dashboard?view=tabs" replace />} />
              {/* The assistant's page, titled with its name */}
              <Route path="/assistant" element={<R><AssistantView /></R>} />
              <Route path="/letters" element={<R><LettersView /></R>} />
              <Route path="/topics" element={<R><TopicsView /></R>} />
              <Route path="/topics/:topicId" element={<R><TopicDetailView /></R>} />
              <Route path="/calendar" element={<R><CalendarView /></R>} />
              <Route path="/goals/overview" element={<R><PlanningOverviewView /></R>} />
              <Route path="/goals" element={<R><GoalsView /></R>} />
              <Route path="/goals/milestones" element={<R><GoalsView /></R>} />
              <Route path="/goals/tasks" element={<R><GoalsView /></R>} />
              <Route path="/goals/todos" element={<R><GoalsView /></R>} />
              <Route path="/goals/roadmap" element={<R><PlanRoadmapView /></R>} />
              <Route path="/goals/planner" element={<R><PlannerView /></R>} />
              <Route path="/goals/habits" element={<R><HabitsView /></R>} />
              <Route path="/goals/lists" element={<R><ShoppingListsView /></R>} />
              <Route path="/goals/filter" element={<R><PlannerFilterView /></R>} />
              <Route path="/menu" element={<R><MenuView /></R>} />
              <Route path="/menu/recipes" element={<R><HealthView topicNames={['Recipe', 'Recipes']} metaFields={[{ key: 'category', label: 'Category' }, { key: 'servings', label: 'Serves' }, { key: 'prepTime', label: 'Prep' }, { key: 'cookTime', label: 'Cook' }]} showDateFilter={false} title={KITCHEN_TITLE} tabBar={<MealsTabBar />} extraAction={<RecipeFromIngredientsButton />} table={RECIPE_TABLE} /></R>} />
              <Route path="/kitchen" element={<R><KitchenDashboardView /></R>} />
              <Route path="/menu/meals" element={<Navigate to="/health/food" replace />} />
              <Route path="/shopping" element={<Navigate to="/goals/lists" replace />} />

              {/* Health */}
              <Route path="/finance" element={<R><FinanceBudgetView /></R>} />
              <Route path="/finance/budget" element={<Navigate to="/finance" replace />} />
              <Route path="/finance/reconcile" element={<Navigate to="/finance" replace />} />
              <Route path="/finance/reports" element={<R><FinanceReportsView /></R>} />
              <Route path="/finance/goals" element={<R><FinanceGoalsView /></R>} />
              <Route path="/finance/savings" element={<R><FinanceSavingsView /></R>} />
              <Route path="/finance/debts" element={<R><FinanceDebtsView /></R>} />
              <Route path="/health" element={<R><HealthDashboardView /></R>} />
              <Route path="/health/meds" element={<R><HealthView topicNames={['Medication']} metaFields={[{ key: 'dosage', label: 'Dosage' }, { key: 'frequency', label: 'Frequency' }, { key: 'isActive', label: 'Active' }]} showDateFilter={false} printable printTitle="Medications" /></R>} />
              <Route path="/health/med-history" element={<R><MedHistoryView /></R>} />
              <Route path="/health/schedule" element={<Navigate to="/health" replace />} />
              <Route path="/health/food" element={<R><MealsLogView /></R>} />
              <Route path="/health/habits" element={<Navigate to="/goals/habits" replace />} />
              <Route path="/health/symptoms" element={<R><SymptomHistoryView /></R>} />
              <Route path="/health/exercise" element={<Navigate to="/health/exercise/schedule" replace />} />
              <Route path="/health/exercise/schedule" element={<R><ExerciseScheduleView /></R>} />
              <Route path="/health/exercise/history" element={<R><ExerciseHistoryView /></R>} />
              <Route path="/health/exercise/routines" element={<Navigate to="/health/exercise/schedule" replace />} />
              <Route path="/health/exercise/training" element={<R><TrainingView /></R>} />
              <Route path="/health/allergies" element={<R><HealthView topicNames={['Allergy']} metaFields={[{ key: 'severity', label: 'Severity' }, { key: 'allergen', label: 'Allergen' }, { key: 'reaction', label: 'Reaction' }]} printable printTitle="Allergies" /></R>} />
              <Route path="/health/reporting" element={<R><HealthReportingView /></R>} />
              <Route path="/health/apple" element={<R><AppleHealthView /></R>} />
              <Route path="/health/doctor-report" element={<R><DoctorReportView /></R>} />

              {/* Media (the old Entertainment lists redirect here) */}
              <Route path="/media" element={<R><MediaView /></R>} />
              <Route path="/entertainment/*" element={<Navigate to="/media" replace />} />

              {/* Inspiration */}
              <Route path="/inspiration/research" element={<R><TopicEntriesView title="Research" topicNames={['Research']} showDateFilter={false} /></R>} />
              <Route path="/inspiration/quotes" element={<R><TopicEntriesView title="Quotes" topicNames={['Quote']} showDateFilter={false} /></R>} />
              {/* Anything else: sign-in when signed out, else a 404 page */}
              <Route path="*" element={<NotFoundView />} />
            </Routes>
            </Suspense>
            <RekeyOverlay />
            <SessionEndedGate />
            <IdleGate />
            <ChatGate />
            <AssistantGate />
            <PublicShelfSync />
            <TimeGate />
            <WallpaperGate />
            <NoticeGate />
            <NativeReminderGate />
            <UpdatePrompt />
            <FlashNotice />
          </BrowserRouter>
        </EncryptionProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
