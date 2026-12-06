import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EntryForm } from './EntryForm.js';
import { QUICK_PLACEHOLDER } from '../../utils/quickPlaceholder.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useUIStore } from '../../stores/uiStore.js';
import { entries as entriesApi } from '../../services/api.js';
import { getOrCreateJournalTopic } from '../../utils/getOrCreateJournalTopic.js';
import { hasEntryData, prepareEntryForSave } from '../../utils/entrySave.js';
import { useTimeStore } from '../../stores/timeStore.js';
import { startTimer } from '../../utils/timeTracking.js';
import { QUICK_FINANCE_CHOICES, QuickFinance, type QuickFinanceKind } from './QuickFinance.js';
import { useSealedDraft } from '../../hooks/useSealedDraft.js';
import { handOverQuickDraft } from '../../services/quickDraftHandoff.js';
import { DraftNote } from '../molecules/DraftNote.js';
import { useSaveFields } from '../../hooks/useSaveFields.js';

/** What the Quick entry holds before it is saved (sealed as it's typed, services/drafts.ts) */
interface QuickDraft { topicId: number | null; content: string; fields: Record<string, unknown> }

/**
 * The dashboard's Quick entry: the journal's own editor and topic fields
 * (`EntryForm` in its quick layout), saved the same way as a journal save
 * (`utils/entrySave`). No topic = Journal. The form clears after each save.
 * With Finance on, the topic picker also offers Bill and Spending, which swap
 * in Budget & bills' own forms (`QuickFinance`).
 */
export function QuickEntry() {
  const saveFields = useSaveFields();
  const topics = useEntriesStore(s => s.topics);
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  const topicCustomFields = useUIStore(s => s.topicCustomFields);
  const financeOn = useEntriesStore(s => s.featureFlags.financeEnabled === true);
  const [finance, setFinance] = useState<QuickFinanceKind | null>(null);
  const { encryptPost, encryptNewPost } = useEncryption();
  const [typedContent, setContent] = useState('');
  const [topicId, setTopicId] = useState<number | null>(null);
  const [typedFields, setCustomFields] = useState<Record<string, unknown>>({});
  const [isSaving, setIsSaving] = useState(false);
  // Set synchronously: two quick clicks (or ⌘+Enter twice) in one render would
  // both still see isSaving false and create the entry twice
  const savingRef = useRef(false);
  const [status, setStatus] = useState('');
  // Always open, ready to type: no topic picked = Journal ("a journal entry"); saving or
  // clearing empties it back to Journal
  const navigate = useNavigate();
  const reset = () => { setContent(''); setTopicId(null); setCustomFields({}); setFinance(null); };

  // Unsaved writing survives the session ending (15 minutes away, a reload):
  // sealed a moment after each change, offered back after the next sign-in.
  // Saving or emptying the form removes it
  const draft = useSealedDraft<QuickDraft>('quick-entry', () => {
    const defs = topicId != null ? (topicCustomFields[topicId] ?? []) : [];
    return hasEntryData(typedContent, typedFields, defs) ? { topicId, content: typedContent, fields: typedFields } : null;
  }, [typedContent, typedFields, topicId]);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const restoreDraft = () => {
    if (!draft.found) return;
    const { topicId: id, content, fields } = draft.found.value;
    setFinance(null);
    // A topic deleted since: the writing still comes back, under Journal
    setTopicId(id != null && topics.some(t => t.id === id) ? id : null);
    setContent(typeof content === 'string' ? content : '');
    setCustomFields(fields && typeof fields === 'object' ? fields : {});
    draft.taken();
  };

  /** Saves the entry and clears the form; the new entry's id, or null when nothing was saved */
  const saveEntry = useCallback(async (fill?: { content: string; fields: Record<string, unknown> }): Promise<number | null> => {
    const userFieldDefs = topicId != null ? (topicCustomFields[topicId] ?? []) : [];
    // A timer started before anything was typed saves a dated name in its place
    const content = fill && !hasEntryData(typedContent, typedFields, userFieldDefs) ? fill.content : typedContent;
    const customFields = fill && !hasEntryData(typedContent, typedFields, userFieldDefs) ? { ...typedFields, ...fill.fields } : typedFields;
    if (savingRef.current || !hasEntryData(content, customFields, userFieldDefs)) return null;
    savingRef.current = true;
    setIsSaving(true); setStatus('');
    try {
      const effectiveTopicId = topicId ?? await getOrCreateJournalTopic();
      const topicName = useEntriesStore.getState().allTopics.find(t => t.id === effectiveTopicId)?.name.toLowerCase();
      const prepared = await prepareEntryForSave(content, customFields, topicName, userFieldDefs, null, { _taxonomyId: effectiveTopicId });
      // Tasks attached to a milestone before it had an id: joined to it after it's made (not saved in it)
      const { _attachTasks: held, ...savedFields } = prepared.customFields as Record<string, unknown>;
      prepared.customFields = savedFields;
      const metadata: Record<string, unknown> = { _taxonomyId: effectiveTopicId };
      if (Object.keys(prepared.customFields).length > 0) metadata._customFields = prepared.customFields;
      const enc = await encryptNewPost(prepared.content, metadata);
      const res = await entriesApi.create({ id: enc.id,
        contentEncrypted: enc.contentEncrypted, contentIv: enc.contentIv,
        metadataEncrypted: enc.metadataEncrypted, metadataIv: enc.metadataIv,
        isEncrypted: true, taxonomyIds: [effectiveTopicId],
      });
      addDecryptedEntry({ id: res.id as number, content: prepared.content, metadata, isEncrypted: true,
        createdAt: new Date(res.createdAt as string), updatedAt: new Date((res.updatedAt || res.createdAt) as string) });
      // A milestone saved with tasks attached before it had an id: join them to it now
      if (Array.isArray(held) && held.length) {
        const goal = (prepared.customFields as Record<string, unknown>).parentGoalId;
        for (const taskId of held) {
          const t = useEntriesStore.getState().decryptedEntries.find(e => e.id === taskId);
          if (!t) continue;
          const cf = ((t.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown>) ?? {};
          void saveFields(t, { ...cf, parentMilestoneId: res.id as number, ...(goal ? { parentGoalId: goal } : {}) });
        }
      }
      reset();
      // Saved: its sealed draft goes now (not a moment later, when this page may be gone)
      draftRef.current.clear();
      return res.id as number;
    } catch (err) {
      console.error('Quick entry save failed:', err);
      setStatus('Save failed');
      return null;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [typedContent, topicId, typedFields, topicCustomFields, encryptNewPost, addDecryptedEntry]);

  const handleSave = useCallback(async () => { await saveEntry(); }, [saveEntry]);

  // Time-tracked topics: save, then time it (the floating timer shows it running)
  const handleSaveAndStartTimer = useCallback(async (fill?: { content: string; fields: Record<string, unknown> }) => {
    const id = await saveEntry(fill);
    if (id !== null) useTimeStore.getState().apply(list => startTimer(list, id, new Date(), crypto.randomUUID()));
  }, [saveEntry]);

  // Expand: carry what's typed (topic, text, fields) into the journal's full editor, unsaved, and
  // start the Quick entry blank again. Its sealed draft goes: the journal seals its own from here
  const openInJournal = () => {
    handOverQuickDraft({ topicId, fields: typedFields, content: typedContent });
    reset();
    draftRef.current.clear();
    useUIStore.getState().setSelectedEntryId(null);
    useUIStore.getState().setShowMobileEditor(true);
    navigate('/journal', { state: { quickDraft: true, from: '/dashboard' } });
  };

  return (
    <>
    {draft.found && <DraftNote savedAt={draft.found.savedAt} onRestore={restoreDraft} onDiscard={draft.discard} />}
    <EntryForm
      variant="quick"
      entryId={null}
      content={typedContent}
      onContentChange={setContent}
      topicId={topicId}
      onTopicChange={id => { setFinance(null); setTopicId(id); }}
      quickOpen
      quickExtras={financeOn ? QUICK_FINANCE_CHOICES : undefined}
      quickExtra={financeOn ? finance : null}
      onQuickExtra={k => setFinance(k as QuickFinanceKind)}
      quickExtraBody={financeOn && finance ? <QuickFinance kind={finance} onCancel={() => { setFinance(null); setTopicId(null); }} /> : undefined}
      topics={topics}
      customFields={typedFields}
      onCustomFieldsChange={setCustomFields}
      onSave={handleSave}
      onSaveAndStartTimer={handleSaveAndStartTimer}
      onNew={reset}
      onToggleExpand={finance ? undefined : openInJournal}
      isEditing={false}
      isSaving={isSaving}
      saveStatus={status}
      placeholder={QUICK_PLACEHOLDER}
    />
    </>
  );
}
