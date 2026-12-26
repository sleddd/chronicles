import { useSealedDraft } from '../hooks/useSealedDraft.js';
import { moodSummary } from '../utils/moodFields.js';
import { useAiIsOn, useAiPrivacy } from '../hooks/useAiPrivacy.js';
import { AI_HIDDEN_META, loadAiPrivacy, reconcileAfterLoad, sealedCopyStored } from '../services/aiPrivacy.js';
import { showFlash } from '../services/flashNotice.js';
import { stampAiHidden } from '../utils/aiHiddenFlag.js';
import { QUICK_FINANCE_CHOICES, QuickFinance, type QuickFinanceKind } from '../components/organisms/QuickFinance.js';
import { DraftNote } from '../components/molecules/DraftNote.js';
import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { validEntryRows } from '../utils/entryRows.js';
import { duplicateEntryFields } from '../utils/entryDuplicate.js';
import { QUICK_PLACEHOLDER } from '../utils/quickPlaceholder.js';
import { useLocation, useNavigate } from 'react-router-dom';
import styled, { css, keyframes } from 'styled-components';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { PillButton } from '../components/atoms/PillButton.js';
import { faXmark } from '@fortawesome/free-solid-svg-icons';
import { AppTemplate } from '../components/templates/AppTemplate.js';
import { JournalTemplate, SidePanel, EditorPanel } from '../components/templates/JournalTemplate.js';
import { LoadingCenter } from '../components/atoms/LoadingCenter.js';
import { ViewTabs } from '../components/organisms/ViewTabs.js';
import { EntryList } from '../components/organisms/EntryList.js';
import { EntryForm, FIELDS_ROW_MAX, TASK_ROW_MAX } from '../components/organisms/EntryForm.js';
import { EntryBreadcrumb } from '../components/molecules/EntryBreadcrumb.js';
import { getEntryTrail } from '../utils/topicBreadcrumb.js';
import type { DictationControls } from '../components/organisms/Editor.js';
import { SearchPanel } from '../components/organisms/SearchPanel.js';
import { ShareModal } from '../components/organisms/ShareModal.js';
import { ConfirmDialog } from '../components/molecules/ConfirmDialog.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { toDateStr } from '../utils/dateUtils.js';
import { withMedicationChanges } from '../utils/healthChanges.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useUIStore } from '../stores/uiStore.js';
import { entries as entriesApi, topics as topicsApi, settings as settingsApi, doses as dosesApi, retryDelayMs } from '../services/api.js';
import { openStartupSettings } from '../services/privateSettings.js';
import { loadAiConfig } from '../services/aiAssistant.js';
import { uploadEntryImage, bestEffortDeleteImages, collectImageKeys, loadImageStorageConfig, type EntryImage } from '../services/imageStorage.js';
import { filterDeletableImageKeys } from '../utils/entryActions.js';
import { getOrCreateJournalTopic } from '../utils/getOrCreateJournalTopic.js';
import { stripHtml, builtinEntryName } from '../utils/stripHtml.js';
import { hasEntryData, prepareEntryForSave, prioritiesTitle } from '../utils/entrySave.js';
import type { RecipeFieldValues } from '../types/fields.js';
import { recipeShareHtml } from '../utils/recipeShareHtml.js';
import type { EncryptedPost } from '@shared/crypto/types';
import { featureFlagsFrom } from '../utils/featureFlags.js';
import { parseThemePreference } from '../utils/autoTheme.js';
import { defaultShoppingListTitle } from '../utils/kitchen.js';
import { ENTRIES_SEAL_MARKER, olderEntriesAllowed, resealOlderEntries, setOlderEntriesFromMarker } from '../services/entryReseal.js';
import { decryptEntriesInBatches } from '../utils/decryptEntries.js';
import { NAME_IN_TEXT_MARKER, moveNamesIntoTextOnce } from '../services/nameIntoText.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { AiInsights } from '../components/organisms/AiInsights.js';
import { useAiFeatureEnabled } from '../hooks/useAiReady.js';
import { useTimeStore } from '../stores/timeStore.js';
import { startTimer } from '../utils/timeTracking.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { NAV_COMPACT_QUERY } from '../styles/breakpoints.js';
import { useFocusTrap } from '../hooks/useFocusTrap.js';
import { topicKind } from '../utils/topicKind.js';

const NewEntryDateNote = styled.div`
  margin: 16px 20px 0;
  padding: 6px 0;
  font-family: var(--font-label);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-accent);
`;

const JournalDraftNote = styled(DraftNote)`
  margin: 16px 20px 0;
`;

/** The editor's unsaved writing (sealed as it's typed, services/drafts.ts) */
interface JournalDraft { entryId: number | null; topicId: number | null; content: string; fields: Record<string, unknown> }

const DateFilterBar = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 14px 20px;
  background: transparent;
  border: none;
  /* On the list pane's colour, no rule */
  background: var(--list-bg, var(--bg-app));
  border-radius: 0;
  font-family: var(--mono, ${({ theme }) => theme.fontFamily.mono});
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ink-3, ${({ theme }) => theme.colors.text});
`;

const DateFilterClear = styled.button`
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  font-family: var(--mono, ${({ theme }) => theme.fontFamily.mono});
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-3, ${({ theme }) => theme.colors.text});
  background: transparent;
  border: 1px solid var(--rule, ${({ theme }) => theme.colors.border});
  border-radius: 4px;
  cursor: pointer;
  &:hover { background: var(--paper-hover); }
`;

const editorExpandIn = keyframes`
  from { opacity: 0.6; transform: scale(0.985); }
  to   { opacity: 1;   transform: scale(1); }
`;

const backdropIn = keyframes`
  from { opacity: 0; }
  to   { opacity: 1; }
`;

/* Wraps the editor panel content. Full-screen focus overlay when expanded:
   in the journal only via the toolbar's Expand button; an entry opened from
   another view starts expanded (and clicking into its text re-expands it).
   Collapsed again on save/Escape/close. */
const EditorFocusWrap = styled.div<{ $expanded?: boolean; $modal?: boolean }>`
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;

  ${({ $expanded }) => $expanded && css`
    position: fixed;
    inset: 0;
    z-index: 100;
    background: var(--bg-app);
    animation: ${editorExpandIn} 160ms ease-out;
  `}

  /* Wide screens, an entry with fields (or opened from another page): not full
     width but a card the width of its fields, centred over the dimmed journal.
     A click on the dim does nothing — ×, Escape, Save or Delete close it. */
  ${({ $modal }) => $modal && css`
    position: fixed;
    inset: 0;
    z-index: 100;
    flex-direction: row;
    justify-content: center;
    align-items: flex-start;
    padding: 48px 24px;
    overflow: auto;
    background: rgba(0, 0, 0, 0.45);
    animation: ${backdropIn} 160ms ease-out;
  `}
`;

/* The entry itself in modal view: the editor's own surface, its own scroll inside */
const ModalCard = styled.div<{ $on: boolean; $max: string }>`
  display: ${({ $on }) => ($on ? 'flex' : 'contents')};
  flex-direction: column;
  width: 100%;
  /* Exactly as wide as the entry's own card (its fields beside their labels) */
  max-width: ${({ $max }) => $max};
  max-height: calc(100dvh - 96px);
  min-height: 0;
  background: var(--bg-editor, var(--bg-app));
  border-radius: 16px;
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  animation: ${editorExpandIn} 160ms ease-out;
  /* It takes focus only to hold it inside the dialog — no ring round the whole card */
  &:focus-visible { outline: none; }
`;


/* Title row, right side: the breadcrumb then the New entry pill. On phones
   the pill stays across from the title and the breadcrumb is hidden (the wrapper dissolves into the title row) */
const HeaderActions = styled.div`
  display: flex;
  align-items: center;
  gap: 28px;
  margin-left: auto;
  @media (max-width: 768px) { display: contents; }
`;

/* Phones: no breadcrumb for now */
const CrumbSlot = styled.div`
  min-width: 0;
  @media (max-width: 768px) { display: none; }
`;

/** Compact change-detection signature for the entry's image set. */
const imagesSig = (imgs: EntryImage[], featured: string | null) =>
  JSON.stringify([imgs.map(i => [i.key, i.focusX ?? 50, i.focusY ?? 50]), featured]);


/* The editor's wrapper: the modal card when it shows as one, else flattened
   away (display: contents), so switching never remounts the editor */
function ModalSlot({ modal, cardRef, label, maxWidth, children }: {
  modal: boolean;
  maxWidth: string;
  cardRef: React.RefObject<HTMLDivElement | null>;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <ModalCard ref={cardRef} $on={modal} $max={maxWidth} role={modal ? 'dialog' : undefined}
      aria-modal={modal ? true : undefined} aria-label={modal ? label : undefined} tabIndex={modal ? -1 : undefined}>
      {children}
    </ModalCard>
  );
}

export function JournalView() {
  const { isUnlocked, decryptPosts, encryptPost, encryptNewPost, encryptBytes, decryptBytes } = useEncryption();
  const {
    decryptedEntries, setDecryptedEntries, setRawEntries,
    topics, setTopics, setFeatureFlags, isInitialized, setLoading, isLoading,
    addDecryptedEntry, updateDecryptedEntry, removeEntry,
  } = useEntriesStore();
  const selectedEntryId = useUIStore(s => s.selectedEntryId);
  const setSelectedEntryId = useUIStore(s => s.setSelectedEntryId);
  const showMobileEditor = useUIStore(s => s.showMobileEditor);
  const setShowMobileEditor = useUIStore(s => s.setShowMobileEditor);
  const aiInsightsOn = useAiFeatureEnabled('aiInsights');
  const viewMode = useUIStore(s => s.viewMode);
  // Topic filter (from a row's topic label or the search panel) — shown as a bar with Clear
  const selectedTopicId = useUIStore(s => s.selectedTopicId);
  const setSelectedTopicId = useUIStore(s => s.setSelectedTopicId);
  const setViewMode = useUIStore(s => s.setViewMode);
  const topicCustomFields = useUIStore(s => s.topicCustomFields);
  const setAccentColor = useUIStore(s => s.setAccentColor);
  const setTopicCustomFields = useUIStore(s => s.setTopicCustomFields);
  const imagesEnabled = useUIStore(s => s.imagesEnabled);
  const imagesConfigured = useUIStore(s => s.imagesConfigured);
  const setImagesEnabled = useUIStore(s => s.setImagesEnabled);
  const setImagesConfigured = useUIStore(s => s.setImagesConfigured);
  const imagesReady = imagesEnabled && imagesConfigured;
  const navigate = useNavigate();

  const setSelectedDate = useUIStore(s => s.setSelectedDate);
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [editorContent, setEditorContent] = useState('');
  const [editorTopicId, setEditorTopicId] = useState<number | null>(null);
  const [customFields, setCustomFields] = useState<Record<string, unknown>>({});
  const [widgetType, setWidgetType] = useState<string | null>(null);
  const [entryImages, setEntryImages] = useState<EntryImage[]>([]);
  const [featuredKey, setFeaturedKey] = useState<string | null>(null);
  // "Hide from AI" (the In-App AI row's checkbox), only offered while an AI is on
  const [aiHidden, setAiHidden] = useState(false);
  // Unticked in this editor, for the entry it shows. Only then does a save say
  // "shared again": an editor left open must not undo a Hide made on another device
  const aiHiddenTouchedRef = useRef(false);
  const aiIsOn = useAiIsOn();
  const aiPrivacy = useAiPrivacy();
  const [imageUploading, setImageUploading] = useState(false);
  const [imageError, setImageError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const loadedStateRef = useRef({ content: '', customFields: '{}', images: imagesSig([], null) });
  /* Saving a new entry safely. The entry the editor writes to is kept here and
     set the moment a create returns, so the next save updates it instead of
     creating a second copy. Every save (autosave, wellness autosave, Save) runs
     through one queue, one at a time. A save queued for an entry the editor
     has since left (closed, switched, saved) is dropped: editSessionRef moves
     on whenever the editor shows another entry or a blank new one. */
  const entryIdRef = useRef<number | null>(null);
  const editSessionRef = useRef(0);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runSave = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = saveQueueRef.current.then(fn, fn);
    saveQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);
  /* What the editor shows: 'e<id>', or 'new:<topic>:<fields>' for a blank new
     entry. The load effect switches only when this changes — reloading on every
     store update would overwrite what's being typed with the last saved copy. */
  const shownRef = useRef<string | null>(null);
  const dictationControlRef = useRef<DictationControls | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  // Set when arriving from the calendar's "Add" button — the next created entry is dated to this day (YYYY-MM-DD)
  const [pendingEntryDate, setPendingEntryDate] = useState<string | null>(null);
  // On arrival the entry-load effect may still run once with a stale selectedEntryId from the store;
  // this flag makes that first run skip clearing the pending date
  const calendarArrivalRef = useRef(false);
  const location = useLocation();
  /* Opened from another view (router state `from`) = "edit view": the editor
     starts full width, the list shows only the edited entry's topic, and Save
     returns to that view. Plain /journal keeps the full list. */
  const originPath = (location.state as { from?: string } | null)?.from;
  // A new entry started from a list page ("New entry") arrives with its topic
  // preset; kept here so the editor reset for "no entry selected" keeps it
  const [pendingNewTopicId, setPendingNewTopicId] = useState<number | null>(null);
  // …and its preset fields (a Planning board column's status)
  const [pendingNewFields, setPendingNewFields] = useState<Record<string, unknown> | null>(null);
  // Bill / Spending picked in a new entry's topic picker (Finance on): Budget & bills' own form
  const financeOn = useEntriesStore(s => s.featureFlags.financeEnabled === true);
  const [financeForm, setFinanceForm] = useState<QuickFinanceKind | null>(null);
  useEffect(() => { setFinanceForm(null); }, [selectedEntryId]);

  useEffect(() => {
    if (originPath) setEditorExpanded(true);
    else { setPendingNewTopicId(null); setPendingNewFields(null); } // left edit view — later blank entries start topic-less
  }, [location.key]);

  // Topic filter the journal had before edit view took over, restored after
  const preEditTopicRef = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const ui = useUIStore.getState();
    if (originPath && editorTopicId) {
      if (preEditTopicRef.current === undefined) preEditTopicRef.current = ui.selectedTopicId;
      ui.setSelectedTopicId(editorTopicId);
    } else if (!originPath && preEditTopicRef.current !== undefined) {
      ui.setSelectedTopicId(preEditTopicRef.current);
      preEditTopicRef.current = undefined;
    }
  }, [originPath, editorTopicId]);
  useEffect(() => () => {
    if (preEditTopicRef.current !== undefined) useUIStore.getState().setSelectedTopicId(preEditTopicRef.current);
  }, []);

  useEffect(() => {
    const state = location.state as { newEntry?: number; newEntryDate?: string; newEntryTopicId?: number; newEntryFields?: Record<string, unknown>; from?: string } | null;
    // The logo (home): a fresh blank entry, even when the journal is already open
    if (state?.newEntry) {
      // Clearing the router state waits too: it drops a preset topic, which would blank the editor early
      let current = true;
      leaveForNewEntryRef.current(() => {
        setPendingEntryDate(null);
        setPendingNewTopicId(null);
        setPendingNewFields(null);
        setEditorExpanded(false);
        navigate(location.pathname, { replace: true, state: null });
      }, () => current);
      return () => { current = false; };
    }
    if (state?.newEntryTopicId) {
      setSelectedEntryId(null);
      setPendingNewTopicId(state.newEntryTopicId);
      setPendingNewFields(state.newEntryFields ?? null);
      setShowMobileEditor(true);
      navigate(location.pathname, { replace: true, state: state.from ? { from: state.from } : null });
      return;
    }
    if (state?.newEntryDate) {
      const dateStr = state.newEntryDate;
      calendarArrivalRef.current = true;
      setSelectedEntryId(null);
      setPendingEntryDate(dateStr);
      setSelectedDate(new Date(dateStr + 'T00:00:00'));
      setViewMode('date');
      setShowMobileEditor(true);
      // Keep the origin view so the breadcrumb can still lead back to it
      navigate(location.pathname, { replace: true, state: state.from ? { from: state.from } : null });
    }
  }, [location.state]);

  // The journal opens on today (the Today tab) with a blank new entry in the
  // editor — phones show the entry list first — unless you arrive to edit an
  // entry from another view, which opens the editor
  useEffect(() => {
    const state = location.state as { from?: string; newEntryTopicId?: number; newEntryDate?: string; newEntry?: number } | null;
    if (state?.from || state?.newEntryTopicId || state?.newEntryDate || state?.newEntry) return;
    const ui = useUIStore.getState();
    ui.setSelectedEntryId(null);
    ui.setShowMobileEditor(false);
    if (ui.viewMode !== 'date') {
      ui.setSelectedDate(new Date());
      ui.setViewMode('date');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filterTopic = selectedTopicId != null ? topics.find(t => t.id === selectedTopicId) ?? null : null;

  const isWellnessEntry = useMemo(() => {
    if (!editorTopicId) return false;
    return topics.find(t => t.id === editorTopicId)?.name?.toLowerCase() === 'wellness';
  }, [editorTopicId, topics]);

  // Recipes share their formatted fields (name, ingredients, method) — and are
  // exempt from the images-block-share rule since the photo itself never leaves
  const isRecipeEntry = useMemo(() => {
    if (!editorTopicId) return false;
    const name = topics.find(t => t.id === editorTopicId)?.name?.toLowerCase();
    return name === 'recipe' || name === 'recipes';
  }, [editorTopicId, topics]);

  // Wellness auto-save: saves without closing the editor
  const wellnessAutoDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wellnessAutoSaveDoRef = useRef<() => Promise<void>>(async () => {});
  wellnessAutoSaveDoRef.current = async () => {
    if (!editorTopicId) return;
    const session = editSessionRef.current;
    const selectedEntryId = entryIdRef.current;
    const metadata: Record<string, unknown> = { _taxonomyId: editorTopicId };
    if (widgetType) metadata._widgetType = widgetType;
    if (Object.keys(customFields).length > 0) metadata._customFields = customFields;
    if (entryImages.length > 0) {
      metadata._images = entryImages;
      if (featuredKey) metadata._featuredKey = featuredKey;
    }
    stampAiHidden(metadata, aiHidden, aiHiddenTouchedRef.current);
    const hasText = !!stripHtml(editorContent).trim();
    let finalContent = editorContent;
    if (!hasText) {
      const w = (customFields.waterGlasses as number) || 0;
      const g = (customFields.waterGoal as number) || 8;
      const s = (customFields.sleepHours as number) || 0;
      const parts = [w > 0 ? `${w}/${g} glasses` : '', moodSummary(customFields), s > 0 ? `${s}h sleep` : ''].filter(Boolean);
      finalContent = `<p>${parts.join(' · ') || 'Wellness check-in'}</p>`;
    }
    try {
      const encrypted = selectedEntryId
        ? { ...(await encryptPost(selectedEntryId, finalContent, metadata)), id: selectedEntryId }
        : await encryptNewPost(finalContent, metadata);
      if (selectedEntryId) {
        await entriesApi.update(selectedEntryId, {
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          taxonomyIds: [editorTopicId],
        });
        updateDecryptedEntry(selectedEntryId, { content: finalContent, metadata });
      } else {
        const result = await entriesApi.create({
          id: encrypted.id,
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          isEncrypted: true, taxonomyIds: [editorTopicId],
        });
        addDecryptedEntry({ id: result.id as number, content: finalContent, metadata, isEncrypted: true,
          createdAt: new Date(result.createdAt as string), updatedAt: new Date((result.updatedAt || result.createdAt) as string) });
        if (editSessionRef.current === session) adoptCreatedEntry(result.id as number);
      }
      // Saved: the general autosave has nothing left to write
      if (editSessionRef.current === session) {
        loadedStateRef.current = { content: editorContent, customFields: JSON.stringify(customFields), images: imagesSig(entryImages, featuredKey) };
      }
    } catch (err) { console.error('Wellness auto-save failed:', err); }
  };

  /* A save just created the entry being written: keep editing it (no reload —
     the editor already shows it, and may hold newer typing) */
  const adoptCreatedEntry = (newId: number) => {
    entryIdRef.current = newId;
    shownRef.current = `e${newId}`;
    setPendingNewTopicId(null);
    setPendingNewFields(null);
    setSelectedEntryId(newId);
  };

  const scheduleWellnessAutoSave = useCallback(() => {
    if (wellnessAutoDebounceRef.current) clearTimeout(wellnessAutoDebounceRef.current);
    const session = editSessionRef.current;
    wellnessAutoDebounceRef.current = setTimeout(() => {
      wellnessAutoDebounceRef.current = null;
      void runSave(async () => { if (editSessionRef.current === session) await wellnessAutoSaveDoRef.current(); });
    }, 600);
  }, [runSave]);

  /** An entry's fields as last saved (null for a new entry) */
  const savedFieldsOf = (id: number | null): Record<string, unknown> | null => {
    if (id == null) return null;
    const e = useEntriesStore.getState().decryptedEntries.find(x => x.id === id);
    return (((e?.metadata as Record<string, unknown>)?._customFields as Record<string, unknown>) ?? {});
  };

  // Auto-save: fires 3s after user stops editing, saves in place without closing the editor
  const editorFields = customFields;
  // Resolves to false only when there was something to save and it couldn't be saved
  const autoSaveDoRef = useRef<(fill?: { content: string; fields: Record<string, unknown> }) => Promise<boolean>>(async () => true);
  // `fill`: what a Start timer press saves when nothing was typed yet (a dated name)
  autoSaveDoRef.current = async (fill) => {
    const customFields = fill ? { ...editorFields, ...fill.fields } : editorFields;
    const session = editSessionRef.current;
    const selectedEntryId = entryIdRef.current;
    const currentContent = fill ? fill.content : editorContent;
    const currentFields = JSON.stringify(customFields);
    const currentImages = imagesSig(entryImages, featuredKey);
    if (
      currentContent === loadedStateRef.current.content &&
      currentFields === loadedStateRef.current.customFields &&
      currentImages === loadedStateRef.current.images
    ) return true;
    const hasText = !!stripHtml(currentContent).trim();
    const hasDrawing = currentContent.includes('data-type="drawing"');
    const hasFieldData = Object.keys(customFields).length > 0;
    if (!hasText && !hasDrawing && entryImages.length === 0 && !hasFieldData) return true;

    // No topic picked: saved under Journal, but not shown as picked — the picker keeps
    // asking ("choose a topic") until one is chosen
    let effectiveTopicId = editorTopicId;
    if (!effectiveTopicId) effectiveTopicId = await getOrCreateJournalTopic();
    // Shopping lists have no text area — give an untitled one its dated title
    let contentToSave = currentContent;
    const autoTopicName = topics.find(t => t.id === effectiveTopicId)?.name.toLowerCase();
    if (!hasText && !hasDrawing && autoTopicName === 'shopping list') {
      contentToSave = `<p>${defaultShoppingListTitle()}</p>`;
      setEditorContent(contentToSave);
    } else if (!hasText && !hasDrawing && autoTopicName === 'priorities') {
      // …and a Priorities list "Priorities: 10/18/2026"
      contentToSave = `<p>${prioritiesTitle()}</p>`;
      setEditorContent(contentToSave);
    }
    // A medication records what changed (dose, started / stopped…) as it saves
    let fieldsToSave = customFields;
    if (autoTopicName === 'medication') {
      fieldsToSave = withMedicationChanges(savedFieldsOf(selectedEntryId), customFields, toDateStr(new Date()));
      if (fieldsToSave !== customFields) setCustomFields(prev => ({ ...prev, _changes: fieldsToSave._changes }));
    }
    const metadata: Record<string, unknown> = {};
    if (effectiveTopicId) metadata._taxonomyId = effectiveTopicId;
    if (widgetType) metadata._widgetType = widgetType;
    if (Object.keys(fieldsToSave).length > 0) metadata._customFields = fieldsToSave;
    if (entryImages.length > 0) {
      metadata._images = entryImages;
      if (featuredKey) metadata._featuredKey = featuredKey;
    }
    stampAiHidden(metadata, aiHidden, aiHiddenTouchedRef.current);
    try {
      const encrypted = selectedEntryId
        ? { ...(await encryptPost(selectedEntryId, contentToSave, metadata)), id: selectedEntryId }
        : await encryptNewPost(contentToSave, pendingEntryDate ? { ...metadata, _createdAt: new Date(pendingEntryDate + 'T12:00:00').toISOString() } : metadata);
      if (selectedEntryId) {
        await entriesApi.update(selectedEntryId, {
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          taxonomyIds: effectiveTopicId ? [effectiveTopicId] : [],
        });
        updateDecryptedEntry(selectedEntryId, { content: contentToSave, metadata });
      } else {
        const result = await entriesApi.create({
          id: encrypted.id,
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          isEncrypted: true, taxonomyIds: effectiveTopicId ? [effectiveTopicId] : [],
          ...(pendingEntryDate ? { createdAt: new Date(pendingEntryDate + 'T12:00:00').toISOString() } : {}),
        });
        const newId = result.id as number;
        addDecryptedEntry({ id: newId, content: contentToSave, metadata, isEncrypted: true,
          createdAt: new Date(result.createdAt as string), updatedAt: new Date((result.updatedAt || result.createdAt) as string) });
        // The editor moved on while this was saving: the entry exists, but don't pull the editor back to it
        if (editSessionRef.current !== session) return true;
        setPendingEntryDate(null);
        adoptCreatedEntry(newId);
      }
      if (editSessionRef.current !== session) return true;
      loadedStateRef.current = { content: contentToSave, customFields: JSON.stringify(fieldsToSave), images: currentImages };
      setLastSavedAt(new Date());
      return true;
    } catch (err) {
      console.error('Auto-save failed:', err);
      return false;
    }
  };

  useEffect(() => {
    const session = editSessionRef.current;
    const timer = setTimeout(() => {
      autoSaveTimerRef.current = null;
      // Runs after any save in progress, with the editor's state at that moment
      void runSave(async () => { if (editSessionRef.current === session) await autoSaveDoRef.current(); });
    }, 3000);
    autoSaveTimerRef.current = timer;
    return () => clearTimeout(timer);
  }, [editorContent, customFields, entryImages, featuredKey, aiHidden, runSave]);

  /** Save what's waiting for the autosave now, before the editor shows something else.
   *  False when it couldn't be saved: the editor should stay on it then. */
  const savePendingEdits = useCallback(async (): Promise<boolean> => {
    const session = editSessionRef.current;
    if (wellnessAutoDebounceRef.current) {
      clearTimeout(wellnessAutoDebounceRef.current);
      wellnessAutoDebounceRef.current = null;
      await runSave(async () => { if (editSessionRef.current === session) await wellnessAutoSaveDoRef.current(); });
    }
    if (autoSaveTimerRef.current) { clearTimeout(autoSaveTimerRef.current); autoSaveTimerRef.current = null; }
    // Asked for even with no autosave waiting: an earlier one may have failed (nothing new is a no-op)
    return runSave(async () => editSessionRef.current !== session || autoSaveDoRef.current());
  }, [runSave]);

  /* × / Escape on the full-width editor: in edit view (opened from another
     page) it closes the entry and returns there, like Save; in the plain
     journal it just collapses back to the list + editor layout. */
  const collapseEditor = () => {
    setEditorExpanded(false);
    if (originPath) {
      setShowMobileEditor(false);
      navigate(originPath);
    }
  };
  /* Modal view: on wide screens an expanded entry with fields (a task, meal, goal,
     a topic with fields of the person's own) — opened from another page or with
     the journal's Expand — shows as a card the width of its fields over the dimmed
     journal, with a × to dismiss it. Text-only writing (Journal, a plain topic)
     keeps the full width; phones / tablets full screen. */
  const wide = !useMediaQuery(NAV_COMPACT_QUERY);
  const editorTopicName = topics.find(t => t.id === editorTopicId)?.name;
  const editorKind = topicKind(editorTopicName);
  const hasFields = !!editorKind
    || (editorTopicId != null && (topicCustomFields[editorTopicId]?.length ?? 0) > 0);
  const asModal = wide && editorExpanded && hasFields;
  const modalRef = useRef<HTMLDivElement>(null);
  // No Escape of its own (the journal's Escape closes it); the editor keeps its own focus
  useFocusTrap(modalRef, asModal, undefined, { autoFocus: false });
  /* …but focus must be in the card: opened with Expand, the Expand button leaves the
     page and focus drops to <body>. Then the card itself takes it (tabIndex -1), so Tab
     starts inside it and a screen reader is in the dialog */
  useEffect(() => {
    if (!asModal) return;
    const frame = requestAnimationFrame(() => {
      const card = modalRef.current;
      if (card && !card.contains(document.activeElement)) card.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [asModal]);

  const collapseEditorRef = useRef(collapseEditor);
  collapseEditorRef.current = collapseEditor;

  useEffect(() => {
    if (!editorExpanded) return;
    // An Escape a pop-up inside the editor already used (a menu, the Time panel, a
    // name box) closes only that, never the whole entry. The writing area marks every
    // Escape handled (ProseMirror) though nothing there uses it, so that mark doesn't count
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      const inEditor = e.target instanceof Element && !!e.target.closest('.ProseMirror');
      if (e.defaultPrevented && !inEditor) return;
      collapseEditorRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editorExpanded]);

  /* Mirror the expanded state into uiStore so AppTemplate hides the mobile
     chrome — otherwise the fixed overlay is trapped in MainColumn's transform
     containing block and sits behind/beside the mobile nav. */
  useEffect(() => {
    const { setEditorFocusMode, setMobileNavOpen } = useUIStore.getState();
    setEditorFocusMode(editorExpanded);
    if (editorExpanded) setMobileNavOpen(false);
    return () => setEditorFocusMode(false);
  }, [editorExpanded]);

  useEffect(() => {
    if (!isUnlocked || isInitialized) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const load = async () => {
      setLoading(true);
      try {
        const [rawEntries, topicsData, settingsData] = await Promise.all([
          entriesApi.getAll(), topicsApi.getAll(), settingsApi.getAll(),
        ]);
        // Dose records sealed before they were bound to their day are re-saved, once
        void dosesApi.resealOlder().catch(() => { /* tried again next session */ });
        // Apply saved theme settings
        // Sealed settings opened (each bound to its key); pre-v2 ones re-sealed once
        const { map: settingsMap, sealed } = await openStartupSettings(settingsData, decryptBytes, encryptBytes);
        if (typeof settingsMap.accentColor === 'string') setAccentColor(settingsMap.accentColor);
        // No saved theme = the account default, dark
        useUIStore.getState().setThemePreference(parseThemePreference(settingsMap.themeMode) ?? 'dark');
        if (settingsMap.topicCustomFields && typeof settingsMap.topicCustomFields === 'object' && !Array.isArray(settingsMap.topicCustomFields)) {
          setTopicCustomFields(settingsMap.topicCustomFields as import('../types/userFields.js').TopicCustomFields);
        }
        if (settingsMap.topicHideText && typeof settingsMap.topicHideText === 'object' && !Array.isArray(settingsMap.topicHideText)) {
          useUIStore.getState().setTopicHideText(settingsMap.topicHideText as Record<number, boolean>);
        }
        // Editor-affecting settings the shared init hook loads — must load here
        // too or wellness period/flow and calendar-sync fields vanish when the
        // app initializes via /journal
        if (typeof settingsMap.cycleTrackingEnabled === 'boolean') useUIStore.getState().setCycleTrackingEnabled(settingsMap.cycleTrackingEnabled);
        useUIStore.getState().setIcsIncludeDetails(settingsMap.icsIncludeDetails === true);
        useUIStore.getState().setIcsFeedEnabled(settingsMap.icsFeedEnabled === true);
        if (typeof settingsMap.calendarSyncEnabled === 'boolean') useUIStore.getState().setCalendarSyncEnabled(settingsMap.calendarSyncEnabled);
        if (typeof settingsMap.displayName === 'string') useUIStore.getState().setDisplayName(settingsMap.displayName);
        // Entry images are opt-in (default false); credentials are a master-key-encrypted setting
        if (typeof settingsMap.imagesEnabled === 'boolean') setImagesEnabled(settingsMap.imagesEnabled);
        loadImageStorageConfig(sealed('imageStorageConfig'), decryptBytes)
          .then(setImagesConfigured)
          .catch(() => setImagesConfigured(false));
        // AI provider credentials — also a master-key-encrypted setting
        void loadAiConfig(sealed('aiConfig'), decryptBytes);
        // What AI may not see (this loader runs instead of useInitializeData when the journal is the first page)
        loadAiPrivacy(settingsMap.aiPrivacySealed, settingsMap.aiPrivacy, sealedCopyStored(settingsData));
        // Feature flags (must be set before setTopics so filtering works);
        // never-saved flags default to enabled, same as useInitializeData
        setFeatureFlags(featureFlagsFrom(settingsMap));
        setTopics(topicsData);
        const encrypted: EncryptedPost[] = validEntryRows(rawEntries).map(e => ({
          id: e.id as number,
          contentEncrypted: (e.contentEncrypted as string) || null,
          contentIv: (e.contentIv as string) || null,
          metadataEncrypted: (e.metadataEncrypted as string) || null,
          metadataIv: (e.metadataIv as string) || null,
          isEncrypted: e.isEncrypted as boolean,
          content: e.content as string | undefined,
          metadata: e.metadata as Record<string, unknown> | undefined,
          createdAt: new Date(e.createdAt as string),
          updatedAt: new Date((e.updatedAt || e.createdAt) as string),
        }));
        setRawEntries(encrypted);

        // Older entry formats open only until this account is past the move to v3
        setOlderEntriesFromMarker(sealed(ENTRIES_SEAL_MARKER) !== undefined);
        // A batch at a time, newest first, so the page stays responsive; a failed one keeps a placeholder
        const decrypted = await decryptEntriesInBatches(encrypted, decryptPosts, () => cancelled);
        if (!decrypted) return;
        setDecryptedEntries(decrypted);
        reconcileAfterLoad(decrypted);
        // Once per account: re-save older entries bound to their id, then mark it done
        const resealed = olderEntriesAllowed()
          ? resealOlderEntries(decrypted, encryptPost, encryptBytes)
            .catch(err => console.warn('Entries will be re-sealed at the next load:', err instanceof Error ? err.message : err))
          : Promise.resolve();
        // Once per account, after that: every name-led entry's name becomes its text's first line
        if (settingsMap[NAME_IN_TEXT_MARKER] !== true) {
          void resealed.then(() => moveNamesIntoTextOnce(decrypted, topicsData, useUIStore.getState().topicCustomFields, encryptPost))
            .catch(err => console.warn('Names will be moved into their text at the next load:', err instanceof Error ? err.message : err));
        }
        setLoading(false);
      } catch (err) {
        // Transient failure (rate limit, server restart, network): keep the
        // loading state and retry with backoff (honoring Retry-After) rather
        // than showing an empty journal, which reads as data loss
        const delay = retryDelayMs(err, attempt++);
        console.error(`Failed to load, retrying in ${Math.round(delay / 1000)}s:`, err);
        if (!cancelled) retryTimer = setTimeout(load, delay);
      }
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [isUnlocked, isInitialized]);

  /** Show a blank new entry (optionally with a preset topic and fields) */
  const showBlankEntry = useCallback((topicId: number | null = null, fields: Record<string, unknown> | null = null) => {
    editSessionRef.current++;
    entryIdRef.current = null;
    shownRef.current = `new:${topicId}:${JSON.stringify(fields ?? {})}`;
    setEditorContent('');
    setEditorTopicId(topicId);
    setCustomFields(fields ?? {});
    setWidgetType(null);
    setEntryImages([]);
    setFeaturedKey(null);
    setAiHidden(false);
    aiHiddenTouchedRef.current = false;
    setImageError('');
    // A preset (board column status) isn't an edit — nothing to save yet
    loadedStateRef.current = { content: '', customFields: JSON.stringify(fields ?? {}), images: imagesSig([], null) };
    setLastSavedAt(null);
  }, []);

  /** Whether the editor holds anything that isn't saved yet */
  const hasUnsavedEdits = () => {
    const saved = loadedStateRef.current;
    return editorContent !== saved.content || JSON.stringify(customFields) !== saved.customFields
      || imagesSig(entryImages, featuredKey) !== saved.images;
  };

  /** New entry: a blank editor, once what's being written is saved (it stays open, with a note,
   *  when it can't be). `then` runs with the switch; `wanted` says whether it's still asked for. */
  const leaveForNewEntry = (then?: () => void, wanted: () => boolean = () => true) => {
    const show = () => {
      setSelectedEntryId(null);
      showBlankEntry();
      setShowMobileEditor(true);
      then?.();
    };
    if (!hasUnsavedEdits()) { show(); return; }
    const session = editSessionRef.current;
    void savePendingEdits().then(ok => {
      if (!wanted() || editSessionRef.current !== session) return;
      if (ok) show();
      else showFlash('Couldn’t save this entry, so it’s still open. Try New again in a moment.');
    });
  };
  // Read by the keyboard shortcuts and the router-state effect, which outlive a render
  const leaveForNewEntryRef = useRef(leaveForNewEntry);
  leaveForNewEntryRef.current = leaveForNewEntry;

  // AI insights' "Write about this": a new Journal entry that opens with the
  // prompt as its first line. Like a preset, it isn't an edit yet — nothing is
  // saved until something is written under it
  const writeFromPrompt = useCallback((prompt: string) => {
    const html = `<p>${prompt.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p><p></p>`;
    setSelectedEntryId(null);
    showBlankEntry();
    setEditorContent(html);
    loadedStateRef.current = { ...loadedStateRef.current, content: html };
    setShowMobileEditor(true);
  }, [showBlankEntry, setSelectedEntryId, setShowMobileEditor]);

  // Unsaved writing survives the session ending under it (the server expired
  // it, 15 minutes away, a reload): sealed a moment after each change, offered
  // back after the next sign-in. Once the entry is saved there is nothing to
  // keep, and the stored draft goes (services/drafts.ts)
  const draft = useSealedDraft<JournalDraft>('journal', () => {
    const saved = loadedStateRef.current;
    const fields = JSON.stringify(customFields);
    if (editorContent === saved.content && fields === saved.customFields) return null;
    if (!editorContent && fields === '{}') return null;
    return { entryId: entryIdRef.current, topicId: editorTopicId, content: editorContent, fields: customFields };
  }, [editorContent, customFields, editorTopicId, lastSavedAt]);
  const restoreDraft = () => {
    if (!draft.found) return;
    const d = draft.found.value;
    const entry = d.entryId != null ? decryptedEntries.find(e => e.id === d.entryId) : undefined;
    const meta = (entry?.metadata ?? {}) as Record<string, unknown>;
    const imgs = Array.isArray(meta._images) ? (meta._images as EntryImage[]) : [];
    const feat = typeof meta._featuredKey === 'string' ? meta._featuredKey : null;
    editSessionRef.current++;
    entryIdRef.current = entry ? entry.id : null;
    // Marked as what the editor shows, so the load effect below leaves it alone
    shownRef.current = entry ? `e${entry.id}` : `new:${pendingNewTopicId}:${JSON.stringify(pendingNewFields ?? {})}`;
    setSelectedEntryId(entry ? entry.id : null);
    setEditorContent(typeof d.content === 'string' ? d.content : '');
    setEditorTopicId(typeof d.topicId === 'number' ? d.topicId : null);
    setCustomFields(d.fields && typeof d.fields === 'object' ? d.fields : {});
    setWidgetType(entry ? (meta._widgetType as string | null ?? null) : null);
    setEntryImages(imgs);
    setFeaturedKey(feat);
    setAiHidden(meta[AI_HIDDEN_META] === true);
    aiHiddenTouchedRef.current = false;
    setImageError('');
    setShowMobileEditor(true);
    // What is saved is the entry as it stands (or nothing): the restored writing counts as unsaved, so it autosaves
    loadedStateRef.current = entry
      ? { content: entry.content, customFields: JSON.stringify((meta._customFields as Record<string, unknown>) ?? {}), images: imagesSig(imgs, feat) }
      : { content: '', customFields: '{}', images: imagesSig([], null) };
    setLastSavedAt(null);
    draft.taken();
  };

  /* Another entry was picked while this one holds unsaved writing: that is saved first, and
     the pick waits for it. When it can't be saved, the editor stays on it with a note. */
  const [picksOpened, setPicksOpened] = useState(0);
  const waitingPickRef = useRef<number | null>(null); // the entry picked last, while the save runs
  const readyPickRef = useRef<number | null>(null);   // the pick whose wait is over
  const saveBeforeOpening = (picked: number) => {
    const alreadySaving = waitingPickRef.current !== null;
    waitingPickRef.current = picked;
    if (alreadySaving) return;
    const session = editSessionRef.current;
    void savePendingEdits().then(ok => {
      const next = waitingPickRef.current;
      waitingPickRef.current = null;
      if (editSessionRef.current !== session) return;
      if (ok) {
        readyPickRef.current = next;
        setSelectedEntryId(next); // saving a new entry had selected that one
        setPicksOpened(n => n + 1); // the id may not have changed, and the effect below must run
      } else {
        setSelectedEntryId(entryIdRef.current);
        showFlash('Couldn’t save this entry, so it’s still open. Try again in a moment.');
      }
    });
  };
  const saveBeforeOpeningRef = useRef(saveBeforeOpening);
  saveBeforeOpeningRef.current = saveBeforeOpening;
  const hasUnsavedEditsRef = useRef(hasUnsavedEdits);
  hasUnsavedEditsRef.current = hasUnsavedEdits;

  useEffect(() => {
    if (selectedEntryId) {
      // Already showing it (opened earlier, or just created by a save): don't reload
      if (shownRef.current === `e${selectedEntryId}`) return;
      const entry = decryptedEntries.find(e => e.id === selectedEntryId);
      if (entry) {
        if (readyPickRef.current !== selectedEntryId && hasUnsavedEditsRef.current()) {
          saveBeforeOpeningRef.current(selectedEntryId);
          return;
        }
        readyPickRef.current = null;
        editSessionRef.current++;
        entryIdRef.current = selectedEntryId;
        shownRef.current = `e${selectedEntryId}`;
        const meta = entry.metadata as Record<string, unknown>;
        const cf = meta?._customFields as Record<string, unknown> ?? {};
        setEditorContent(entry.content);
        const imgs = Array.isArray(meta?._images) ? (meta._images as EntryImage[]) : [];
        const feat = typeof meta?._featuredKey === 'string' ? (meta._featuredKey as string) : null;
        setEditorTopicId(meta?._taxonomyId as number | null ?? null);
        setCustomFields(cf);
        setWidgetType(meta?._widgetType as string | null ?? null);
        setEntryImages(imgs);
        setFeaturedKey(feat);
        setAiHidden(meta?.[AI_HIDDEN_META] === true);
        aiHiddenTouchedRef.current = false;
        setImageError('');
        setShowMobileEditor(true);
        loadedStateRef.current = { content: entry.content, customFields: JSON.stringify(cf), images: imagesSig(imgs, feat) };
        setLastSavedAt(null);
        if (calendarArrivalRef.current) calendarArrivalRef.current = false;
        else setPendingEntryDate(null);
        setPendingNewTopicId(null); // the new entry exists now
        setPendingNewFields(null);
      }
    } else {
      if (shownRef.current === `new:${pendingNewTopicId}:${JSON.stringify(pendingNewFields ?? {})}`) return;
      showBlankEntry(pendingNewTopicId, pendingNewFields);
      calendarArrivalRef.current = false;
    }
  }, [selectedEntryId, picksOpened, decryptedEntries, pendingNewTopicId, pendingNewFields, showBlankEntry]);

  const handleSave = useCallback(async () => {
    const userFieldDefs = editorTopicId != null ? (topicCustomFields[editorTopicId] ?? []) : [];
    if (!hasEntryData(editorContent, customFields, userFieldDefs, entryImages.length)) return;
    // This save covers the pending autosave — running both would create two entries
    if (autoSaveTimerRef.current) { clearTimeout(autoSaveTimerRef.current); autoSaveTimerRef.current = null; }
    const session = editSessionRef.current;
    // Waits for a save already running (an autosave may be creating this entry
    // right now); skipped if the editor has moved on, e.g. a second click
    return runSave(async () => {
    if (editSessionRef.current !== session) return;
    const selectedEntryId = entryIdRef.current;
    setIsSaving(true); setSaveStatus('');

    // Resolve effective topic — fall back to "Journal" if none selected
    let effectiveTopicId = editorTopicId;
    if (!effectiveTopicId) {
      effectiveTopicId = await getOrCreateJournalTopic();
      setEditorTopicId(effectiveTopicId);
    }

    try {
      // AI assistant: fill blank calories on Meals/Exercise entries, or refresh
      // an earlier AI estimate whose inputs changed. A failed estimate never
      // blocks the save.
      // (dated shopping-list title, fields-only summary, AI calories — utils/entrySave)
      const topicName = topics.find(t => t.id === effectiveTopicId)?.name.toLowerCase();
      const prepared = await prepareEntryForSave(editorContent, customFields, topicName, userFieldDefs, savedFieldsOf(selectedEntryId),
        { _taxonomyId: effectiveTopicId, ...(aiHidden && { _aiHidden: true }) });
      const finalContent = prepared.content;
      const fieldsToSave = prepared.customFields;
      if (finalContent !== editorContent) setEditorContent(finalContent);
      if (fieldsToSave !== customFields) setCustomFields(fieldsToSave);

      const metadata: Record<string, unknown> = {};
      if (effectiveTopicId) metadata._taxonomyId = effectiveTopicId;
      if (widgetType) metadata._widgetType = widgetType;
      if (Object.keys(fieldsToSave).length > 0) metadata._customFields = fieldsToSave;
      if (entryImages.length > 0) {
        metadata._images = entryImages;
        if (featuredKey) metadata._featuredKey = featuredKey;
      }
      stampAiHidden(metadata, aiHidden, aiHiddenTouchedRef.current);
      const encrypted = selectedEntryId
        ? { ...(await encryptPost(selectedEntryId, finalContent, metadata)), id: selectedEntryId }
        : await encryptNewPost(finalContent, pendingEntryDate ? { ...metadata, _createdAt: new Date(pendingEntryDate + 'T12:00:00').toISOString() } : metadata);

      // Save the entry (it closes once saved — see below)
      if (selectedEntryId) {
        await entriesApi.update(selectedEntryId, {
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          taxonomyIds: effectiveTopicId ? [effectiveTopicId] : [],
        });
        updateDecryptedEntry(selectedEntryId, { content: finalContent, metadata });
      } else {
        const result = await entriesApi.create({
          id: encrypted.id,
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          isEncrypted: true, taxonomyIds: effectiveTopicId ? [effectiveTopicId] : [],
          ...(pendingEntryDate ? { createdAt: new Date(pendingEntryDate + 'T12:00:00').toISOString() } : {}),
        });
        addDecryptedEntry({ id: result.id as number, content: finalContent, metadata, isEncrypted: true,
          createdAt: new Date(result.createdAt as string), updatedAt: new Date((result.updatedAt || result.createdAt) as string) });
        entryIdRef.current = result.id as number;
        setPendingEntryDate(null);
      }
      // Saving closes the entry: the editor goes back to a blank new entry
      // (phones show the list); edit view returns to the view it came from
      setPendingNewTopicId(null);
      setPendingNewFields(null);
      setSelectedEntryId(null);
      showBlankEntry();
      setEditorExpanded(false);
      setShowMobileEditor(false);
      if (originPath) navigate(originPath);
    } catch (err) { console.error('Save failed:', err); setSaveStatus('Save failed'); }
    finally { setIsSaving(false); }
    });
  }, [editorContent, editorTopicId, widgetType, customFields, topics, topicCustomFields, entryImages, featuredKey, aiHidden, pendingEntryDate, encryptPost, encryptNewPost, setSelectedEntryId, setShowMobileEditor, originPath, navigate, runSave, showBlankEntry]);

  /** "Hide from AI" on or off: saved into a saved entry's encrypted metadata at
   *  once (rebuilt from the store entry, like persistImages); a new entry just
   *  carries it into its first save. It takes its turn in the save queue, so a
   *  save already on its way can't land after it and undo it. The server's list
   *  is brought in line by the encrypt step (markHiddenOnSave). */
  const toggleAiHidden = useCallback(async () => {
    const next = !aiHidden;
    setAiHidden(next);
    aiHiddenTouchedRef.current = true;
    const entryId = entryIdRef.current;
    if (!entryId) return;
    const session = editSessionRef.current;
    await runSave(async () => {
      const entry = useEntriesStore.getState().decryptedEntries.find(e => e.id === entryId);
      if (!entry) return;
      const meta: Record<string, unknown> = { ...(entry.metadata as Record<string, unknown>), [AI_HIDDEN_META]: next };
      try {
        const encrypted = await encryptPost(entryId, entry.content, meta);
        await entriesApi.update(entryId, {
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          taxonomyIds: meta._taxonomyId ? [meta._taxonomyId as number] : [],
        });
        updateDecryptedEntry(entryId, { metadata: meta });
      } catch (err) {
        console.error('Hide from AI save failed:', err);
        // Only if the editor still shows that entry
        if (editSessionRef.current === session) setAiHidden(!next);
        showFlash('That didn’t save. Try again.');
      }
    });
  }, [aiHidden, encryptPost, updateDecryptedEntry, runSave]);

  /** Persist the image set into an existing entry's encrypted metadata.
   *  Rebuilds from the store entry (mirrors handleBookmark) so it is safe to
   *  call from upload completions that may race with autosave. */
  const persistImages = useCallback(async (entryId: number, imgs: EntryImage[], featKey: string | null) => {
    const entry = useEntriesStore.getState().decryptedEntries.find(e => e.id === entryId);
    if (!entry) return;
    const meta = { ...(entry.metadata as Record<string, unknown>) };
    if (imgs.length > 0) {
      meta._images = imgs;
      if (featKey && imgs.some(i => i.key === featKey)) meta._featuredKey = featKey;
      else delete meta._featuredKey;
    } else {
      delete meta._images;
      delete meta._featuredKey;
    }
    try {
      const encrypted = await encryptPost(entryId, entry.content, meta);
      await entriesApi.update(entryId, {
        contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
        metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
        taxonomyIds: meta._taxonomyId ? [meta._taxonomyId as number] : [],
      });
      updateDecryptedEntry(entryId, { metadata: meta });
      loadedStateRef.current.images = imagesSig(imgs, featKey);
    } catch (err) {
      console.error('Image metadata save failed:', err);
      setImageError('Failed to save images to the entry');
    }
  }, [encryptPost, updateDecryptedEntry]);

  const handleImagesSelected = useCallback(async (files: File[]) => {
    setImageError('');
    const remaining = 7 - entryImages.length;
    let selected = files;
    if (files.length > remaining) {
      setImageError(remaining <= 0
        ? 'This entry already has the maximum of 7 images'
        : `Only ${remaining} more image${remaining === 1 ? '' : 's'} can be added (max 7 per entry)`);
      selected = files.slice(0, Math.max(0, remaining));
    }
    if (selected.length === 0) return;

    setImageUploading(true);
    const uploaded: EntryImage[] = [];
    try {
      for (const file of selected) {
        uploaded.push(await uploadEntryImage(file, encryptBytes));
      }
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Image upload failed');
    } finally {
      setImageUploading(false);
    }
    if (uploaded.length === 0) return;

    const nextImages = [...entryImages, ...uploaded];
    // The first image of an entry is featured by default (unstarring later is respected)
    const nextFeatured = entryImages.length === 0 && !featuredKey ? nextImages[0].key : featuredKey;
    setEntryImages(nextImages);
    setFeaturedKey(nextFeatured);
    // Autosave may have created the entry mid-upload — read the current id
    // from the store, never the closure
    const currentId = useUIStore.getState().selectedEntryId;
    if (currentId) await persistImages(currentId, nextImages, nextFeatured);
    // New entries: the autosave effect (which watches entryImages) persists them
  }, [entryImages, featuredKey, encryptBytes, persistImages]);

  /** Attach images picked from the library — no upload, the objects already
   *  exist in the bucket; only this entry's metadata gains references. */
  const handleExistingImagesSelected = useCallback(async (picked: EntryImage[]) => {
    setImageError('');
    const nextImages = [...entryImages];
    for (const img of picked) {
      if (nextImages.length >= 7) break;
      if (!nextImages.some(i => i.key === img.key)) nextImages.push(img);
    }
    if (nextImages.length === entryImages.length) return;
    // The first image of an entry is featured by default (matches upload)
    const nextFeatured = entryImages.length === 0 && !featuredKey ? nextImages[0].key : featuredKey;
    setEntryImages(nextImages);
    setFeaturedKey(nextFeatured);
    const currentId = useUIStore.getState().selectedEntryId;
    if (currentId) await persistImages(currentId, nextImages, nextFeatured);
    // New entries: the autosave effect (which watches entryImages) persists them
  }, [entryImages, featuredKey, persistImages]);

  const handleImageRemoved = useCallback(async (key: string) => {
    const img = entryImages.find(i => i.key === key);
    if (!img) return;
    const nextImages = entryImages.filter(i => i.key !== key);
    // Deleting the featured image promotes the next first image to the hero
    const nextFeatured = featuredKey === key ? (nextImages[0]?.key ?? null) : featuredKey;
    setEntryImages(nextImages);
    setFeaturedKey(nextFeatured);
    const currentId = useUIStore.getState().selectedEntryId;
    if (currentId) await persistImages(currentId, nextImages, nextFeatured);
    // Only delete from R2 when no other entry uses this image (library reuse)
    const deletable = filterDeletableImageKeys([img.key, img.thumbKey], currentId ? [currentId] : []);
    if (deletable.length > 0) void bestEffortDeleteImages(deletable);
  }, [entryImages, featuredKey, persistImages]);

  /* A photo's crop focus moved (Adjust crop on the banner): kept with the
     image in the entry's encrypted metadata */
  const handleImageFocus = useCallback(async (key: string, x: number, y: number) => {
    const next = entryImages.map(i => (i.key === key ? { ...i, focusX: x, focusY: y } : i));
    setEntryImages(next);
    const currentId = entryIdRef.current;
    if (currentId) await persistImages(currentId, next, featuredKey);
  }, [entryImages, featuredKey, persistImages]);

  const handleSetFeatured = useCallback(async (key: string | null) => {
    setFeaturedKey(key);
    const currentId = useUIStore.getState().selectedEntryId;
    if (currentId) await persistImages(currentId, entryImages, key);
  }, [entryImages, persistImages]);

  const handleDelete = useCallback(async () => {
    if (!selectedEntryId) return;
    try {
      // Collect R2 keys before the entry (and its metadata) disappears —
      // objects still referenced by other entries stay in the bucket
      const entry = useEntriesStore.getState().decryptedEntries.find(e => e.id === selectedEntryId);
      const imageKeys = entry ? filterDeletableImageKeys(collectImageKeys([entry]), [selectedEntryId]) : [];
      await entriesApi.delete(selectedEntryId);
      removeEntry(selectedEntryId);
      if (imageKeys.length > 0) void bestEffortDeleteImages(imageKeys);
      setSelectedEntryId(null); showBlankEntry();
      setShowMobileEditor(false);
      setEditorExpanded(false);
      // Edit view (opened from another page): deleting returns there, like Save
      if (originPath) navigate(originPath);
    } catch (err) { console.error('Delete failed:', err); }
  }, [selectedEntryId, originPath]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleNew = () => {
    // Discarding a never-saved entry: clean up any already-uploaded R2 objects
    if (!selectedEntryId && entryImages.length > 0) {
      void bestEffortDeleteImages(entryImages.flatMap(i => [i.key, i.thumbKey]));
    }
    setSelectedEntryId(null); showBlankEntry();
    setPendingEntryDate(null);
    setPendingNewTopicId(null);
    setPendingNewFields(null);
    setShowMobileEditor(false);
    setEditorExpanded(false);
    // Edit view (opened from another page): "+ New" / "Close" close
    // the editor and return to that page, same as Save
    if (originPath) navigate(originPath);
  };

  const handleMobileBack = () => {
    setShowMobileEditor(false);
    setEditorExpanded(false);
  };

  // Keep a fresh ref to handleSave so the global keydown listener never captures a stale version
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  // Global keyboard shortcuts — read store directly to avoid stale refs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+S or Cmd+S → save current entry
      if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSaveRef.current();
        return;
      }
      // Ctrl+N or Cmd+N → new entry
      if (e.key === 'n' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        leaveForNewEntryRef.current();
        return;
      }
      // Shift+N (when not in editable) → new entry
      if (e.key === 'N' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName;
        const editable = (e.target as HTMLElement)?.isContentEditable;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || editable) return;
        e.preventDefault();
        leaveForNewEntryRef.current();
        return;
      }
      // Ctrl+D / Cmd+D → delete selected entry with confirmation
      if (e.key === 'd' && (e.ctrlKey || e.metaKey)) {
        const currentId = useUIStore.getState().selectedEntryId;
        if (!currentId) return;
        e.preventDefault();
        setPendingDeleteId(currentId);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  /** Toggle bookmark on the currently open entry (from EntryForm toolbar) */
  // Duplicate (⋯ More): finish saving the original, then open a copy as a
  // new entry — same topic, text and fields, a fresh start (utils/entryDuplicate)
  // A new entry's Start timer: save it in place (a dated name when nothing's typed), then time it
  const handleSaveAndStartTimer = async (fill?: { content: string; fields: Record<string, unknown> }) => {
    if (autoSaveTimerRef.current) { clearTimeout(autoSaveTimerRef.current); autoSaveTimerRef.current = null; }
    const session = editSessionRef.current;
    if (fill) {
      setEditorContent(fill.content);
      setCustomFields(prev => ({ ...prev, ...fill.fields }));
    }
    await runSave(async () => { if (editSessionRef.current === session) await autoSaveDoRef.current(fill); });
    const id = entryIdRef.current;
    if (id && editSessionRef.current === session) useTimeStore.getState().apply(list => startTimer(list, id, new Date(), crypto.randomUUID()));
  };

  const handleDuplicate = useCallback(async () => {
    if (!entryIdRef.current) return;
    const content = editorContent;
    const topic = editorTopicId;
    const fields = duplicateEntryFields(customFields);
    if (!await savePendingEdits()) {
      showFlash('Couldn’t save this entry, so it wasn’t copied. Try again in a moment.');
      return;
    }
    setSelectedEntryId(null);
    setPendingEntryDate(null);
    setPendingNewTopicId(topic);
    setPendingNewFields(fields);
    showBlankEntry(topic, fields);
    // A copy of an entry hidden from AI starts hidden too
    setAiHidden(aiHidden);
    setEditorContent(content);
    setShowMobileEditor(true);
  }, [editorContent, editorTopicId, customFields, aiHidden, savePendingEdits, setSelectedEntryId, showBlankEntry]);

  const handleBookmark = useCallback(async () => {
    if (!selectedEntryId) return;
    const entry = decryptedEntries.find(e => e.id === selectedEntryId);
    if (!entry) return;

    const newFavorite = !((entry.metadata as Record<string, unknown>)?._customFields as Record<string, unknown>)?._isFavorite;
    const updatedCustomFields = { ...customFields, _isFavorite: newFavorite };

    // Optimistic update in store + form state — spread the existing metadata
    // so images, featured key, and widget type survive the bookmark toggle
    setCustomFields(updatedCustomFields);
    const updatedMeta: Record<string, unknown> = { ...(entry.metadata as Record<string, unknown>) };
    if (editorTopicId) updatedMeta._taxonomyId = editorTopicId;
    updatedMeta._customFields = updatedCustomFields;
    updateDecryptedEntry(selectedEntryId, { metadata: updatedMeta });

    // Persist to server
    try {
      const encrypted = await encryptPost(selectedEntryId, editorContent, updatedMeta);
      await entriesApi.update(selectedEntryId, {
        contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
        metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
        taxonomyIds: editorTopicId ? [editorTopicId] : [],
      });
    } catch (err) { console.error('Bookmark save failed:', err); }
  }, [selectedEntryId, decryptedEntries, customFields, editorContent, editorTopicId, encryptPost]);

  /** Toggle bookmark on a card in the list (persist immediately) */
  const handleBookmarkFromCard = useCallback(async (entryId: number, isFavorite: boolean) => {
    const entry = decryptedEntries.find(e => e.id === entryId);
    if (!entry) return;

    const meta = entry.metadata as Record<string, unknown>;
    const existingFields = (meta?._customFields as Record<string, unknown>) || {};
    const updatedFields = { ...existingFields, _isFavorite: isFavorite };
    const updatedMeta = { ...meta, _customFields: updatedFields };
    // The open entry: keep the editor's copy in step, or its next save would undo this
    if (entryId === entryIdRef.current) {
      setCustomFields(prev => ({ ...prev, _isFavorite: isFavorite }));
      try {
        const loaded = JSON.parse(loadedStateRef.current.customFields) as Record<string, unknown>;
        loadedStateRef.current = { ...loadedStateRef.current, customFields: JSON.stringify({ ...loaded, _isFavorite: isFavorite }) };
      } catch { /* the next autosave just re-saves it */ }
    }

    // Persist to server
    try {
      const encrypted = await encryptPost(entryId, entry.content, updatedMeta);
      await entriesApi.update(entryId, {
        contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
        metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
      });
    } catch (err) { console.error('Bookmark save failed:', err); }
    // Store is already updated optimistically by EntryList
  }, [decryptedEntries, encryptPost]);

  // A signed-in tab always holds the key (there is no lock screen); until the data is in, a spinner
  if (isLoading || !isUnlocked) {
    return (<AppTemplate><LoadingCenter><Spinner size={40} /></LoadingCenter></AppTemplate>);
  }

  // Where the open entry lives (VIEW / SUBVIEW) — shown in the title row; the
  // lone "Journal" crumb is left out since the title already says it
  const entryTrail = getEntryTrail(topics.find(t => t.id === editorTopicId)?.name, originPath);

  return (
    <AppTemplate transparentContent hideAccentStripe>
      <JournalTemplate
        // Phones/tablets: the editor pane shows a back caret before the title
        onBack={showMobileEditor ? handleMobileBack : undefined}
        headerAside={(
          <HeaderActions>
            {entryTrail.length > 1 && (
              <CrumbSlot><EntryBreadcrumb
                trail={entryTrail}
                onNavigate={path => {
                  // The Journal crumb returns to the entry list — on mobile
                  // that means closing the editor so the list is full-width
                  if (path === '/journal') handleMobileBack();
                  navigate(path);
                }}
              /></CrumbSlot>
            )}
          </HeaderActions>
        )}
        // (No New entry button here: New is in the sidebar, and in the tab bar on phones and tablets.)
        // AI insights: only while it is on and agreed to in this browser (Settings → In-App AI)
        titleAside={aiInsightsOn && (
          <TopBarAction>
            <AiInsights onWrite={writeFromPrompt}
              trigger={open => <PillButton type="button" $variant="neutral" onClick={open}>AI insights</PillButton>} />
          </TopBarAction>
        )}
        sidePanel={
          <SidePanel hiddenMobile={showMobileEditor}>
            <ViewTabs />
            {filterTopic && (
              <DateFilterBar aria-label="Topic filter">
                {filterTopic.name}
                <DateFilterClear onClick={() => setSelectedTopicId(null)}>
                  <FontAwesomeIcon icon={faXmark} size="xs" /> Clear
                </DateFilterClear>
              </DateFilterBar>
            )}
            {viewMode === 'search' && <SearchPanel />}
            <EntryList onToggleBookmark={handleBookmarkFromCard} />
          </SidePanel>
        }
        editorPanel={
          <EditorPanel visibleMobile={showMobileEditor}>
            <EditorFocusWrap
              $expanded={editorExpanded && !asModal}
              $modal={asModal}
              onFocus={originPath ? e => { if ((e.target as HTMLElement).closest?.('.tiptap')) setEditorExpanded(true); } : undefined}
              onPointerDown={originPath ? e => { if ((e.target as HTMLElement).closest?.('.tiptap')) setEditorExpanded(true); } : undefined}
            >
            <ModalSlot modal={asModal} cardRef={modalRef} label={editorTopicName ?? 'Entry'}
              maxWidth={editorKind === 'task' ? TASK_ROW_MAX : FIELDS_ROW_MAX}>
            {draft.found && <JournalDraftNote savedAt={draft.found.savedAt} onRestore={restoreDraft} onDiscard={draft.discard} />}
            {pendingEntryDate && selectedEntryId === null && (
              <NewEntryDateNote>
                New entry for {new Date(pendingEntryDate + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
              </NewEntryDateNote>
            )}
            <EntryForm
              entryId={selectedEntryId}
              placeholder={selectedEntryId == null ? QUICK_PLACEHOLDER : undefined}
              content={editorContent}
              onContentChange={setEditorContent}
              topicId={editorTopicId}
              onTopicChange={id => { setFinanceForm(null); setEditorTopicId(id); }}
              quickExtras={financeOn && selectedEntryId == null ? QUICK_FINANCE_CHOICES : undefined}
              quickExtra={financeOn && selectedEntryId == null ? financeForm : null}
              onQuickExtra={k => setFinanceForm(k as QuickFinanceKind)}
              quickExtraBody={financeOn && selectedEntryId == null && financeForm
                ? <QuickFinance kind={financeForm} onCancel={() => setFinanceForm(null)} /> : undefined}
              topics={topics}
              customFields={customFields}
              onCustomFieldsChange={setCustomFields}
              onSave={handleSave}
              onAutoSave={isWellnessEntry ? scheduleWellnessAutoSave : undefined}
              onSaveAndStartTimer={handleSaveAndStartTimer}
              onDelete={selectedEntryId ? handleDelete : undefined}
              onNew={handleNew}
              onBookmark={handleBookmark}
              onShare={entryImages.length > 0 && !isRecipeEntry ? undefined : () => setShareOpen(true)}
              onDuplicate={() => void handleDuplicate()}
              onBack={handleMobileBack}
              // Plain journal: expand only on request; edit view (from another page) is already full screen
              expanded={editorExpanded}
              // Inside the modal card the full-width padding doesn't apply
              fullWidth={editorExpanded && !asModal}
              onToggleExpand={originPath || asModal ? undefined : () => (editorExpanded ? collapseEditor() : setEditorExpanded(true))}
              // Edit view's full screen closes from the toolbar (the journal uses Exit full screen)
              // The modal card always has a × (back to the list + editor, or to the page it came from)
              onClose={(originPath && editorExpanded) || asModal ? collapseEditor : undefined}
              isEditing={selectedEntryId !== null}
              isSaving={isSaving}
              saveStatus={saveStatus}
              lastSavedAt={lastSavedAt}
              dictationControlRef={dictationControlRef}
              images={entryImages}
              featuredKey={featuredKey}
              aiHidden={aiHidden}
              aiHiddenByTopic={editorTopicId != null && aiPrivacy.hiddenTopicIds.includes(editorTopicId)}
              onToggleAiHidden={aiIsOn ? () => { void toggleAiHidden(); } : undefined}
              onImagesSelected={handleImagesSelected}
              onExistingImagesSelected={handleExistingImagesSelected}
              onImageRemoved={handleImageRemoved}
              onSetFeatured={handleSetFeatured}
              onImageFocus={handleImageFocus}
              imageUploading={imageUploading}
              imageError={imageError}
              imagesReady={imagesReady}
            />
            </ModalSlot>
            </EditorFocusWrap>
          </EditorPanel>
        }
      />

      {shareOpen && selectedEntryId && (entryImages.length === 0 || isRecipeEntry) && (
        <ShareModal
          entryId={selectedEntryId}
          entryContent={
            /* Recipes share their full formatted fields; other field-only
               entries (e.g. events) fall back to their name field */
            isRecipeEntry
              ? recipeShareHtml({ servings: '', prepTime: '', cookTime: '', cuisine: '', ingredients: [], instructions: '', linkedShoppingListIds: [], ...(customFields as Partial<RecipeFieldValues>) } as RecipeFieldValues)
              : stripHtml(editorContent).trim()
                ? editorContent
                : `<p>${builtinEntryName(customFields)
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`
          }
          onClose={() => setShareOpen(false)}
        />
      )}

      <ConfirmDialog
        open={pendingDeleteId !== null}
        title="Delete Entry"
        message="Are you sure you want to delete this entry? This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => {
          if (pendingDeleteId) {
            const entry = useEntriesStore.getState().decryptedEntries.find(e => e.id === pendingDeleteId);
            const imageKeys = entry ? filterDeletableImageKeys(collectImageKeys([entry]), [pendingDeleteId]) : [];
            entriesApi.delete(pendingDeleteId).then(() => {
              useEntriesStore.getState().removeEntry(pendingDeleteId);
              if (imageKeys.length > 0) void bestEffortDeleteImages(imageKeys);
              useUIStore.getState().setSelectedEntryId(null);
              useUIStore.getState().setShowMobileEditor(false);
              setEditorContent(''); setEditorTopicId(null); setCustomFields({});
              setEntryImages([]); setFeaturedKey(null); setImageError('');
              setEditorExpanded(false);
              // Edit view (opened from another page): deleting returns there, like Save
              if (originPath) navigate(originPath);
            }).catch(err => console.error('Delete failed:', err));
          }
          setPendingDeleteId(null);
        }}
        onCancel={() => setPendingDeleteId(null)}
      />
    </AppTemplate>
  );
}
