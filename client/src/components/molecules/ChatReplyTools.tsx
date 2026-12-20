import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import styled from 'styled-components';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { usePopover } from '../../hooks/usePopover.js';

/*
 * The tools under each of the assistant's replies (Smith's ChatView row and SentDisclosure): one
 * quiet row of icons — Copy, React (an emoji menu, as on a text message), Hear it (Stop while it
 * plays) — and, on the latest reply only, Regenerate and More (Edit my message, Delete); last, an
 * arrow that folds out exactly what was sent to the provider for that reply (a reply opened from the
 * store says it isn't kept). Delete of a stored exchange asks first: it is withdrawn for good. Muted
 * icons, no words; each has its name for screen readers and as its tooltip. Props only.
 */

export const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🙏', '🔥', '👎'] as const;

const Row = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin: 4px 0 0 2px;
`;

const Tool = styled.button`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  & > span { transition: transform 150ms ease; }
  &:hover:not(:disabled) { color: var(--text-primary); background: var(--bg-hover); }
  &[aria-expanded='true'], &[data-on] { color: var(--text-primary); }
  &[data-folded='false'] > span { transform: rotate(90deg); }
  &:disabled { opacity: 0.5; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  @media (prefers-reduced-motion: reduce) { & > span { transition: none; } }
`;

/* A floating menu (the one place a shadow is allowed), portalled so the chat's scroll can't clip it */
const Menu = styled.div`
  position: fixed;
  z-index: 1000;
  min-width: 160px;
  padding: 6px;
  background: var(--bg-menu, var(--bg-tile));
  border: 1px solid var(--border-pop, var(--border-default));
  border-radius: 8px;
  box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.25));
  font-family: var(--font-sans);
`;

const EmojiRow = styled.div`
  display: grid;
  grid-template-columns: repeat(4, 36px);
  gap: 2px;
`;

const Emoji = styled.button`
  width: 36px;
  height: 36px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  &:hover { background: var(--bg-hover); }
  &[aria-checked='true'] { background: var(--bg-active); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

const MenuItem = styled.button<{ $danger?: boolean }>`
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  font: inherit;
  font-size: 14px;
  color: ${({ $danger }) => ($danger ? 'var(--color-danger)' : 'var(--text-primary)')};
  cursor: pointer;
  &:hover { background: var(--bg-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

const MenuRule = styled.hr`
  margin: 6px 0;
  border: none;
  border-top: 1px solid var(--border-subtle);
`;

const Sent = styled.div`
  margin-top: 6px;
  padding: 10px 12px;
  background: var(--bg-sunken);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  p {
    margin: 0 0 6px;
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--text-muted);
  }
  pre {
    margin: 0;
    max-height: 280px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
  }
`;

/* "Delete this exchange?" under the row, with Delete and Cancel */
const ConfirmDelete = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-secondary);
  span { flex: 1 1 180px; }
  button {
    font: inherit;
    font-size: 13px;
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
  }
  button[data-danger] { color: var(--color-danger); border-color: var(--color-danger); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

function Icon({ name }: { name: string }) {
  return <MaterialIcon $size={17} aria-hidden="true">{name}</MaterialIcon>;
}

/** A menu under its button, kept on screen; closes on a choice, Escape, a click or focus outside */
function FloatingMenu({ triggerRef, onClose, label, children }: {
  triggerRef: RefObject<HTMLButtonElement | null>; onClose: () => void; label: string; children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  usePopover({ open: true, onClose, triggerRef, panelRef });
  useLayoutEffect(() => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    if (!trigger) return;
    const width = panelRef.current?.offsetWidth ?? 170;
    const height = panelRef.current?.offsetHeight ?? 100;
    const below = trigger.bottom + 4;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, trigger.top - height - 4) : below;
    setAt({ top, left: Math.max(8, Math.min(trigger.left, window.innerWidth - width - 8)) });
  }, [triggerRef]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose, triggerRef]);
  return createPortal(
    <Menu ref={panelRef} role="menu" aria-label={label} style={at ?? { top: -9999, left: -9999 }}>{children}</Menu>,
    document.body,
  );
}

export interface ChatReplyToolsProps {
  text: string;
  reaction: string | null;
  onReact: (emoji: string | null) => void;
  /** This reply is being read aloud */
  speaking: boolean;
  /** Hear it: absent in Standard, which stays text only. */
  onHear?: () => void;
  onStop: () => void;
  /** The latest reply's own tools (absent on the others, and while a reply is on its way) */
  latest?: {
    onRegenerate?: () => void;
    /** Absent when the reply answers no message of theirs */
    onEdit?: () => void;
    onDelete: () => void;
    /** Delete withdraws a stored exchange for good (Extended): asked first */
    confirmDelete?: boolean;
  };
  /** Exactly what was sent for this reply, and to whom */
  sent?: { text: string; to: string };
  /** A reply opened from the store: what was sent for it isn't kept (said in place of it) */
  sentNotKept?: boolean;
}

export function ChatReplyTools({ text, reaction, onReact, speaking, onHear, onStop, latest, sent, sentNotKept }: ChatReplyToolsProps) {
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState<null | 'react' | 'more'>(null);
  const [sentOpen, setSentOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteFromMenu = () => {
    close();
    if (latest?.confirmDelete) setConfirmingDelete(true);
    else latest?.onDelete();
  };
  const reactRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const close = () => setMenu(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch { /* the browser refused: nothing to show */ }
  };

  const choose = (emoji: string | null) => { onReact(emoji); close(); };

  return (
    <div>
      <Row role="group" aria-label="Reply tools">
        <Tool type="button" onClick={() => { void copy(); }} aria-label={copied ? 'Copied' : 'Copy'} title={copied ? 'Copied' : 'Copy'}>
          <Icon name={copied ? 'check' : 'content_copy'} />
        </Tool>
        <Tool ref={reactRef} type="button" aria-haspopup="menu" aria-expanded={menu === 'react'} data-on={reaction ? '' : undefined}
          aria-label={reaction ? `React (now ${reaction})` : 'React'} title="React"
          onClick={() => setMenu(m => (m === 'react' ? null : 'react'))}>
          <Icon name="mood" />
        </Tool>
        {onHear && (
          <Tool type="button" data-on={speaking ? '' : undefined} aria-label={speaking ? 'Stop' : 'Hear it'} title={speaking ? 'Stop' : 'Hear it'}
            onClick={speaking ? onStop : onHear}>
            <Icon name={speaking ? 'stop' : 'volume_up'} />
          </Tool>
        )}
        {latest?.onRegenerate && (
          <Tool type="button" onClick={latest.onRegenerate} aria-label="Regenerate" title="Regenerate: answer again, differently">
            <Icon name="refresh" />
          </Tool>
        )}
        {latest && (
          <Tool ref={moreRef} type="button" aria-haspopup="menu" aria-expanded={menu === 'more'} aria-label="More" title="More"
            onClick={() => setMenu(m => (m === 'more' ? null : 'more'))}>
            <Icon name="more_horiz" />
          </Tool>
        )}
        {(sent || sentNotKept) && (
          <Tool type="button" data-folded={!sentOpen} aria-expanded={sentOpen} aria-label="What was sent"
            title={sent ? `See exactly what went to ${sent.to} for this reply` : 'What was sent for this reply'} onClick={() => setSentOpen(o => !o)}>
            <Icon name="chevron_right" />
          </Tool>
        )}
      </Row>
      {sent && sentOpen && (
        <Sent>
          <p>Sent to {sent.to}</p>
          <pre data-testid="what-was-sent">{sent.text}</pre>
        </Sent>
      )}
      {!sent && sentNotKept && sentOpen && (
        <Sent>
          <p style={{ margin: 0 }}>What was sent isn’t kept. It shows only for replies written since this chat was opened.</p>
        </Sent>
      )}
      {confirmingDelete && latest && (
        <ConfirmDelete role="group" aria-label="Delete this exchange?">
          <span>Your message and this reply are deleted from the conversation for good.</span>
          <button type="button" data-danger onClick={() => { setConfirmingDelete(false); latest.onDelete(); }}>Delete</button>
          <button type="button" onClick={() => setConfirmingDelete(false)}>Cancel</button>
        </ConfirmDelete>
      )}
      {menu === 'react' && (
        <FloatingMenu triggerRef={reactRef} onClose={close} label="React">
          <EmojiRow>
            {REACTIONS.map(emoji => (
              <Emoji key={emoji} type="button" role="menuitemradio" aria-checked={reaction === emoji} aria-label={emoji}
                onClick={() => choose(reaction === emoji ? null : emoji)}>
                {emoji}
              </Emoji>
            ))}
          </EmojiRow>
          {reaction && (<>
            <MenuRule />
            <MenuItem type="button" role="menuitem" onClick={() => choose(null)}>Remove reaction</MenuItem>
          </>)}
        </FloatingMenu>
      )}
      {menu === 'more' && latest && (
        <FloatingMenu triggerRef={moreRef} onClose={close} label="More">
          {latest.onEdit && (
            <MenuItem type="button" role="menuitem" onClick={() => { close(); latest.onEdit?.(); }}>
              <Icon name="edit" />Edit my message
            </MenuItem>
          )}
          <MenuItem type="button" role="menuitem" $danger onClick={deleteFromMenu}>
            <Icon name="delete" />Delete
          </MenuItem>
        </FloatingMenu>
      )}
    </div>
  );
}
