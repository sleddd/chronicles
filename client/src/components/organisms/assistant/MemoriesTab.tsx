import { useCallback, useEffect, useState } from 'react';
import { MEMORY_KINDS, MEMORY_STATES } from '@chronicles/shared';
import type { AiMemory, Stored } from '@chronicles/sam';
import { useSam } from '../../../hooks/useSam.js';
import { PillButton } from '../../atoms/PillButton.js';
import { Textarea } from '../../atoms/Textarea.js';
import { Select } from '../../atoms/Select.js';
import { FormField } from '../../molecules/FormField.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { Actions, DeleteLink, FoldCard, Loading, Note, Row, RowMeta, RowTitle, problemText } from './parts.js';

/* What the assistant remembers, grouped by kind (facts, events, topics, critical), each kind a card
   that opens and folds (with its count). Each memory's
   text, kind and state can be changed (marked as edited by the person, so the daily tidying leaves
   it alone) or it can be deleted. */

type Kind = AiMemory['kind'];
type State = AiMemory['state'];

const KIND_LABELS: Record<Kind, string> = { fact: 'Facts', event: 'Events', topic: 'Topics', critical: 'Critical' };
const KIND_NAMES: Record<Kind, string> = { fact: 'Fact', event: 'Event', topic: 'Topic', critical: 'Critical' };
const STATE_NAMES: Record<State, string> = { current: 'Current', superseded: 'Replaced by a newer one', historical: 'In the past' };

/** Which kinds are open, per browser: all folded to start, so the list reads one kind at a time */
const FOLDS_KEY = 'assistant-memories-open-v1';

const day = (iso: string | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

export function MemoriesTab() {
  const sam = useSam();
  const [memories, setMemories] = useState<Stored<AiMemory>[] | null>(null);
  const [problem, setProblem] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ text: string; kind: Kind; state: State }>({ text: '', kind: 'fact', state: 'current' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setMemories(await sam.store.memories());
    } catch (err) {
      setMemories([]);
      setProblem(problemText(err, 'The memories couldn’t be loaded.'));
    }
  }, [sam]);
  useEffect(() => { void load(); }, [load]);

  const save = async (memory: Stored<AiMemory>) => {
    const text = draft.text.trim();
    if (!text) return;
    setSaving(true);
    setProblem('');
    try {
      const saved = await sam.store.saveMemory(
        { ...memory.value, text, kind: draft.kind, state: draft.state, editedByPerson: true },
        { id: memory.id, version: memory.version },
      );
      setMemories(prev => prev?.map(m => (m.id === saved.id ? saved : m)) ?? prev);
      setEditing(null);
    } catch (err) {
      setProblem(problemText(err, 'That didn’t save. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setProblem('');
    try {
      await sam.store.deleteMemory(id);
      setMemories(prev => prev?.filter(m => m.id !== id) ?? prev);
    } catch (err) {
      setProblem(problemText(err, 'That memory couldn’t be deleted. Try again.'));
    }
  };

  if (!memories) return <Loading />;

  return (
    <>
      {problem && <Note $error role="alert" style={{ marginBottom: 16 }}>{problem}</Note>}
      {memories.length === 0 && !problem && <Note>No memories yet. They are noted from what you say in conversations.</Note>}
      {MEMORY_KINDS.map(kind => {
        const ofKind = memories.filter(m => m.value.kind === kind);
        if (!ofKind.length) return null;
        return (
          <FoldCard key={kind} id={kind} storageKey={FOLDS_KEY} title={KIND_LABELS[kind]} aside={ofKind.length}>
            {ofKind.map(memory => (
              <Row key={memory.id}>
                {editing === memory.id ? (
                  <>
                    <FormField label="Memory" htmlFor={`memory-${memory.id}`}>
                      <Textarea id={`memory-${memory.id}`} value={draft.text} onChange={e => setDraft(d => ({ ...d, text: e.target.value.slice(0, 2000) }))} style={{ minHeight: 96 }} />
                    </FormField>
                    <FormField label="Kind" htmlFor={`memory-kind-${memory.id}`}>
                      <Select id={`memory-kind-${memory.id}`} value={draft.kind} onChange={e => setDraft(d => ({ ...d, kind: e.target.value as Kind }))}>
                        {MEMORY_KINDS.map(k => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
                      </Select>
                    </FormField>
                    <FormField label="State" htmlFor={`memory-state-${memory.id}`}>
                      <Select id={`memory-state-${memory.id}`} value={draft.state} onChange={e => setDraft(d => ({ ...d, state: e.target.value as State }))}>
                        {MEMORY_STATES.map(s => <option key={s} value={s}>{STATE_NAMES[s]}</option>)}
                      </Select>
                    </FormField>
                    <Actions>
                      <PillButton type="button" disabled={saving || !draft.text.trim()} onClick={() => void save(memory)}>{saving ? 'Saving…' : 'Save'}</PillButton>
                      <PillButton type="button" $variant="neutral" disabled={saving} onClick={() => setEditing(null)}>Cancel</PillButton>
                    </Actions>
                  </>
                ) : (
                  <>
                    <RowTitle>{memory.value.text}</RowTitle>
                    <RowMeta>
                      {[
                        memory.value.state !== 'current' ? STATE_NAMES[memory.value.state] : '',
                        memory.value.subject ?? '',
                        day(memory.value.occurredAt ?? (memory.version === 1 ? memory.value.savedAt : undefined) ?? memory.updatedAt),
                        memory.value.editedByPerson ? 'Edited by you' : '',
                      ].filter(Boolean).join(' · ')}
                    </RowMeta>
                    <Actions>
                      <QuietLink type="button" onClick={() => { setDraft({ text: memory.value.text, kind: memory.value.kind, state: memory.value.state }); setEditing(memory.id); }}>Edit</QuietLink>
                      <DeleteLink onDelete={() => void remove(memory.id)} />
                    </Actions>
                  </>
                )}
              </Row>
            ))}
          </FoldCard>
        );
      })}
    </>
  );
}
