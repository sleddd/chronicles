import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { PLANNING_FILTERS_STORE } from '../types/planner.js';
import { estimateLabel, estimateOf } from '../utils/planner.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { useNewEntryInJournal } from '../hooks/useOpenInJournal.js';
import styled from 'styled-components';
import { glassControl } from '../styles/wallpaper.js';
import { FilterPick } from '../components/molecules/FilterPick.js';
import { arrayMove } from '@dnd-kit/sortable';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { EmptyState } from '../components/atoms/EmptyState.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { ViewMenu, type ViewMenuItem } from '../components/molecules/ViewMenu.js';
import { PlanningTabBar } from '../components/molecules/PlanningTabBar.js';
import {
  searchAndSort, inPlanOrder, PLAN_SORTS, PLAN_TAB_PATHS, isSameView, parseSavedViews,
  type PlanSort, type PlanRow, type SavedPlanView, type PlanViewState, type PlanTabKey,
} from '../utils/planningView.js';
import { usePrivateSettings } from '../services/privateSettings.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { KanbanBoard, type BoardItem } from '../components/organisms/KanbanBoard.js';
import { deleteEntryWithImages, deleteEntriesWithImages } from '../utils/entryActions.js';
import { GoalTable, MilestoneTable, TaskTable, type GoalGroup, type MilestoneGroup, type TaskGroup } from '../components/organisms/PlanningLists.js';
import { toDateStr } from '../utils/dateUtils.js';
import { dayOrNone, sameMonth, milestoneProgress, countsTowardProgress } from '../utils/planTable.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useUIStore } from '../stores/uiStore.js';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { useInitializeData } from '../hooks/useInitializeData.js';
import { useEncryptedSetting } from '../hooks/useEncryptedSetting.js';
import { entries as entriesApi } from '../services/api.js';
import { stripHtml, builtinEntryName } from '../utils/stripHtml.js';
import { useNavigate, useLocation } from 'react-router-dom';
import { journalOriginState } from '../utils/topicBreadcrumb.js';
import type { GoalEntry, MilestoneEntryData, TaskEntryData, RoadmapStatus, TaskStatus } from '../types/goals.js';
import {
  ROADMAP_COLUMNS, GOAL_COLUMNS, TASK_COLUMNS, normalizeRoadmapStatus, normalizeMilestoneRoadmapStatus,
  milestoneFieldsForStatus, taskStatusOf, taskFieldsForStatus,
} from '../types/goals.js';
import { taskTypeList, taskTypeOf, taskTypeRank, sameTaskType } from '../utils/taskTypes.js';
import { taskPassesFilter, checklistProgress } from '../utils/taskLists.js';
import { blockedByText } from '../utils/taskBlockers.js';
import { entryTitleText } from '../utils/entryTitle.js';
import { DEFAULT_ACCENT_COLOR, accentFor } from '../styles/accent.js';
import {
  EMPTY_GOAL_CATEGORIES, parseGoalCategories, goalCategoryList, goalCategoryOf, categoriesInUse, sameCategory,
  type GoalCategoryConfig,
} from '../utils/goalCategories.js';
import { topicEntries } from '../utils/topicIndex.js';
/** A task's estimated time for its board card, or nothing without one */
const estimateText = (cf: Record<string, unknown>) => { const m = estimateOf(cf); return m ? estimateLabel(m) : undefined; };

/* ── Layout (mirrors Health) ── */

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
`;

/* Planning runs the whole width of the page (boards, roadmap, planner alike), not the usual 1150px column */
const Inner = styled.div`
  width: 100%;
  margin: 0 auto;
  padding: 0 32px 64px;
  @media (max-width: 768px) { padding: 0 16px 48px; }
`;

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 53px 0 28px; /* room under the title before the tabs */
`;

/* The page's name — hidden on phones and tablets, where the top bar shows it (GlobalStyle) */
const Title = styled.h1.attrs({ className: 'view-title' })`
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  margin: 0;
  @media (max-width: 480px) { font-size: 34px; }
`;

const TabsRow = styled.div`
  margin: 0;
`;

const Body = styled.div`
  padding-top: 8px;
`;

const HeadActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
`;

/* Search the tab you're in — an outlined pill with a search icon */
const SearchBox = styled.label<{ $wide?: boolean }>`
  display: ${({ $wide }) => ($wide ? 'flex' : 'inline-flex')};
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 14px;
  border: 1px solid var(--border-control, var(--border-default));
  border-radius: 999px;
  color: var(--text-tertiary);
  &:focus-within { border-color: var(--color-accent); }
  input {
    width: ${({ $wide }) => ($wide ? 'auto' : '180px')};
    flex: ${({ $wide }) => ($wide ? 1 : 'none')};
    min-width: 0;
    padding: 0;
    border: none;
    outline: none;
    background: transparent;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-primary);
    &::placeholder { color: var(--text-disabled); }
  }
  ${glassControl}
`;

/* Phones/tablets: search, sort, filters and saved views fold into one
   "Filters" button (with a count of what's set) that opens a panel */
const FiltersToggle = styled.button<{ $open: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  padding: 0 14px 0 12px;
  border: 1px solid ${({ $open }) => ($open ? 'var(--border-strong)' : 'var(--border-default)')};
  border-radius: 999px;
  background: ${({ $open }) => ($open ? 'var(--bg-active)' : 'transparent')};
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-primary);
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const CountBadge = styled.span`
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--color-accent);
  color: var(--on-accent, #ffffff);
  font-size: 12px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
`;

const FilterPanel = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 16px;
  padding: 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg, 6px);
  & > div { padding-top: 0; }
`;

/* Sort the tab you're in — a native select dressed as an outlined pill */
const SortBox = styled.label`
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 38px;
  border: 1px solid var(--border-control, var(--border-default));
  border-radius: 999px;
  color: var(--text-tertiary);
  &:focus-within { border-color: var(--color-accent); }
  & > span { position: absolute; left: 12px; pointer-events: none; }
  select {
    height: 100%;
    padding: 0 16px 0 38px;
    border: none;
    outline: none;
    background: transparent;
    appearance: none;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-primary);
    cursor: pointer;
  }
  ${glassControl}
`;

/* Tasks / Todos filters: Goal, Milestone, Status pills + Clear, above the board/list */
/* The filters on the page (no card): pills on the left, Clear completed and ⋯ on the right */
const FilterRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 10px;
  /* Room above (under the tabs) and below (before the board or list) */
  margin: 28px 0 12px;
`;

/* The list view's summary at the filter row's end: "11 open · 2 late" */
const Summary = styled.span`
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  white-space: nowrap;
`;

/* How each list groups its rows: remembered per tab, per browser */
const GROUP_KEY = 'planning-group-v1';
type ListGroups = { goals: GoalGroup; milestones: MilestoneGroup; tasks: TaskGroup };
const DEFAULT_GROUPS: ListGroups = { goals: 'category', milestones: 'goal', tasks: 'goal' };
const GROUP_CHOICES = {
  goals: [{ value: 'category', label: 'Category' }, { value: 'none', label: 'None' }],
  milestones: [{ value: 'goal', label: 'Goal' }, { value: 'category', label: 'Category' }, { value: 'none', label: 'None' }],
  tasks: [{ value: 'goal', label: 'Goal' }, { value: 'milestone', label: 'Milestone' }, { value: 'none', label: 'None' }],
} as const;
function readGroups(): ListGroups {
  try {
    const saved = JSON.parse(localStorage.getItem(GROUP_KEY) || '{}') as Partial<ListGroups>;
    const pick = <K extends keyof ListGroups>(k: K): ListGroups[K] =>
      (GROUP_CHOICES[k].some(c => c.value === saved[k]) ? saved[k] : DEFAULT_GROUPS[k]) as ListGroups[K];
    return { goals: pick('goals'), milestones: pick('milestones'), tasks: pick('tasks') };
  } catch { return DEFAULT_GROUPS; }
}

/* Clear completed: the app's neutral outlined pill, with a count; asks once */
const ClearCount = styled.em`
  margin-left: 8px;
  font-style: normal;
  color: var(--text-muted);
`;

/* Name a new saved view in place (no pop-up prompts) */
const SaveForm = styled.form`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  input {
    height: 34px;
    width: 180px;
    padding: 0 14px;
    border: 1px solid var(--color-accent);
    border-radius: 999px;
    background: transparent;
    outline: none;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-primary);
    &::placeholder { color: var(--text-disabled); }
  }
`;

/* Pushes Save / Delete to the end of the row */
const RowEnd = styled.span`
  margin-left: auto;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
`;

const ClearBtn = styled.button`
  /* A taller target than the text, so a near miss doesn't hit its neighbour */
  min-height: 34px;
  padding: 0 4px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-tertiary);
  cursor: pointer;
  &:hover { color: var(--text-primary); text-decoration: underline; }
`;

const NoMatch = styled.p`
  margin: 24px 0 0;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-disabled);
`;

/* List | Board switch — two icon buttons in one outlined pill */
const ViewSwitch = styled.div`
  display: inline-flex;
  padding: 3px;
  border: 1px solid var(--border-control, var(--border-default));
  border-radius: 999px;
  ${glassControl}
`;

const ViewBtn = styled.button<{ $active: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 999px;
  cursor: pointer;
  background: ${({ $active }) => ($active ? 'var(--bg-active)' : 'transparent')};
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-tertiary)')};
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

type PlanTab = 'goals' | 'milestones' | 'tasks' | 'todos';
type PlanView = 'board' | 'list';
/* List or Board per tab, per browser. v2 (2026-11-21): List became the default, and a choice made
   while Board was the default isn't carried over — everyone starts on List again */
const VIEW_KEY = 'planning-view-v2';
/** Drop the v1 choice (once, when the page mounts) */
function forgetOldViews(): void {
  try { localStorage.removeItem('planning-view-v1'); } catch { /* storage unavailable */ }
}

function readViews(): Partial<Record<PlanTab, PlanView>> {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') as Partial<Record<PlanTab, PlanView>>; }
  catch { return {}; }
}

/** "Jul 2" from a YYYY-MM-DD date, '' when unset/invalid */
function shortDate(d: unknown): string {
  if (typeof d !== 'string' || !d) return '';
  const date = new Date(`${d.slice(0, 10)}T12:00:00`);
  return isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const PRIORITY_BADGE: Record<string, { label: string; color: string }> = {
  urgent: { label: 'Urgent', color: 'var(--color-danger)' },
  high: { label: 'High', color: 'var(--mood-1)' },
  medium: { label: 'Medium', color: 'var(--chart-amber)' },
  low: { label: 'Low', color: 'var(--chart-blue)' },
};

/** An entry's picture for a board avatar: the featured image (else the first), as its thumbnail */
function avatarImage(meta: Record<string, unknown> | undefined): BoardItem['image'] {
  const imgs = Array.isArray(meta?._images) ? meta._images as { key: string; iv: string; thumbKey?: string; thumbIv?: string; mimeType: string; focusX?: number; focusY?: number }[] : [];
  const img = imgs.find(i => i.key === meta?._featuredKey) ?? imgs[0];
  if (!img) return undefined;
  const focus = { focusX: img.focusX, focusY: img.focusY };
  return img.thumbKey && img.thumbIv
    ? { key: img.thumbKey, iv: img.thumbIv, mimeType: img.mimeType, ...focus }
    : { key: img.key, iv: img.iv, mimeType: img.mimeType, ...focus };
}

/* Planning's sort and Tasks/Todos filters survive leaving the page (this tab only) */
const FILTERS_KEY = PLANNING_FILTERS_STORE;
const NO_TASK_TYPES: string[] = [];
/* Status filters on the Goals and Milestones boards ('' = all) */
type RoadmapFilters = { goals: RoadmapStatus | ''; milestones: RoadmapStatus | '' };
const NO_ROADMAP_FILTERS: RoadmapFilters = { goals: '', milestones: '' };
function savedFilters(): Partial<{ sortBy: PlanSort; goalFilter: number | null; milestoneFilter: number | null; statusFilter: TaskStatus | ''; typeFilter: string; categoryFilter: string; roadmapStatus: RoadmapFilters }> {
  try { return JSON.parse(sessionStorage.getItem(FILTERS_KEY) || '{}'); } catch { return {}; }
}

export function GoalsView() {
  const { isReady, isLoading } = useInitializeData();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const updateDecryptedEntry = useEntriesStore(s => s.updateDecryptedEntry);
  const accentColor = useUIStore(s => accentFor(s.accentColor || DEFAULT_ACCENT_COLOR, s.themeMode));
  const setSelectedEntryId = useUIStore(s => s.setSelectedEntryId);
  const setShowMobileEditor = useUIStore(s => s.setShowMobileEditor);
  const navigate = useNavigate();
  const location = useLocation();
  const { encryptPost } = useEncryption();

  const tabFromPath = location.pathname.endsWith('/milestones') ? 'milestones' as const
    : location.pathname.endsWith('/tasks') ? 'tasks' as const
    : location.pathname.endsWith('/todos') ? 'todos' as const : 'goals' as const;
  const [tab, setTab] = useState<PlanTab>(tabFromPath);

  useEffect(() => {
    setTab(tabFromPath);
  }, [tabFromPath]);

  // Resolve topic IDs
  const goalTopicId = useMemo(() => allTopics.find(t => t.name.toLowerCase() === 'goal')?.id, [allTopics]);
  const milestoneTopicId = useMemo(() => allTopics.find(t => t.name.toLowerCase() === 'milestone')?.id, [allTopics]);
  const taskTopicId = useMemo(() => allTopics.find(t => t.name.toLowerCase() === 'task')?.id, [allTopics]);

  // Parse entries into typed data
  const goals: GoalEntry[] = useMemo(() => {
    if (!goalTopicId) return [];
    return topicEntries(entries, goalTopicId)
      .map(e => {
        const meta = e.metadata as Record<string, unknown>;
        const cf = meta?._customFields as Record<string, unknown> || {};
        const imgs = Array.isArray(meta?._images) ? meta._images as { key: string; iv: string; mimeType: string }[] : [];
        const featKey = typeof meta?._featuredKey === 'string' ? meta._featuredKey : null;
        const featuredImage = featKey ? imgs.find(i => i.key === featKey) ?? null : null;
        const objective = typeof cf.goalObjective === 'string' ? cf.goalObjective.trim() : '';
        return { id: e.id, content: e.content,
          title: stripHtml(e.content).trim().slice(0, 120) || objective || 'Untitled goal',
          goalType: (cf.goalType as string) || 'short_term', goalStatus: (cf.goalStatus as string) || 'active',
          targetDate: (cf.targetDate as string) || '', customFields: cf, taxonomyId: goalTopicId,
          createdAt: e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt),
          featuredImage };
      });
  }, [entries, goalTopicId]);

  const milestones: MilestoneEntryData[] = useMemo(() => {
    if (!milestoneTopicId) return [];
    return topicEntries(entries, milestoneTopicId)
      .map(e => {
        const cf = (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
        return { id: e.id, content: e.content, title: stripHtml(e.content).slice(0, 120) || 'Untitled milestone',
          milestoneStatus: (cf.milestoneStatus as string) || 'not_started', isCompleted: !!cf.isCompleted,
          targetDate: (cf.targetDate as string) || '', parentGoalId: (cf.parentGoalId as number) || null,
          customFields: cf, taxonomyId: milestoneTopicId,
          createdAt: e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt) };
      });
  }, [entries, milestoneTopicId]);

  const tasks: TaskEntryData[] = useMemo(() => {
    if (!taskTopicId) return [];
    return topicEntries(entries, taskTopicId)
      .map(e => {
        const cf = (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
        return { id: e.id, content: e.content, title: stripHtml(e.content).slice(0, 80) || 'Untitled task',
          isCompleted: !!cf.isCompleted,
          parentGoalId: (cf.parentGoalId as number) || null,
          parentMilestoneId: (cf.parentMilestoneId as number) || null,
          priority: (cf.priority as string) || 'none', customFields: cf, taxonomyId: taskTopicId,
          createdAt: e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt) };
      });
  }, [entries, taskTopicId]);

  // What a task's blockers need to know about the others (done, or gone): its "Blocked by" line
  // (titled by the first line, as on the Planner: the whole text would run a task's notes into it)
  const blockerTasks = useMemo(() => new Map(tasks.map(t => [t.id, { title: entryTitleText(t.content) || t.title, isCompleted: t.isCompleted }])), [tasks]);

  // Todos have no parent goal or milestone connection
  const todos = useMemo(() => tasks.filter(t => !t.parentMilestoneId && !t.parentGoalId), [tasks]);

  const goalTitles = useMemo(() => new Map(goals.map(g => [g.id, g.title])), [goals]);

  /* Board order, set by dragging a card up or down in its column and kept as
     the master-key-encrypted setting `planningOrder` (ids per tab, top first).
     It is the "Newest" order: cards never placed yet (new ones) sit on top,
     newest first, then the ones you've arranged, in your order. */
  const [planOrder, savePlanOrder] = useEncryptedSetting<PlanOrder>('planningOrder', NO_PLAN_ORDER);

  // Sorted lists
  const filteredGoals = useMemo(() =>
    inPlanOrder([...goals].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()), planOrder.goals),
  [goals, planOrder.goals]);

  const filteredMilestones = useMemo(() =>
    inPlanOrder([...milestones].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()), planOrder.milestones),
  [milestones, planOrder.milestones]);

  // Shared persist helper
  const persistEntry = useCallback(async (id: number, content: string, taxonomyId: number, customFields: Record<string, unknown>) => {
    // Built on the entry's own metadata: "Hide from AI", its photos and the rest stay
    const existing = useEntriesStore.getState().decryptedEntries.find(e => e.id === id)?.metadata as Record<string, unknown> | null | undefined;
    const metadata: Record<string, unknown> = { ...(existing ?? {}), _taxonomyId: taxonomyId, _customFields: customFields };
    updateDecryptedEntry(id, { metadata });
    const encrypted = await encryptPost(id, content, metadata);
    await entriesApi.update(id, {
      contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
      metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
      taxonomyIds: [taxonomyId],
    });
  }, [encryptPost, updateDecryptedEntry]);

  // When a milestone's completion changes, roll its parent goal's status up:
  // all milestones done → goal completed; any reopened → goal in_progress.
  const syncParentGoal = useCallback(async (parentGoalId: number | null) => {
    if (!parentGoalId || !goalTopicId || !milestoneTopicId) return;
    const freshEntries = useEntriesStore.getState().decryptedEntries;
    const parentEntry = freshEntries.find(e => e.id === parentGoalId);
    if (!parentEntry) return;
    const parentCf = (parentEntry.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
    const parentStatus = (parentCf.goalStatus as string) || 'active';

    const siblingMilestones = freshEntries
      .filter(e => (e.metadata as Record<string, unknown>)?._taxonomyId === milestoneTopicId)
      .filter(e => {
        const cf = (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
        return cf.parentGoalId === parentGoalId;
      });

    const allCompleted = siblingMilestones.length > 0 && siblingMilestones.every(e => {
      const cf = (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
      return !!cf.isCompleted;
    });
    const anyIncomplete = siblingMilestones.some(e => {
      const cf = (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
      return !cf.isCompleted;
    });

    if (allCompleted && parentStatus !== 'completed') {
      await persistEntry(parentEntry.id, parentEntry.content, goalTopicId, { ...parentCf, goalStatus: 'completed' });
    } else if (anyIncomplete && parentStatus === 'completed') {
      await persistEntry(parentEntry.id, parentEntry.content, goalTopicId, { ...parentCf, goalStatus: 'in_progress' });
    }
  }, [persistEntry, goalTopicId, milestoneTopicId]);

  // A milestone's tasks all done → milestone completed; any reopened → in progress
  const syncParentMilestone = useCallback(async (milestoneId: number | null) => {
    if (!milestoneId || !milestoneTopicId || !taskTopicId) return;
    const fresh = useEntriesStore.getState().decryptedEntries;
    const parentEntry = fresh.find(e => e.id === milestoneId);
    if (!parentEntry) return;
    const parentCf = (parentEntry.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {};
    const siblings = fresh
      .filter(e => (e.metadata as Record<string, unknown>)?._taxonomyId === taskTopicId)
      .map(e => (e.metadata as Record<string, unknown>)?._customFields as Record<string, unknown> || {})
      .filter(cf => cf.parentMilestoneId === milestoneId);
    const allDone = siblings.length > 0 && siblings.every(cf => !!cf.isCompleted);
    const anyUndone = siblings.some(cf => !cf.isCompleted);
    if (allDone && !parentCf.isCompleted) {
      await persistEntry(parentEntry.id, parentEntry.content, milestoneTopicId, { ...parentCf, milestoneStatus: 'completed', isCompleted: true });
      await syncParentGoal((parentCf.parentGoalId as number) || null);
    } else if (anyUndone && parentCf.isCompleted) {
      await persistEntry(parentEntry.id, parentEntry.content, milestoneTopicId, { ...parentCf, milestoneStatus: 'in_progress', isCompleted: false });
      await syncParentGoal((parentCf.parentGoalId as number) || null);
    }
  }, [persistEntry, syncParentGoal, milestoneTopicId, taskTopicId]);

  // Local display order — synced from the sorted lists, reordered by drag
  const [orderedGoals, setOrderedGoals] = useState<GoalEntry[]>([]);
  const [orderedMilestones, setOrderedMilestones] = useState<MilestoneEntryData[]>([]);
  useEffect(() => { setOrderedGoals(filteredGoals); }, [filteredGoals]);
  useEffect(() => { setOrderedMilestones(filteredMilestones); }, [filteredMilestones]);

  // Tasks shows every task, todos included: the order you dragged them into there wins, then the Todos view's own
  const allTasksOrder = useMemo(() => [...(planOrder.todos ?? []), ...(planOrder.tasks ?? [])], [planOrder.todos, planOrder.tasks]);
  const sortedTasks = useMemo(() => inPlanOrder([...tasks].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()), allTasksOrder), [tasks, allTasksOrder]);
  const sortedTodos = useMemo(() => inPlanOrder([...todos].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()), planOrder.todos), [todos, planOrder.todos]);

  /* ── Status changes (board drag) ── */

  const persistGoalStatus = useCallback(async (id: number, status: RoadmapStatus) => {
    const g = orderedGoals.find(x => x.id === id);
    if (!g || normalizeRoadmapStatus(g.goalStatus) === status) return;
    setOrderedGoals(prev => prev.map(x => x.id === id ? { ...x, goalStatus: status } : x));
    try { await persistEntry(g.id, g.content, g.taxonomyId, { ...g.customFields, goalStatus: status }); }
    catch (err) { console.error('Failed to update goal status:', err); }
  }, [orderedGoals, persistEntry]);

  const persistMilestoneStatus = useCallback(async (id: number, status: RoadmapStatus) => {
    const m = orderedMilestones.find(x => x.id === id);
    if (!m || normalizeMilestoneRoadmapStatus(m.milestoneStatus, m.isCompleted) === status) return;
    const fields = milestoneFieldsForStatus(status);
    setOrderedMilestones(prev => prev.map(x => x.id === id ? { ...x, ...fields } : x));
    try {
      await persistEntry(m.id, m.content, m.taxonomyId, { ...m.customFields, ...fields });
      await syncParentGoal(m.parentGoalId);
    } catch (err) { console.error('Failed to update milestone status:', err); }
  }, [orderedMilestones, persistEntry, syncParentGoal]);

  const persistTaskStatus = useCallback(async (id: number, status: TaskStatus) => {
    const t = tasks.find(x => x.id === id);
    if (!t || taskStatusOf(t.customFields) === status) return;
    try {
      await persistEntry(t.id, t.content, t.taxonomyId, { ...t.customFields, ...taskFieldsForStatus(status) });
      await syncParentMilestone(t.parentMilestoneId);
    } catch (err) { console.error('Failed to update task status:', err); }
  }, [tasks, persistEntry, syncParentMilestone]);

  // A card dropped on another in its column: move it to that card's place in
  // the tab's whole board order (filters only hide cards) and save it
  const reorder = (kind: PlanTabKey, list: { id: number }[]) => (id: number, overId: number) => {
    const ids = list.map(x => x.id);
    const from = ids.indexOf(id);
    const to = ids.indexOf(overId);
    if (from === -1 || to === -1) return;
    void savePlanOrder({ ...planOrder, [kind]: arrayMove(ids, from, to) }).catch(err => console.error('Failed to save board order:', err));
  };

  const handleDeleteEntry = useCallback(async (id: number) => {
    try { await deleteEntryWithImages(id); }
    catch (err) { console.error('Failed to delete entry:', err); }
  }, []);

  // Everything opens in the standard journal editor (not inline)
  const openInJournal = useCallback((id: number) => {
    setSelectedEntryId(id);
    setShowMobileEditor(true);
    navigate('/journal', { state: journalOriginState(location.pathname, location.search) });
  }, [setSelectedEntryId, setShowMobileEditor, navigate, location.pathname, location.search]);

  const newEntry = useNewEntryInJournal();
  const activeAddTopic = tab === 'goals' ? allTopics.find(t => t.id === goalTopicId)
    : tab === 'milestones' ? allTopics.find(t => t.id === milestoneTopicId)
    : allTopics.find(t => t.id === taskTopicId);
  const addLabel = tab === 'goals' ? 'New Goal'
    : tab === 'milestones' ? 'New Milestone'
    : tab === 'todos' ? 'New Todo' : 'New Task';

  /* ── List | Board, remembered per tab ── */
  const [views, setViews] = useState(readViews);
  useEffect(forgetOldViews, []);
  const view: PlanView = views[tab] ?? 'list';
  const setView = (v: PlanView) => {
    const next = { ...views, [tab]: v };
    setViews(next);
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  };

  /* ── How the list view groups its rows ── */
  const [groups, setGroups] = useState(readGroups);
  const groupTab = tab === 'todos' ? null : tab;
  const setGroup = (value: string) => {
    if (!groupTab) return;
    const next = { ...groups, [groupTab]: value } as ListGroups;
    setGroups(next);
    try { localStorage.setItem(GROUP_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  };

  /* ── Search + sort, for the tab you're in ── */
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<PlanSort>(() => savedFilters().sortBy ?? 'newest');
  // A saved view opened on another tab is applied once that tab is showing
  const pendingView = useRef<SavedPlanView | null>(null);

  /* ── Tasks / Todos filters: by goal, milestone and/or status ── */
  const [goalFilter, setGoalFilter] = useState<number | null>(() => savedFilters().goalFilter ?? null);
  const [milestoneFilter, setMilestoneFilter] = useState<number | null>(() => savedFilters().milestoneFilter ?? null);
  // A status that no longer exists (a remembered or saved "In review") means no filter
  const knownStatus = (s: unknown): TaskStatus | '' => (TASK_COLUMNS.some(c => c.key === s) ? s as TaskStatus : '');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>(() => knownStatus(savedFilters().statusFilter));
  const [typeFilter, setTypeFilter] = useState<string>(() => savedFilters().typeFilter ?? '');
  const [categoryFilter, setCategoryFilter] = useState<string>(() => savedFilters().categoryFilter ?? '');
  const [roadmapStatus, setRoadmapStatus] = useState<RoadmapFilters>(() => ({ ...NO_ROADMAP_FILTERS, ...savedFilters().roadmapStatus }));
  const setPlanStatus = (which: keyof RoadmapFilters, status: RoadmapStatus | '') =>
    setRoadmapStatus(prev => ({ ...prev, [which]: status }));
  // Task types: Regular task / Small victory plus the owner's own (see TaskFields)
  const [savedTaskTypes] = useEncryptedSetting<string[]>('taskTypes', NO_TASK_TYPES);
  const taskTypes = useMemo(() => {
    const list = taskTypeList(Array.isArray(savedTaskTypes) ? savedTaskTypes : []);
    // Types still on a task but since removed from the list stay filterable
    for (const t of tasks) {
      const type = taskTypeOf(t.customFields);
      if (type && !list.some(x => sameTaskType(x, type))) list.push(type);
    }
    return list;
  }, [savedTaskTypes, tasks]);
  // Goal categories (see GoalFields): the list, plus any still on a goal but since removed
  const [savedCategories] = useEncryptedSetting<GoalCategoryConfig>('goalCategories', EMPTY_GOAL_CATEGORIES);
  const categories = useMemo(
    () => categoriesInUse(goalCategoryList(parseGoalCategories(savedCategories)), goals.map(g => goalCategoryOf(g.customFields))),
    [savedCategories, goals],
  );
  const goalCategory = useMemo(() => new Map(goals.map(g => [g.id, goalCategoryOf(g.customFields)])), [goals]);
  // Kept for this browser tab, so opening a card in the journal and coming
  // back finds the board as it was
  useEffect(() => {
    try { sessionStorage.setItem(FILTERS_KEY, JSON.stringify({ sortBy, goalFilter, milestoneFilter, statusFilter, typeFilter, categoryFilter, roadmapStatus })); } catch { /* storage unavailable */ }
  }, [sortBy, goalFilter, milestoneFilter, statusFilter, typeFilter, categoryFilter, roadmapStatus]);
  const milestoneGoal = useMemo(() => new Map(milestones.map(m => [m.id, m.parentGoalId])), [milestones]);
  // Milestones to pick from: those under the chosen goal, else all
  const milestoneChoices = useMemo(
    () => (goalFilter ? milestones.filter(m => m.parentGoalId === goalFilter) : milestones),
    [milestones, goalFilter],
  );
  const pickGoal = (id: number | null) => {
    setGoalFilter(id);
    // A milestone under another goal no longer fits
    if (id && milestoneFilter && milestoneGoal.get(milestoneFilter) !== id) setMilestoneFilter(null);
  };
  // New tasks started from a filtered board join the chosen milestone / goal
  const filterLink: Record<string, unknown> = milestoneFilter
    ? { parentMilestoneId: milestoneFilter, parentGoalId: milestoneGoal.get(milestoneFilter) ?? goalFilter ?? null }
    : goalFilter ? { parentGoalId: goalFilter } : {};
  const clearFilters = () => {
    setGoalFilter(null); setMilestoneFilter(null); setStatusFilter(''); setTypeFilter(''); setCategoryFilter(''); setRoadmapStatus(NO_ROADMAP_FILTERS);
  };
  const isTaskTab = tab === 'tasks' || tab === 'todos';
  // The status filter of the tab you're in
  const tabStatus: string = isTaskTab ? statusFilter : tab === 'goals' || tab === 'milestones' ? roadmapStatus[tab] : '';
  const hasGoalFilter = tab === 'tasks' || tab === 'milestones';
  // Milestones and tasks take their goal's category (a todo has no goal, so no category)
  const hasCategoryFilter = tab !== 'todos';
  const category = hasCategoryFilter ? categoryFilter : '';
  const inCategory = (goalId: number | null) => !category || (!!goalId && sameCategory(goalCategory.get(goalId) ?? '', category));
  const filtersSet = (hasGoalFilter && !!goalFilter) || (tab === 'tasks' && !!milestoneFilter) || !!tabStatus || (isTaskTab && !!typeFilter) || !!category;
  const goalPasses = (g: GoalEntry) => inCategory(g.id)
    && (!roadmapStatus.goals || normalizeRoadmapStatus(g.goalStatus) === roadmapStatus.goals);
  const milestonePasses = (m: MilestoneEntryData) =>
    (!goalFilter || m.parentGoalId === goalFilter) && inCategory(m.parentGoalId)
    && (!roadmapStatus.milestones || normalizeMilestoneRoadmapStatus(m.milestoneStatus, m.isCompleted) === roadmapStatus.milestones);
  const taskPasses = (t: TaskEntryData) => taskPassesFilter(t.customFields, {
    scope: tab === 'todos' ? 'todos' : 'all',
    goalId: goalFilter, milestoneId: milestoneFilter, status: statusFilter, taskType: typeFilter,
  }, milestoneGoal)
    && inCategory(t.parentGoalId ?? (t.parentMilestoneId ? milestoneGoal.get(t.parentMilestoneId) ?? null : null));
  const compact = useMediaQuery('(max-width: 768px)');
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    const p = pendingView.current;
    if (p && p.tab === tab) { pendingView.current = null; applyView(p); }
    else setQuery('');
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const sortOptions = PLAN_SORTS.filter(o => (o.value !== 'priority' && o.value !== 'type') || isTaskTab);
  const sort: PlanSort = sortOptions.some(o => o.value === sortBy) ? sortBy : 'newest';
  /* ── Saved views (encrypted private setting `planningViews`) ── */
  const { savePrivateSetting, loadPrivateSettings } = usePrivateSettings();
  const [savedViews, setSavedViews] = useState<SavedPlanView[]>([]);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  // Renaming the saved view that's showing: its id while the name box is open
  const [renamingId, setRenamingId] = useState<string | null>(null);
  useEffect(() => {
    loadPrivateSettings().then(map => setSavedViews(parseSavedViews(map.planningViews))).catch(() => {});
  }, [loadPrivateSettings]);
  const persistViews = (next: SavedPlanView[]) => {
    setSavedViews(next);
    savePrivateSetting('planningViews', next).catch(() => {});
  };

  const current: PlanViewState = {
    tab, view, query: query.trim(), sort,
    goalId: hasGoalFilter ? goalFilter : null,
    milestoneId: tab === 'tasks' ? milestoneFilter : null,
    status: tabStatus,
    taskType: isTaskTab ? typeFilter : '',
    category,
  };
  // How much is set — shown on the phone "Filters" button
  const activeCount = (current.query ? 1 : 0) + (sort !== 'newest' ? 1 : 0)
    + (current.goalId ? 1 : 0) + (current.milestoneId ? 1 : 0) + (current.status ? 1 : 0) + (current.taskType ? 1 : 0) + (current.category ? 1 : 0);
  const showFilters = tab === 'goals' ? orderedGoals.length > 0 : tab === 'milestones' ? orderedMilestones.length > 0
    : tasks.length > 0; // Tasks and its Todos view share the row (the Show pill switches between them)
  const activeSaved = savedViews.find(v => isSameView(v, current)) ?? null;
  const hasSetup = !!current.query || sort !== 'newest' || !!current.goalId || !!current.milestoneId || !!current.status || !!current.taskType || !!current.category;

  const applyView = (v: SavedPlanView) => {
    setQuery(v.query);
    setSortBy(v.sort);
    setGoalFilter(v.goalId);
    setMilestoneFilter(v.milestoneId);
    if (v.tab === 'goals' || v.tab === 'milestones') setPlanStatus(v.tab, v.status as RoadmapStatus | '');
    else setStatusFilter(knownStatus(v.status));
    setTypeFilter(v.taskType ?? '');
    setCategoryFilter(v.category ?? '');
    // List or Board stays the person's own choice for the tab: a saved view made while Board was the
    // default would otherwise switch the list back to the board
  };
  const openSaved = (id: string) => {
    const v = savedViews.find(x => x.id === id);
    if (!v) return;
    setNaming(false); setRenamingId(null);
    if (v.tab === tab) applyView(v);
    else { pendingView.current = v; navigate(PLAN_TAB_PATHS[v.tab]); }
  };
  const saveCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const others = savedViews.filter(v => v.name.toLowerCase() !== name.toLowerCase()); // same name = replace
    persistViews([...others, { id: crypto.randomUUID(), name, ...current }]);
    setNaming(false); setNewName('');
  };
  // Another saved view already called this (renaming never replaces one)
  const nameTaken = (name: string, id: string) => savedViews.some(v => v.id !== id && v.name.toLowerCase() === name.trim().toLowerCase());
  const startRename = () => {
    if (!activeSaved) return;
    setRenamingId(activeSaved.id); setNewName(activeSaved.name);
  };
  const cancelRename = () => { setRenamingId(null); setNewName(''); };
  const renameActive = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!renamingId || !name || nameTaken(name, renamingId)) return;
    persistViews(savedViews.map(v => (v.id === renamingId ? { ...v, name } : v)));
    cancelRename();
  };

  // Dragging to reorder only makes sense in the board's own order (filters
  // just hide cards, so they don't stop it)
  const refined = !!query.trim() || sort !== 'newest';

  /* ── Board cards ── */
  const milestoneTitles = useMemo(() => new Map(milestones.map(m => [m.id, m.title])), [milestones]);

  // Goal cards carry no milestone count, just the target date
  const goalItem = (g: GoalEntry): BoardItem => {
    return {
      id: g.id, title: g.title,
      image: avatarImage(entries.find(e => e.id === g.id)?.metadata as Record<string, unknown> | undefined),
      date: shortDate(g.targetDate),
      completed: normalizeRoadmapStatus(g.goalStatus) === 'completed',
    };
  };

  const milestoneChip = (done: boolean, ts: TaskEntryData[]) => {
    const p = milestoneProgress(done, ts.map(t => ({ done: t.isCompleted, counts: countsTowardProgress(t.customFields) })));
    return p && ts.some(t => countsTowardProgress(t.customFields)) ? { done: p.done, total: p.total } : undefined;
  };

  const milestoneItem = (m: MilestoneEntryData): BoardItem => {
    const ts = tasks.filter(t => t.parentMilestoneId === m.id);
    const goal = m.parentGoalId ? goalTitles.get(m.parentGoalId) : undefined;
    return {
      id: m.id, title: m.title,
      kicker: goal,
      date: shortDate(m.targetDate),
      // Ideas don't count, and a closed milestone is done in full (utils/planTable)
      progress: milestoneChip(m.isCompleted, ts),
      completed: m.isCompleted,
    };
  };

  const taskItem = (t: TaskEntryData): BoardItem => {
    const parent = t.parentMilestoneId ? milestoneTitles.get(t.parentMilestoneId)
      : t.parentGoalId ? goalTitles.get(t.parentGoalId) : undefined;
    const entry = entries.find(e => e.id === t.id);
    const title = (entry && stripHtml(entry.content).trim()) || builtinEntryName(t.customFields) || t.title;
    return {
      id: t.id, title: title.slice(0, 140),
      badge: PRIORITY_BADGE[t.priority],
      detail: [taskTypeOf(t.customFields), parent].filter(Boolean).join(' · ') || undefined,
      date: shortDate(t.customFields.deadline),
      estimate: estimateText(t.customFields as unknown as Record<string, unknown>),
      // A todo list shows how far along it is
      progress: checklistProgress(t.customFields),
      blockedBy: blockedByText(t.customFields as unknown as Record<string, unknown>, blockerTasks),
      completed: t.isCompleted,
    };
  };

  const goalRow = (g: GoalEntry): PlanRow => ({
    title: g.title, text: g.title, due: g.targetDate, priority: '', created: g.createdAt.getTime(),
  });
  const milestoneRow = (m: MilestoneEntryData): PlanRow => ({
    title: m.title, text: `${m.title} ${m.parentGoalId ? goalTitles.get(m.parentGoalId) ?? '' : ''}`,
    due: m.targetDate, priority: '', created: m.createdAt.getTime(),
  });
  const taskRow = (t: TaskEntryData): PlanRow => {
    const item = taskItem(t);
    return {
      title: item.title, text: `${item.title} ${item.detail ?? ''} ${item.badge?.label ?? ''}`,
      due: typeof t.customFields.deadline === 'string' ? t.customFields.deadline : '',
      priority: t.priority, typeRank: taskTypeRank(taskTypeOf(t.customFields), taskTypes), created: t.createdAt.getTime(),
    };
  };

  const shownGoals = searchAndSort(orderedGoals.filter(goalPasses), goalRow, query, sort);
  const shownMilestones = searchAndSort(orderedMilestones.filter(milestonePasses), milestoneRow, query, sort);
  const shownTasks = searchAndSort(sortedTasks.filter(taskPasses), taskRow, query, sort);
  const shownTodos = searchAndSort(sortedTodos.filter(taskPasses), taskRow, query, sort);
  /* Clear completed: deletes the completed tasks this tab is showing (its
     filters and search apply), after a second click to confirm */
  const completedShown = (tab === 'tasks' ? shownTasks : tab === 'todos' ? shownTodos : []).filter(t => t.isCompleted);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  useEffect(() => { setConfirmClear(false); }, [tab]);
  const clearCompleted = async () => {
    if (!confirmClear) { setConfirmClear(true); return; }
    setClearing(true);
    // 100 a request: any that fail come back with one note (deleteEntriesWithImages)
    await deleteEntriesWithImages(completedShown.map(t => t.id));
    setClearing(false);
    setConfirmClear(false);
  };
  const shownCount = tab === 'goals' ? shownGoals.length : tab === 'milestones' ? shownMilestones.length
    : tab === 'tasks' ? shownTasks.length : shownTodos.length;

  // A status filter shows just that column
  const goalColumns = GOAL_COLUMNS.filter(c => !roadmapStatus.goals || c.key === roadmapStatus.goals).map(c => ({
    ...c, items: shownGoals.filter(g => normalizeRoadmapStatus(g.goalStatus) === c.key).map(goalItem),
  }));
  const milestoneColumns = ROADMAP_COLUMNS.filter(c => !roadmapStatus.milestones || c.key === roadmapStatus.milestones).map(c => ({
    ...c, items: shownMilestones.filter(m => normalizeMilestoneRoadmapStatus(m.milestoneStatus, m.isCompleted) === c.key).map(milestoneItem),
  }));
  // The Tasks board's first working column reads "Tasks Planned" (all tasks or just the todos)
  const taskColumns = (list: TaskEntryData[], firstLabel?: string) => TASK_COLUMNS
    .filter(c => !statusFilter || c.key === statusFilter)
    .map(c => ({ ...c, label: c.key === 'todo' && firstLabel ? firstLabel : c.label,
      items: list.filter(t => taskStatusOf(t.customFields) === c.key).map(taskItem) }));

  /* ── List view: a table per tab (molecules/PlanTable, organisms/PlanningLists) ── */
  const today = toDateStr(new Date());
  const taskTitle = (t: TaskEntryData) => taskItem(t).title;
  const taskBlockedBy = (t: TaskEntryData) => blockedByText(t.customFields, blockerTasks);
  // The tick on a task row: done, or back to To do (rolling up to its milestone and goal, like the board)
  const toggleTask = (id: number, done: boolean) => void persistTaskStatus(id, done ? 'done' : 'todo');
  const tableProps = { today, accentColor, onOpen: openInJournal, onDelete: (id: number) => void handleDeleteEntry(id), onToggleTask: toggleTask };
  const shownTaskList = tab === 'todos' ? shownTodos : shownTasks;
  // "11 open · 2 late" / "7 goals · 2 due this month"
  const summary = (() => {
    if (isTaskTab) {
      const open = shownTaskList.filter(t => !t.isCompleted);
      const late = open.filter(t => { const d = dayOrNone(t.customFields.deadline); return !!d && d < today; }).length;
      return `${open.length} open${late ? ` · ${late} late` : ''}`;
    }
    const list = tab === 'goals'
      ? shownGoals.map(g => ({ due: dayOrNone(g.targetDate), done: normalizeRoadmapStatus(g.goalStatus) === 'completed' }))
      : shownMilestones.map(m => ({ due: dayOrNone(m.targetDate), done: m.isCompleted }));
    const dueSoon = list.filter(x => !x.done && x.due && x.due >= today && sameMonth(x.due, today)).length;
    const noun = tab === 'goals' ? (list.length === 1 ? 'goal' : 'goals') : (list.length === 1 ? 'milestone' : 'milestones');
    return `${list.length} ${noun}${dueSoon ? ` · ${dueSoon} due this month` : ''}`;
  })();

  if (isLoading || !isReady) {
    return (<ContentTemplate surface="canvas"><div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}><Spinner size={40} /></div></ContentTemplate>);
  }

  const addIn = (fields: Record<string, unknown>) => () => { if (activeAddTopic) newEntry(activeAddTopic.id, fields); };

  const searchEl = (
    <SearchBox $wide={compact}>
      <MaterialIcon $size={18} aria-hidden="true">search</MaterialIcon>
      <input type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder={`Search ${tab}`} aria-label={`Search ${tab}`} />
    </SearchBox>
  );
  const sortEl = (
    <SortBox>
      <MaterialIcon $size={18} aria-hidden="true">sort</MaterialIcon>
      <select value={sort} onChange={e => setSortBy(e.target.value as PlanSort)} aria-label="Sort">
        {sortOptions.map(o => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
      </select>
    </SortBox>
  );
  const showRow = savedViews.length > 0 || hasSetup || naming || showFilters;
  const taskStatusLabel = TASK_COLUMNS.find(c => c.key === statusFilter)?.label;
  const roadmapLabel = (tab === 'goals' ? GOAL_COLUMNS : ROADMAP_COLUMNS).find(c => c.key === roadmapStatus[tab as 'goals' | 'milestones'])?.label;
  // The ⋯ menu: the saved view showing (rename / delete), else save what's set
  const menuItems: ViewMenuItem[] = [];
  if (activeSaved) menuItems.push({ label: 'Rename view', icon: 'pencil', onSelect: startRename });
  else if (hasSetup) menuItems.push({ label: 'Save view', icon: 'bookmark', onSelect: () => setNaming(true) });
  if (filtersSet) menuItems.push({ label: 'Clear filters', icon: 'x', onSelect: clearFilters });
  if (activeSaved) menuItems.push({ label: 'Delete view…', icon: 'trash', danger: true, confirmLabel: `Delete “${activeSaved.name}”?`, onSelect: () => persistViews(savedViews.filter(v => v.id !== activeSaved.id)) });
  const doneNoun = completedShown.length === 1 ? (tab === 'todos' ? 'todo' : 'task') : tab;

  const categoryPick = hasCategoryFilter && (
    <FilterPick name="Category" value={category || 'All'} set={!!category}>
      <select aria-label="Category" value={category} onChange={e => setCategoryFilter(e.target.value)}>
        <option value="">All</option>
        {categories.map(c => <option key={c} value={c}>{c}</option>)}
      </select>
    </FilterPick>
  );

  const groupChoices = groupTab ? GROUP_CHOICES[groupTab] : null;
  const groupPick = view === 'list' && groupTab && groupChoices && (
    <FilterPick name="Group" value={groupChoices.find(c => c.value === groups[groupTab])?.label ?? 'None'} set={false}>
      <select aria-label="Group by" value={groups[groupTab]} onChange={e => setGroup(e.target.value)}>
        {groupChoices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
    </FilterPick>
  );

  // On Tasks (and its Todos view) Group, Category and Type sit in the ⋯ menu, to keep the row short
  const typePick = (
    <FilterPick name="Type" value={typeFilter || 'All'} set={!!typeFilter} grow={isTaskTab}>
      <select aria-label="Type" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
        <option value="">All</option>
        {taskTypes.map(t => <option key={t} value={t}>{t}</option>)}
      </select>
    </FilterPick>
  );
  const menuPicks = isTaskTab && showFilters ? (<>
    {groupPick}
    {tab === 'tasks' && categoryPick}
    {typePick}
  </>) : undefined;
  // "Todos" is a view everyone has: the tasks with no goal or milestone (the Show pill it replaces)
  const TODOS_VIEW = 'builtin:todos';
  const viewValue = tab === 'todos' && !activeSaved ? TODOS_VIEW : activeSaved?.id ?? '';
  const viewLabel = activeSaved?.name ?? (tab === 'todos' ? 'Todos' : isTaskTab ? 'All tasks' : 'None');
  const pickView = (value: string) => {
    if (value === TODOS_VIEW) navigate(PLAN_TAB_PATHS.todos);
    else if (value) openSaved(value);
    else if (tab === 'todos') navigate(PLAN_TAB_PATHS.tasks);
  };

  // On Tasks the ⋯ comes straight after the filter pills (it holds more of them), well away from
  // Clear completed at the row's end, so a reach for the filters never lands on Clear
  const viewMenu = <ViewMenu label="View options" heading={activeSaved ? 'Saved view' : undefined} items={menuItems} extra={menuPicks} />;

  const rowContent = (<>
              {showFilters && !isTaskTab && groupPick}
              {(savedViews.length > 0 || isTaskTab) && (
                <FilterPick name="View" value={viewLabel} set={!!activeSaved || tab === 'todos'}>
                  <select aria-label="Views" value={viewValue} onChange={e => pickView(e.target.value)}>
                    <option value="">{isTaskTab ? 'All tasks' : 'None'}</option>
                    {isTaskTab && <option value={TODOS_VIEW}>Todos</option>}
                    {savedViews.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </FilterPick>
              )}
              {showFilters && (tab === 'goals' || tab === 'milestones') && (<>
              {categoryPick}
              {tab === 'milestones' && (
                <FilterPick name="Goal" value={goals.find(g => g.id === goalFilter)?.title ?? 'All'} set={!!goalFilter}>
                  <select aria-label="Goal" value={goalFilter ?? ''} onChange={e => pickGoal(e.target.value ? Number(e.target.value) : null)}>
                    <option value="">All</option>
                    {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
                  </select>
                </FilterPick>
              )}
              <FilterPick name="Status" value={roadmapLabel ?? 'All'} set={!!roadmapStatus[tab]}>
                <select aria-label="Status" value={roadmapStatus[tab]} onChange={e => setPlanStatus(tab, e.target.value as RoadmapStatus | '')}>
                  <option value="">All</option>
                  {(tab === 'goals' ? GOAL_COLUMNS : ROADMAP_COLUMNS).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              </FilterPick>
              </>)}
              {showFilters && isTaskTab && (<>
              {tab === 'tasks' && (
                <>
                  <FilterPick name="Goal" value={goals.find(g => g.id === goalFilter)?.title ?? 'All'} set={!!goalFilter}>
                    <select aria-label="Goal" value={goalFilter ?? ''} onChange={e => pickGoal(e.target.value ? Number(e.target.value) : null)}>
                      <option value="">All</option>
                      {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
                    </select>
                  </FilterPick>
                  <FilterPick name="Milestone" value={milestoneChoices.find(m => m.id === milestoneFilter)?.title ?? 'All'} set={!!milestoneFilter}>
                    <select aria-label="Milestone" value={milestoneFilter ?? ''} onChange={e => setMilestoneFilter(e.target.value ? Number(e.target.value) : null)}>
                      <option value="">All</option>
                      {milestoneChoices.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
                    </select>
                  </FilterPick>
                </>
              )}
              <FilterPick name="Status" value={taskStatusLabel ?? 'All'} set={!!statusFilter}>
                <select aria-label="Status" value={statusFilter} onChange={e => setStatusFilter(e.target.value as TaskStatus | '')}>
                  <option value="">All</option>
                  {TASK_COLUMNS.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              </FilterPick>
              {viewMenu}
              </>)}
              <RowEnd>
                {naming ? (
                  <SaveForm onSubmit={saveCurrent}>
                    <input autoFocus value={newName} onChange={e => setNewName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Escape') { setNaming(false); setNewName(''); } }}
                      placeholder="Name this view" aria-label="Saved view name" maxLength={60} />
                    <ClearBtn type="submit" disabled={!newName.trim()}>Save</ClearBtn>
                    <ClearBtn type="button" onClick={() => { setNaming(false); setNewName(''); }}>Cancel</ClearBtn>
                  </SaveForm>
                ) : renamingId && activeSaved?.id === renamingId ? (
                  <SaveForm onSubmit={renameActive}>
                    <input autoFocus value={newName} onChange={e => setNewName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Escape') cancelRename(); }}
                      placeholder="Name this view" aria-label="New name for this view" maxLength={60} />
                    <ClearBtn type="submit" disabled={!newName.trim() || nameTaken(newName, renamingId)}
                      title={nameTaken(newName, renamingId) ? 'Another view already has this name' : undefined}>Rename</ClearBtn>
                    <ClearBtn type="button" onClick={cancelRename}>Cancel</ClearBtn>
                  </SaveForm>
                ) : (<>
                  {view === 'list' && shownCount > 0 && <Summary role="status">{summary}</Summary>}
                  {isTaskTab && completedShown.length > 0 && (
                    <PillButton type="button" $variant="neutral" disabled={clearing}
                      onClick={() => void clearCompleted()} onBlur={() => !clearing && setConfirmClear(false)}>
                      {clearing ? 'Clearing…' : confirmClear ? `Delete ${completedShown.length} completed ${doneNoun}?` : 'Clear completed'}
                      {!confirmClear && !clearing && <ClearCount>{completedShown.length}</ClearCount>}
                    </PillButton>
                  )}
                  {!(showFilters && isTaskTab) && viewMenu}
                </>)}
              </RowEnd>
</>);

  return (
    <ContentTemplate surface="canvas">
      <Page>
        <Inner>
          <Head>
            <Title>Planning</Title>
            <HeadActions>
              {compact ? (
                <FiltersToggle type="button" $open={filtersOpen} aria-expanded={filtersOpen} aria-controls="planning-filters"
                  onClick={() => setFiltersOpen(o => !o)}>
                  <MaterialIcon $size={18} aria-hidden="true">tune</MaterialIcon>
                  Filters
                  {activeCount > 0 && <CountBadge aria-label={`${activeCount} set`}>{activeCount}</CountBadge>}
                </FiltersToggle>
              ) : (<>{searchEl}{sortEl}</>)}
              <ViewSwitch role="group" aria-label="View">
                <ViewBtn type="button" $active={view === 'list'} aria-pressed={view === 'list'} aria-label="List view" title="List" onClick={() => setView('list')}>
                  <MaterialIcon $size={20}>list</MaterialIcon>
                </ViewBtn>
                <ViewBtn type="button" $active={view === 'board'} aria-pressed={view === 'board'} aria-label="Board view" title="Board" onClick={() => setView('board')}>
                  <MaterialIcon $size={20}>view_kanban</MaterialIcon>
                </ViewBtn>
              </ViewSwitch>
              {activeAddTopic && (
                // Smoked glass on the photo, like every page's main action (.page-action)
                <span className="page-action" style={{ display: 'contents' }}>
                  <PillButton type="button" $variant="solid" onClick={() => newEntry(activeAddTopic.id)}>
                    {addLabel}
                  </PillButton>
                </span>
              )}
            </HeadActions>
          </Head>

          <TabsRow><PlanningTabBar /></TabsRow>

          {!compact && showRow && <FilterRow role="group" aria-label={`Filter ${tab}`}>{rowContent}</FilterRow>}
          {compact && filtersOpen && (
            <FilterPanel id="planning-filters">
              {searchEl}
              {sortEl}
              {showRow && <FilterRow role="group" aria-label={`Filter ${tab}`}>{rowContent}</FilterRow>}
            </FilterPanel>
          )}

          <Body>
            {(refined || filtersSet) && shownCount === 0 && (view === 'list' || !!query.trim() || filtersSet) && (
              <NoMatch role="status">
                {query.trim() ? <>Nothing in {tab} matches “{query.trim()}”.</> : <>No {tab} match these filters.</>}
              </NoMatch>
            )}
            {tab === 'goals' && (orderedGoals.length === 0
              ? <EmptyState message="No goals found." submessage="Create a journal entry with the Goal topic to get started." />
              : view === 'board'
                ? <KanbanBoard columns={goalColumns} noun="goal" onOpen={openInJournal} timeTracking={false}
                    onMove={persistGoalStatus} onReorder={refined ? undefined : reorder('goals', orderedGoals)}
                    onAdd={key => addIn({ goalStatus: key })()} />
                : shownGoals.length > 0 && (
                  <GoalTable goals={shownGoals} milestones={milestones} tasks={tasks} categories={categories} group={groups.goals} {...tableProps} />
                ))}

            {tab === 'milestones' && (orderedMilestones.length === 0
              ? <EmptyState message="No milestones found." submessage="Create a journal entry with the Milestone topic to get started." />
              : view === 'board'
                ? <KanbanBoard columns={milestoneColumns} noun="milestone" onOpen={openInJournal} timeTracking={false}
                    onMove={persistMilestoneStatus} onReorder={refined ? undefined : reorder('milestones', orderedMilestones)}
                    onAdd={key => addIn({ ...milestoneFieldsForStatus(key), ...(goalFilter ? { parentGoalId: goalFilter } : {}) })()} />
                : shownMilestones.length > 0 && (
                  <MilestoneTable milestones={shownMilestones} allMilestones={orderedMilestones} goals={orderedGoals} tasks={tasks} categories={categories} group={groups.milestones} {...tableProps} />
                ))}

            {tab === 'tasks' && (tasks.length === 0
              ? <EmptyState message="No tasks found." submessage="Create a journal entry with the Task topic to get started." />
              : view === 'board'
                ? <KanbanBoard columns={taskColumns(shownTasks, 'Tasks Planned')} noun="task" onOpen={openInJournal}
                    onMove={persistTaskStatus} onReorder={refined ? undefined : reorder('tasks', sortedTasks)}
                    onAdd={key => addIn({ ...taskFieldsForStatus(key), ...filterLink })()} />
                : shownTasks.length > 0 && (
                  <TaskTable tasks={shownTasks} allTasks={tasks} goals={orderedGoals} milestones={orderedMilestones}
                    group={groups.tasks} titleOf={taskTitle} blockedByOf={taskBlockedBy} {...tableProps} />
                ))}

            {tab === 'todos' && (todos.length === 0
              ? <EmptyState message="No todos found." submessage="A todo is a task that isn’t linked to a goal or milestone." />
              : view === 'board'
                ? <KanbanBoard columns={taskColumns(shownTodos, 'Tasks Planned')} noun="todo" onOpen={openInJournal}
                    onMove={persistTaskStatus} onReorder={refined ? undefined : reorder('todos', sortedTodos)}
                    onAdd={key => addIn({ ...taskFieldsForStatus(key) })()} />
                : shownTodos.length > 0 && (
                  <TaskTable tasks={shownTodos} allTasks={todos} goals={orderedGoals} milestones={orderedMilestones}
                    group="none" titleOf={taskTitle} blockedByOf={taskBlockedBy} {...tableProps} />
                ))}
          </Body>
        </Inner>
      </Page>
    </ContentTemplate>
  );
}

/* ── Board order ── */

type PlanOrder = Partial<Record<PlanTabKey, number[]>>;
const NO_PLAN_ORDER: PlanOrder = {};

