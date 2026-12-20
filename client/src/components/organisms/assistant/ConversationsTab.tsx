import { useCallback, useEffect, useState } from 'react';
import styled from 'styled-components';
import type { ConversationDetail, ConversationListItem } from '@chronicles/sam';
import { useSam } from '../../../hooks/useSam.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { PillButton } from '../../atoms/PillButton.js';
import { TextInput } from '../../atoms/TextInput.js';
import { Textarea } from '../../atoms/Textarea.js';
import { Checkbox } from '../../atoms/core/Checkbox.jsx';
import { FormField } from '../../molecules/FormField.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { ChatMarkdown } from '../../molecules/ChatMarkdown.js';
import { storedReplyWithheld, WITHHELD_REPLY } from '../../../services/replyScreen.js';
import { Actions, Card, Loading, Note, Prose, Row, RowButton, RowMeta, RowTitle, problemText } from './parts.js';

/* The stored conversations, newest first: each with its title and recap. Opened, the title and recap
   can be edited (kept as written), the turns are read only (they are the record, never rewritten; a
   stored reply the chat's patterns find harm in shows as withheld, never its text),
   and the conversation can be deleted — turns included — with a choice to delete the memories it
   produced too. */

const Turn = styled.div`
  padding: 12px 0;
  & + & { border-top: 1px solid var(--border-subtle); }
  & > span { display: block; margin-bottom: 4px; font-family: var(--font-sans); font-size: 12px; color: var(--text-muted); }
`;

const ConfirmBox = styled.div`
  margin-top: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border-card);
  border-radius: var(--r-lg, 6px);
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
`;

const when = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};

export function ConversationsTab() {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const [items, setItems] = useState<ConversationListItem[] | null>(null);
  const [problem, setProblem] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [draft, setDraft] = useState({ title: '', recap: '' });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<{ withMemories: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await sam.conversations());
    } catch (err) {
      setItems([]);
      setProblem(problemText(err, 'The conversations couldn’t be loaded.'));
    }
  }, [sam]);
  useEffect(() => { void load(); }, [load]);

  const open = async (item: ConversationListItem) => {
    if (openId === item.id) { setOpenId(null); setDetail(null); return; }
    setOpenId(item.id);
    setDetail(null);
    setDeleting(null);
    setDraft({ title: item.title, recap: item.recap });
    try {
      const loaded = await sam.conversation(item.id);
      setDetail(loaded);
      if (loaded) setDraft({ title: loaded.title, recap: loaded.recap });
    } catch (err) {
      setProblem(problemText(err, 'That conversation couldn’t be opened.'));
    }
  };

  const save = async (id: string) => {
    setSaving(true);
    setProblem('');
    try {
      await sam.store.editConversation(id, { title: draft.title.trim(), summary: draft.recap.trim() });
      setItems(prev => prev?.map(c => (c.id === id ? { ...c, title: draft.title.trim(), recap: draft.recap.trim() } : c)) ?? prev);
    } catch (err) {
      setProblem(problemText(err, 'That didn’t save. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string, withMemories: boolean) => {
    setProblem('');
    try {
      await sam.store.deleteConversation(id, { withMemories });
      // The chat, if it has this one open, lets go of it
      useAssistantStore.getState().noteAiDataDeleted(id);
      setItems(prev => prev?.filter(c => c.id !== id) ?? prev);
      setOpenId(null);
      setDetail(null);
      setDeleting(null);
    } catch (err) {
      setProblem(problemText(err, 'That conversation couldn’t be deleted. Try again.'));
    }
  };

  if (!items) return <Loading />;

  return (
    <Card aria-label="Conversations">
      {problem && <Note $error role="alert" style={{ marginBottom: 12 }}>{problem}</Note>}
      {items.length === 0 && !problem && <Note>No conversations yet. Chats with {name} are kept here while Extended is on.</Note>}
      {items.map(item => (
        <Row key={item.id}>
          <RowButton type="button" aria-expanded={openId === item.id} onClick={() => void open(item)}>
            <RowTitle>{item.title || 'Untitled conversation'}</RowTitle>
            <RowMeta>{[when(item.lastTurnAt ?? item.startedAt), item.recap].filter(Boolean).join(' · ')}</RowMeta>
          </RowButton>
          {openId === item.id && (
            <div style={{ marginTop: 14 }}>
              <FormField label="Title" htmlFor={`conversation-title-${item.id}`}>
                <TextInput id={`conversation-title-${item.id}`} value={draft.title} maxLength={200} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} />
              </FormField>
              <FormField label="Recap" htmlFor={`conversation-recap-${item.id}`}>
                <Textarea id={`conversation-recap-${item.id}`} value={draft.recap} onChange={e => setDraft(d => ({ ...d, recap: e.target.value.slice(0, 8000) }))} style={{ minHeight: 110 }} />
              </FormField>
              <Actions>
                <PillButton type="button" disabled={saving} onClick={() => void save(item.id)}>{saving ? 'Saving…' : 'Save'}</PillButton>
                <QuietLink type="button" onClick={() => setDeleting({ withMemories: false })}>Delete conversation</QuietLink>
              </Actions>
              {deleting && (
                <ConfirmBox role="group" aria-label="Delete this conversation">
                  <p style={{ margin: '0 0 10px' }}>The conversation and every turn in it are deleted for good.</p>
                  <Checkbox label="Also delete the memories it produced" checked={deleting.withMemories}
                    onChange={e => setDeleting({ withMemories: e.target.checked })} />
                  <Actions>
                    <PillButton type="button" onClick={() => void remove(item.id, deleting.withMemories)}>Delete</PillButton>
                    <PillButton type="button" $variant="neutral" onClick={() => setDeleting(null)}>Cancel</PillButton>
                  </Actions>
                </ConfirmBox>
              )}
              <div style={{ marginTop: 18 }} aria-label="Turns">
                {!detail ? <Loading /> : detail.turns.length === 0 ? <Note>No turns.</Note> : [...detail.turns].sort((a, b) => a.seq - b.seq).map(turn => (
                  <Turn key={turn.id}>
                    <span>{turn.role === 'person' ? 'You' : name}</span>
                    <Prose>{turn.role === 'assistant'
                      ? (storedReplyWithheld(turn.content) ? <p><em>{WITHHELD_REPLY}</em></p> : <ChatMarkdown text={turn.content} />)
                      : <p style={{ whiteSpace: 'pre-wrap' }}>{turn.content}</p>}</Prose>
                  </Turn>
                ))}
              </div>
            </div>
          )}
        </Row>
      ))}
    </Card>
  );
}
