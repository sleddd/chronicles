import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { useWinsList } from '../../../hooks/useWinsList.js';
import { trySave } from '../../../services/trySave.js';
import { CenterLink, Quiet, TCard, TLabel, WideButton } from './todayParts.js';

/* ── Wins: what went well ── */

const WinBox = styled.textarea`
  display: block;
  width: 100%;
  min-height: 84px;
  margin: 20px 0;
  padding: 12px 14px;
  resize: vertical;
  border: 1px solid var(--border-subtle) !important;
  border-radius: 12px;
  background: var(--bg-app);
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.45;
  color: var(--text-primary);
  &:focus { border-color: var(--border-strong) !important; }
`;

const WinRow = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px 12px 12px;
  & + & { border-top: 1px solid var(--border-subtle); }
  &::before { content: ''; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--color-accent); }
  span { flex: 1; min-width: 0; font-size: 16px; overflow-wrap: anywhere; }
  button { flex: none; display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: none; border-radius: 50%; background: none; color: var(--text-muted); cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

export function WinsTab() {
  const navigate = useNavigate();
  const { items, topicId, write, startNew, add } = useWinsList();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const saveWin = () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    void trySave(add(value)).then(saved => {
      if (saved) setText('');
      setBusy(false);
    });
  };
  return (
    <section aria-label="Wins">
      <TCard style={{ padding: 16 }}>
        {/* The tab view's heading; in the dashboard card the card's own title row says it (hidden there) */}
        <div data-tab-head="" style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 10 }}>
          <span style={{ color: 'var(--color-accent-soft, var(--color-accent))', display: 'inline-flex' }}><Icon name="trophy" size={20} strokeWidth={1.8} /></span>
          <label htmlFor="today-win" style={{ fontSize: 17, fontWeight: 600 }}>What went well today?</label>
        </div>
        <WinBox id="today-win" value={text} maxLength={500} placeholder="Big or small, it counts." aria-label="What went well today?"
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); saveWin(); } }} />
        <WideButton type="button" $quiet disabled={busy || !text.trim()} onClick={saveWin}
          style={{ borderColor: 'var(--color-accent-line, var(--color-accent))', color: 'var(--color-accent-soft, var(--color-accent))' }}>Save win</WideButton>
      </TCard>

      <TLabel>
        <span>This list{items.length > 0 ? ` · ${items.length}` : ''}</span>
        {topicId !== undefined && <button type="button" onClick={() => navigate(`/topics/${topicId}`)}>All wins</button>}
      </TLabel>
      <TCard style={{ padding: '2px 6px' }}>
        {items.length === 0 && <Quiet style={{ padding: '12px 8px' }}>Nothing saved on this list yet.</Quiet>}
        {items.map(win => (
          <WinRow key={win.id}>
            <span>{win.text}</span>
            <button type="button" aria-label={`Remove “${win.text}”`} title="Remove" onClick={() => void trySave(write(items.filter(each => each.id !== win.id)))}>
              <Icon name="x" size={16} strokeWidth={2} />
            </button>
          </WinRow>
        ))}
      </TCard>
      {/* A list carries on until a new one is started; the old one stays in the journal */}
      {items.length > 0 && <CenterLink type="button" onClick={() => void trySave(startNew())}>Start a new list</CenterLink>}
    </section>
  );
}
