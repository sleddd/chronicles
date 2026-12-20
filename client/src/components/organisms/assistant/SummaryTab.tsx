import { useCallback, useEffect, useState } from 'react';
import { USER_SUMMARY_SECTIONS, type UserSummarySection } from '@chronicles/shared';
import type { AiUserSummary, Stored } from '@chronicles/sam';
import { useSam } from '../../../hooks/useSam.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { PillButton } from '../../atoms/PillButton.js';
import { Textarea } from '../../atoms/Textarea.js';
import { FormField } from '../../molecules/FormField.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { ChatMarkdown } from '../../molecules/ChatMarkdown.js';
import { Actions, Card, CardLabel, FoldCard, Loading, Note, Prose, problemText } from './parts.js';

/* The daily summary of the person, section by section: what the assistant has in every prompt.
   Each section can be edited (kept as written until the edit is cleared — the daily summary never
   writes over it); Update now writes it again (sam.dailySummary({ force: true })). When it last
   ran, and any failure — the last good summary stays — are shown quietly at the top. */

/** Which sections are open, per browser: all folded to start, so the summary reads one section at a time */
const FOLDS_KEY = 'assistant-summary-open-v1';

export const SECTION_LABELS: Record<UserSummarySection, string> = {
  whereThingsStand: 'Where things stand',
  recentDays: 'Recent days',
  goals: 'Goals',
  health: 'Health',
  people: 'People',
  interestsAndBackground: 'Interests and background',
  comingUp: 'Coming up',
  recentConversations: 'Recent conversations',
};

const when = (iso: string | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

type Summary = Stored<AiUserSummary> & { compiledAt: string };

export function SummaryTab() {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const lastRun = useAssistantStore(s => s.dailySummary);
  const setLastRun = useAssistantStore(s => s.setDailySummary);
  const [summary, setSummary] = useState<Summary | null | undefined>(undefined);
  const [problem, setProblem] = useState('');
  const [updating, setUpdating] = useState(false);
  const [editing, setEditing] = useState<UserSummarySection | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setSummary(await sam.store.userSummary());
    } catch (err) {
      setSummary(null);
      setProblem(problemText(err, 'The summary couldn’t be loaded.'));
    }
  }, [sam]);
  useEffect(() => { void load(); }, [load]);

  const updateNow = async () => {
    setUpdating(true);
    setProblem('');
    try {
      const result = await sam.dailySummary({ force: true });
      setLastRun({ ok: result.ok, problem: result.problem, at: new Date().toISOString() });
      await load();
    } catch (err) {
      setLastRun({ ok: false, problem: problemText(err, 'The summary couldn’t be written.'), at: new Date().toISOString() });
    } finally {
      setUpdating(false);
    }
  };

  const saveSection = async (section: UserSummarySection, text: string | null) => {
    setSaving(true);
    setProblem('');
    try {
      await sam.store.editUserSummarySection(section, text);
      setEditing(null);
      await load();
    } catch (err) {
      setProblem(problemText(err, 'That didn’t save. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  if (summary === undefined) return <Loading />;
  const sections = summary?.value.sections ?? {};
  const edited = new Set(summary?.value.editedSections ?? []);

  return (
    <>
      <Card aria-label="The summary">
        <CardLabel><span>The summary</span><span>{summary ? `Written ${when(summary.compiledAt)}` : 'Not written yet'}</span></CardLabel>
        <Note>What {name} knows of you in every chat, written once a day from its memories and recent conversations{summary?.value.usedChronicles ? ', your entries, your day, goals and health' : ''}. A section you edit stays as you wrote it.</Note>
        {lastRun && !lastRun.ok && (
          <Note $error role="status" style={{ marginTop: 10 }}>
            The last update didn’t finish ({when(lastRun.at)}){lastRun.problem ? `: ${lastRun.problem}` : ''}. The summary before it is kept.
          </Note>
        )}
        {problem && <Note $error role="alert" style={{ marginTop: 10 }}>{problem}</Note>}
        <Actions>
          <PillButton type="button" disabled={updating} onClick={() => void updateNow()}>{updating ? 'Updating…' : 'Update now'}</PillButton>
        </Actions>
      </Card>
      {USER_SUMMARY_SECTIONS.map(section => (
        <FoldCard key={section} id={section} storageKey={FOLDS_KEY} title={SECTION_LABELS[section]}
          aside={edited.has(section) ? 'Edited by you' : !sections[section]?.trim() ? 'Empty' : undefined}>
          {editing === section ? (
            <>
              <FormField label={SECTION_LABELS[section]} htmlFor={`summary-${section}`}>
                <Textarea id={`summary-${section}`} value={draft} onChange={e => setDraft(e.target.value.slice(0, 8000))} style={{ minHeight: 140 }} />
              </FormField>
              <Actions>
                <PillButton type="button" disabled={saving} onClick={() => void saveSection(section, draft.trim() || null)}>{saving ? 'Saving…' : 'Save'}</PillButton>
                <PillButton type="button" $variant="neutral" disabled={saving} onClick={() => setEditing(null)}>Cancel</PillButton>
              </Actions>
            </>
          ) : (
            <>
              {sections[section]?.trim()
                ? <Prose><ChatMarkdown text={sections[section] ?? ''} /></Prose>
                : <Note>Nothing here yet.</Note>}
              <Actions>
                <QuietLink type="button" disabled={!summary} onClick={() => { setDraft(sections[section] ?? ''); setEditing(section); }}>Edit</QuietLink>
                {edited.has(section) && (
                  <QuietLink type="button" disabled={saving} onClick={() => void saveSection(section, null)}>Clear my edit</QuietLink>
                )}
              </Actions>
            </>
          )}
        </FoldCard>
      ))}
    </>
  );
}
