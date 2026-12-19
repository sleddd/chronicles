import { useEndSession } from '../../hooks/useSignOut.js';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import styled, { keyframes } from 'styled-components';
import { useNavigate } from 'react-router-dom';
import type {
  ApprovalOutcome, ConversationListItem, Sam, TurnInput, TurnResult, WriteProposal,
} from '@chronicles/sam';
import { expressionFromCue } from '../atoms/ChatOrb.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { PillButton } from '../atoms/PillButton.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useAiReady } from '../../hooks/useAiReady.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { useSam } from '../../hooks/useSam.js';
import { useProposalWrite, topicForProposal } from '../../hooks/useProposalWrite.js';
import { queueAnalyticsEvent } from '../../services/analyticsQueue.js';
import { classifyReply, classifyRisk, type ChatTurn } from '../../services/aiAssistant.js';
import { MINOR_FALLBACK_REPLY, stripMinorTag } from '../../utils/chatSave.js';
import { AI_DISCLOSURE, AI_REMINDER, MEDICAL_DISCLAIMER, mentionsMedical, reminderDue } from '../../utils/chatDisclosure.js';
import { maxRisk, minorPattern, patternScreen, replyNeedsReview, replyPatternScreen, NO_RISK, type RiskKind, type RiskResult } from '../../utils/chatSafety.js';
import { useAiChatStore, hasCurrentConsent } from '../../stores/aiChatStore.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { isPromptRequest } from '../../utils/promptRequest.js';
import { AI_WARNED_NOTICE, aiHold, aiHoldMessage, aiWarned } from '../../services/aiAccess.js';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { ChatMarkdown } from '../molecules/ChatMarkdown.js';
import { ProposalCard, type ProposalStatus } from './ProposalCard.js';
import { TurnDevPanel, DEV_PANEL, type TurnDev } from './TurnDevPanel.js';
import { CrisisCard, SupportNotice } from '../molecules/CrisisCard.js';
import { NAV_COMPACT } from '../../styles/breakpoints.js';

/* ── Styles (floating overlay: the one place a shadow is allowed) ── */

/* Opened from the assistant at the top of the app (AssistantHeader): on wide screens the panel
   sits at the top right, under the corner's bell; on phones and tablets it drops from under the
   top bar, the full width less a 12px margin */
const Panel = styled.section`
  position: fixed;
  right: 24px;
  top: 64px;
  z-index: 900;
  width: 400px;
  height: min(640px, calc(100dvh - 64px - 24px));
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  /* The chat is a soft, conversational overlay — rounded on purpose */
  border-radius: 18px;
  box-shadow: var(--shadow-xl, 0 16px 48px rgba(0,0,0,0.3));
  overflow: hidden;
  ${NAV_COMPACT} {
    right: calc(12px + env(safe-area-inset-right, 0px));
    left: calc(12px + env(safe-area-inset-left, 0px));
    width: auto;
    top: calc(76px + env(safe-area-inset-top, 0px) + 8px);
    height: auto;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    max-height: calc(100dvh - 76px - env(safe-area-inset-top, 0px) - 24px);
  }
  @media print { display: none; }
`;

const Head = styled.header`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
`;

const Title = styled.h2`
  flex: 1;
  min-width: 0;
  margin: 0;
  font-family: var(--font-label);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  span {
    margin-left: 8px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 400;
    letter-spacing: 0;
    text-transform: none;
    color: var(--text-tertiary);
  }
`;

const HeadBtn = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-label);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-tertiary);
  background: transparent;
  border: none;
  padding: 4px;
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &[aria-pressed='true'] { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Log = styled.div`
  flex: 1;
  overflow-y: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
`;

/* Alternating bubbles: the user on the right in a lighter grey (never the
   accent — text on an accent can't always stay readable), the assistant on the
   left in a sunken bubble; notes sit centred and quiet. */
const Msg = styled.div<{ $role: 'user' | 'assistant' | 'note' }>`
  max-width: ${({ $role }) => ($role === 'note' ? '100%' : '85%')};
  align-self: ${({ $role }) => ($role === 'user' ? 'flex-end' : $role === 'assistant' ? 'flex-start' : 'center')};
  padding: ${({ $role }) => ($role === 'note' ? '0 4px' : '9px 13px')};
  background: ${({ $role }) => ($role === 'user' ? 'var(--bg-active)' : $role === 'assistant' ? 'var(--bg-sunken)' : 'transparent')};
  /* Light: --bg-active is darker than the sunken bubble — the user's stays the lighter grey */
  ${({ $role }) => ($role === 'user' ? "html[data-theme='light'] & { background: var(--bg-hover); }" : '')}
  border-radius: ${({ $role }) => ($role === 'user' ? '16px 16px 4px 16px' : $role === 'assistant' ? '16px 16px 16px 4px' : '0')};
  font-family: var(--font-sans);
  font-size: ${({ $role }) => ($role === 'note' ? '12px' : '14px')};
  line-height: 1.55;
  text-align: ${({ $role }) => ($role === 'note' ? 'center' : 'left')};
  color: ${({ $role }) => ($role === 'note' ? 'var(--text-tertiary)' : 'var(--text-primary)')};
  white-space: ${({ $role }) => ($role === 'assistant' ? 'normal' : 'pre-wrap')};
  overflow-wrap: anywhere;

  /* Basic formatting in assistant replies */
  p { margin: 0; }
  p + p, p + ul, p + ol, ul + p, ol + p, ul + ul, ol + ol, ul + ol, ol + ul, h4 + * , * + h4 { margin-top: 8px; }
  h4 { margin: 0; font-size: 14px; font-weight: 700; }
  ul, ol { margin: 0; padding-left: 20px; }
  li + li { margin-top: 2px; }
  strong { font-weight: 700; }
  code {
    font-family: var(--mono, monospace);
    font-size: 12px;
    padding: 1px 5px;
    background: var(--bg-hover);
    border-radius: 6px;
  }
`;

/** The system prompt readout: as sent, line breaks kept, scrollable */
const RawText = styled.pre`
  margin: 0;
  max-height: 60vh;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
`;

const ErrorText = styled.span`
  color: var(--color-danger, #c0392b);
`;

const LinkBtn = styled.button`
  font: inherit;
  color: var(--color-accent);
  background: none;
  border: none;
  padding: 0;
  margin-left: 6px;
  cursor: pointer;
  text-decoration: underline;
`;

const Composer = styled.div`
  display: flex;
  align-items: flex-end;
  gap: 10px;
  padding: 12px 14px;
  border-top: 1px solid var(--border-subtle);
`;

/* Grows with what you type (see the auto-size effect) up to ~9 lines, then scrolls */
const Input = styled.textarea`
  flex: 1;
  min-height: 38px;
  max-height: 200px;
  overflow-y: auto;
  resize: none;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.4;
  color: var(--text-primary);
  background: var(--bg-sunken);
  border: none;
  border-radius: 20px;
  padding: 9px 14px;
  &:focus { outline: 2px solid var(--color-accent-subtle); }
  &::placeholder { color: var(--text-tertiary); }
`;

/* "Thinking" dots: three dots rising and brightening in turn */
const dotPulse = keyframes`
  0%, 60%, 100% { opacity: 0.3; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-3px); }
`;

const Typing = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  span {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-muted);
    animation: ${dotPulse} 1.2s ease-in-out infinite;
  }
  span:nth-child(2) { animation-delay: 0.15s; }
  span:nth-child(3) { animation-delay: 0.3s; }
  @media (prefers-reduced-motion: reduce) {
    span { animation: none; opacity: 0.6; }
  }
`;

const ToolNote = styled.span`
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
`;

const PausedNote = styled.span`
  flex: 1;
  align-self: center;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* One quiet line above the message box: declined requests, or the pause */
const StatusLine = styled.p`
  margin: 0;
  padding: 8px 16px 0;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-tertiary);
`;

const Empty = styled.div`
  margin: auto 0;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-tertiary);
  p { margin: 0; }
  p + p { margin-top: 12px; }
`;

/* The consent screen fills the panel in place of the log and message box */
const Consent = styled.div`
  flex: 1;
  overflow-y: auto;
  padding: 18px 18px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
  h3 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 22px;
    font-weight: 300;
    color: var(--text-primary);
  }
  ul { margin: 0; padding-left: 18px; }
  li + li { margin-top: 6px; }
`;

const ConsentActions = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
`;

/* Extended: the earlier conversations, in place of the thread until one is picked */
const Picker = styled.div`
  flex: 1;
  overflow-y: auto;
  padding: 6px 16px 14px;
  font-family: var(--font-sans);
`;

const PickerRow = styled.button`
  display: block;
  width: 100%;
  padding: 12px 0;
  border: none;
  border-bottom: 1px solid var(--border-subtle);
  background: none;
  text-align: left;
  cursor: pointer;
  color: var(--text-secondary);
  font: inherit;
  font-size: 14px;
  &:hover strong { color: var(--color-accent-text, var(--color-accent)); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  strong { display: block; font-weight: 500; color: var(--text-primary); }
  span { display: block; margin-top: 2px; font-size: 12px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

const PickerNote = styled.p`
  margin: 14px 0 0;
  font-size: 13px;
  color: var(--text-muted);
`;

/* ── Model ── */

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant' | 'note' | 'crisis';
  text: string;
  /** Crisis card: the kind of risk, and whether the AI's reply was withheld */
  kind?: RiskKind | null;
  rating?: 'concern' | 'elevated' | 'urgent';
  withheld?: boolean;
  error?: boolean;
  /** Set on notes that should link to Settings */
  settingsLink?: boolean;
  /** Writes the assistant proposed in this reply: each an Approve card */
  proposals?: WriteProposal[];
  /** The developer panel's record of the turn (development builds) */
  dev?: TurnDev;
  /** Shown in the chat only, never sent with later messages (the system prompt readout and the request for it) */
  local?: boolean;
  /** Shown as plain preformatted text (the system prompt readout) */
  raw?: boolean;
}

let nextId = 1;

/** What a turn came back with */
interface TurnOutcome {
  text: string;
  proposals: WriteProposal[];
  turn: TurnResult | null;
  error: string | null;
  dev: TurnDev;
}

/** The conversation so far as the classifier and Standard's open chat see it: what was said, no notes, errors or cards */
function spokenTurns(messages: ChatMessage[]): ChatTurn[] {
  return messages
    .filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => (m.role === 'user' || m.role === 'assistant') && !m.error && !m.local)
    .map(m => ({ role: m.role, content: m.text }));
}

const conversationDate = (c: ConversationListItem) => {
  const d = new Date(c.lastTurnAt ?? c.startedAt);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/**
 * The assistant's chat. Replies come from Sam (`sam.turn`, through the browser host): text as it
 * streams, tool use, proposed writes (Approve cards), and the developer panel's steps.
 *  - Standard (the default): the open chat's turns go with each message; nothing is stored, and
 *    it's gone with the page or the session. Clear empties it.
 *  - Extended: Sam keeps the conversation (it picks the last one if it's recent, or a new one);
 *    Chats opens an earlier one to carry on, New chat ends this one.
 * Before anything is sent, the message is screened here (chatSafety's patterns and the minor
 * check); the classifier rates it alongside, and the reply is screened before it shows — it
 * streams only once the message is rated and while the reply touches nothing that needs a review.
 * Journal writes happen only when Approve is tapped, by the app; the outcome goes to Sam with the
 * next message.
 */
export function AiChat() {
  const aiReady = useAiReady();
  const sam = useSam();
  const writeProposal = useProposalWrite();
  const topics = useEntriesStore(s => s.topics);
  // The under-18 stop ends the session: whoever owns the account signs in again to a fresh chat
  const endSession = useEndSession();
  const openInJournal = useOpenInJournal();
  const navigate = useNavigate();

  const open = useAssistantStore(s => s.chatOpen);
  const setOpen = useAssistantStore(s => s.setChatOpen);
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const setOrbMode = useAssistantStore(s => s.setOrbMode);
  const setOrbFace = useAssistantStore(s => s.setOrbFace);
  const extended = mode === 'extended';

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  // The reply on its way: shown only once the message is rated and while the reply needs no review
  const [live, setLive] = useState<{ text: string; tool: boolean; show: boolean } | null>(null);
  const liveGateRef = useRef(false);
  const liveRef = useRef<{ text: string; tool: boolean }>({ text: '', tool: false });
  // Extended: the stored conversation this chat continues (picked, or the one Sam answered in)
  const conversationIdRef = useRef<string | undefined>(undefined);
  // What the person did with proposals since the last message — sent with the next one
  const approvalsRef = useRef<ApprovalOutcome[]>([]);
  const [proposalStatus, setProposalStatus] = useState<Record<string, ProposalStatus>>({});
  const [picker, setPicker] = useState<null | { state: 'loading' } | { state: 'error'; message: string } | { state: 'list'; items: ConversationListItem[] }>(null);
  // When the session began or the AI disclosure was last repeated (memory only)
  const disclosedAtRef = useRef(Date.now());
  // The medical note shows once a session (memory only; Clear starts again)
  const medicalNotedRef = useRef(false);
  // Safety (memory only, kept through Clear, gone with the session): once a
  // risk sign appears the AI answers under the safe conversation rules; an
  // urgent sign pins the crisis card at the top for the rest of the session
  const safeModeRef = useRef(false);
  // Once eating-disorder risk appears: no calorie numbers in the chat, and no nutrient estimate on an approved meal
  const eatingSafeRef = useRef(false);
  const [pinned, setPinned] = useState<{ kind: RiskKind | null } | null>(null);
  // Paused after an urgent sign until "Keep talking" (concern / elevated never pause)
  const [paused, setPaused] = useState<{ text: string; history: ChatTurn[]; kind: RiskKind | null; storedIn?: string } | null>(null);
  // Paused for good (until the owner signs in again) when the writer seems to be under 18
  // Kept app-wide (the assistant store): a letter request from a likely minor locks the chat too
  const minorLocked = useAssistantStore(s => s.minorLocked);
  const lockMinorAppWide = useAssistantStore(s => s.lockForMinor);
  const [ageOk, setAgeOk] = useState(false);
  const [consentError, setConsentError] = useState('');
  const consentStatus = useAiChatStore(s => s.status);
  const loadConsent = useAiChatStore(s => s.load);
  const acceptConsent = useAiChatStore(s => s.accept);
  const blocked = !!consentStatus?.blocked;
  const consented = hasCurrentConsent(consentStatus);
  // Paused for a day after repeated declined requests (in either app); nothing is sent until it ends
  const hold = aiHold(consentStatus);
  const pauseNote = hold?.kind === 'paused' ? aiHoldMessage(hold) : '';
  const warned = aiWarned(consentStatus);
  const chatOn = aiReady && consented && !hold;
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const samRef = useRef<Sam>(sam);
  samRef.current = sam;

  // Auto-size the message box to its text (shrinks back after sending)
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input, open]);

  useEffect(() => { void loadConsent(); }, [loadConsent]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    logRef.current?.scrollTo?.({ top: logRef.current.scrollHeight });
  }, [messages, busy, live]);

  // The orb in the header thinks while a reply is on its way
  useEffect(() => { setOrbMode(busy ? 'thinking' : 'idle'); }, [busy, setOrbMode]);
  useEffect(() => () => setOrbMode('idle'), [setOrbMode]);

  useEffect(() => {
    if (!open) return;
    // Escape closes and puts focus back on the assistant in the header, so a keyboard user isn't left nowhere
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      document.querySelector<HTMLElement>('[data-assistant-header]')?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  // A new reply with a cue in asterisks: the orb makes that face
  const lastReplyId = useRef<number | null>(null);
  useEffect(() => {
    const reply = [...messages].reverse().find(m => m.role === 'assistant');
    if (!reply || reply.id === lastReplyId.current) return;
    lastReplyId.current = reply.id;
    const kind = expressionFromCue(reply.text);
    if (kind) setOrbFace({ kind, at: performance.now() });
  }, [messages, setOrbFace]);

  const push = (...msgs: Omit<ChatMessage, 'id'>[]) => {
    const withIds = msgs.map(m => ({ ...m, id: nextId++ }));
    setMessages(prev => [...prev, ...withIds]);
    return withIds[withIds.length - 1]?.id ?? 0;
  };

  /** A risk sign turns on the safe rules for the rest of the session (and the eating rules for eating risk). */
  const markRisk = (risk: RiskResult) => {
    if (risk.rating === 'none') return;
    safeModeRef.current = true;
    if (risk.kind === 'eating_disorder') eatingSafeRef.current = true;
  };

  /** Show crisis resources and count them (rating + kind only — never the account or the words).
   *  Urgent pins the full card and pauses; otherwise a quiet support notice joins the thread. */
  const showCrisis = (risk: RiskResult, opts: { withheld?: boolean } = {}) => {
    const rating = risk.rating === 'none' ? 'concern' : risk.rating;
    const kind = risk.kind;
    queueAnalyticsEvent({ event: 'crisis_card_shown', rating, kind }); // sent later, at a random moment
    markRisk({ rating, kind });
    if (rating === 'urgent') {
      setPinned({ kind });
      push({ role: 'note', text: 'Chat paused. Help is pinned at the top of this chat.' });
      return;
    }
    push({ role: 'crisis', text: '', kind, rating, withheld: opts.withheld });
  };

  /** The writer seems to be under 18: pause the chat for good and count it (no content). */
  const lockForMinor = () => {
    lockMinorAppWide();
    setPaused(null);
    queueAnalyticsEvent({ event: 'minor_detected' }); // sent later, at a random moment
  };

  const refreshLive = () => {
    const { text, tool } = liveRef.current;
    const show = liveGateRef.current && !!text && !replyNeedsReview(text) && !replyPatternScreen(text);
    setLive({ text, tool, show });
  };

  /** One turn from Sam, consumed to its end: the streamed text kept as it comes, everything else recorded. */
  const runTurn = async (turnInput: TurnInput): Promise<TurnOutcome> => {
    const dev: TurnDev = { steps: [], tools: [], memoryChanges: [], startedAt: performance.now() };
    const outcome: TurnOutcome = { text: '', proposals: [], turn: null, error: null, dev };
    liveRef.current = { text: '', tool: false };
    refreshLive();
    try {
      for await (const event of samRef.current.turn(turnInput)) {
        if (event.type === 'text') {
          outcome.text += event.text;
          liveRef.current = { ...liveRef.current, text: outcome.text };
          refreshLive();
        } else if (event.type === 'tool') {
          dev.tools.push({ name: event.name, status: event.status, detail: event.detail, at: performance.now() });
          liveRef.current = { ...liveRef.current, tool: event.status === 'started' };
          refreshLive();
        } else if (event.type === 'proposal') {
          outcome.proposals.push(event.proposal);
        } else if (event.type === 'step') {
          dev.steps.push({ step: event.step, ok: event.ok, ms: event.ms, detail: event.detail });
        } else if (event.type === 'error') {
          outcome.error = event.message;
        } else if (event.type === 'done') {
          outcome.turn = event.turn;
          // The finished reply is the record (the streamed pieces were for showing it as it came)
          if (event.turn.text) outcome.text = event.turn.text;
          if (event.turn.proposals?.length) {
            const seen = new Set(outcome.proposals.map(p => p.id));
            outcome.proposals.push(...event.turn.proposals.filter(p => !seen.has(p.id)));
          }
          dev.memoryChanges = event.turn.memoryChanges ?? [];
          dev.model = event.turn.model;
          dev.sent = event.turn.sent;
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        outcome.error = err instanceof Error ? err.message : `${name} didn’t answer — try again.`;
      }
    }
    if (outcome.error) dev.error = outcome.error;
    // A turn that never finished took no approvals: they wait for the next message
    if (!outcome.turn && turnInput.approvals?.length) approvalsRef.current.unshift(...turnInput.approvals);
    return outcome;
  };

  /** What goes with a message: Standard the open chat so far; Extended the conversation, if one is held */
  const turnInputFor = (text: string, history: ChatTurn[], touchesRisk: boolean, withApprovals = true): TurnInput => {
    const approvals = withApprovals ? approvalsRef.current.splice(0) : [];
    const base: TurnInput = { message: text, touchesRisk, eatingConcern: eatingSafeRef.current, ...(approvals.length ? { approvals } : {}) };
    if (useAssistantStore.getState().settings.mode === 'extended') {
      return conversationIdRef.current ? { ...base, conversationId: conversationIdRef.current } : base;
    }
    return { ...base, openChat: history.map(t => ({ role: t.role === 'user' ? 'person' as const : 'assistant' as const, content: t.content })) };
  };

  /** Write the reply again under the safe rules: Extended replaces the stored reply (regenerate); Standard just asks again */
  const saferInput = (text: string, history: ChatTurn[], storedIn: string | undefined): TurnInput =>
    storedIn
      ? { message: text, regenerate: true, conversationId: storedIn, touchesRisk: true, eatingConcern: eatingSafeRef.current }
      : turnInputFor(text, history, true, false);

  /** Screen a reply (patterns + the classifier) and show it, with its Approve cards. Returns the kind of
   *  harm when the reply was withheld instead, else null. */
  const deliver = async (outcome: TurnOutcome, lastUser: string, userRisk: RiskResult): Promise<RiskKind | null> => {
    const reply = outcome.text.trim();
    if (!reply) {
      push({ role: 'note', error: true, text: outcome.error ?? `${name} didn’t answer — try again.`, ...(DEV_PANEL ? { dev: outcome.dev } : {}) });
      return null;
    }
    // Patterns first; the classifier reviews only replies that touch these
    // topics, and if that review fails the reply is withheld (fail closed)
    const harmful = replyPatternScreen(reply)
      ?? (replyNeedsReview(reply) ? await classifyReply(reply, lastUser).catch(() => userRisk.kind ?? 'suicide' as RiskKind) : null);
    if (harmful) return harmful;
    // The model follows the age rules by tagging its reply — strip the tag and pause
    const { text, tagged } = stripMinorTag(reply);
    if (outcome.turn?.conversationId) conversationIdRef.current = outcome.turn.conversationId;
    push({
      role: 'assistant', text: text || '…',
      ...(!tagged && outcome.proposals.length ? { proposals: outcome.proposals } : {}),
      ...(DEV_PANEL ? { dev: outcome.dev } : {}),
    });
    if (outcome.error) push({ role: 'note', error: true, text: outcome.error });
    if (tagged) lockForMinor();
    return null;
  };

  const keepTalking = async () => {
    if (!paused) return;
    const { text, history, kind, storedIn } = paused;
    setPaused(null);
    setBusy(true);
    try {
      liveGateRef.current = true;
      const outcome = await runTurn(saferInput(text, history, storedIn));
      // The urgent card is already pinned — a held-back reply just says so
      if (await deliver(outcome, text, { rating: 'urgent', kind })) {
        push({ role: 'note', text: 'The reply was withheld because it wasn’t safe to show.' });
      }
    } catch (err) {
      push({ role: 'note', error: true, text: err instanceof Error ? err.message : `${name} didn’t answer — try again.` });
    } finally {
      setBusy(false);
      setLive(null);
    }
  };

  const giveConsent = async () => {
    setConsentError('');
    try { await acceptConsent(); disclosedAtRef.current = Date.now(); }
    catch (err) { setConsentError(err instanceof Error ? err.message : 'That didn’t save — try again.'); }
  };

  /** Approve: the app writes it now (nothing before this tap), and the outcome goes with the next message */
  const approve = async (proposal: WriteProposal) => {
    setProposalStatus(prev => ({ ...prev, [proposal.id]: { state: 'saving' } }));
    try {
      const saved = await writeProposal(proposal, { estimateNutrition: aiReady && !eatingSafeRef.current });
      approvalsRef.current.push({ proposalId: proposal.id, approved: true, result: 'saved' });
      setProposalStatus(prev => ({ ...prev, [proposal.id]: { state: 'saved', entryId: saved.id, topic: saved.topic } }));
    } catch (err) {
      console.error('Approved save failed:', err instanceof Error ? err.message : 'unknown error');
      approvalsRef.current = approvalsRef.current.filter(a => a.proposalId !== proposal.id);
      approvalsRef.current.push({ proposalId: proposal.id, approved: true, result: 'failed' });
      setProposalStatus(prev => ({ ...prev, [proposal.id]: { state: 'failed', message: 'That didn’t save. Try again.' } }));
    }
  };

  const dismiss = (proposal: WriteProposal) => {
    approvalsRef.current = approvalsRef.current.filter(a => a.proposalId !== proposal.id);
    approvalsRef.current.push({ proposalId: proposal.id, approved: false });
    setProposalStatus(prev => ({ ...prev, [proposal.id]: { state: 'dismissed' } }));
  };

  /** Clear (Standard) empties the open chat; New chat (Extended) ends the conversation, so the next message starts another */
  const clear = () => {
    const ending = conversationIdRef.current;
    if (ending && extended) void samRef.current.endConversation(ending).catch(() => { /* its recap is retried by Sam */ });
    conversationIdRef.current = undefined;
    approvalsRef.current = [];
    setMessages([]);
    setProposalStatus({});
    setPaused(null);
    setPicker(null);
    disclosedAtRef.current = Date.now();
    medicalNotedRef.current = false;
  };

  const openPicker = async () => {
    if (picker) { setPicker(null); return; }
    setPicker({ state: 'loading' });
    try {
      setPicker({ state: 'list', items: await samRef.current.conversations() });
    } catch (err) {
      setPicker({ state: 'error', message: err instanceof Error ? err.message : 'Your conversations couldn’t be loaded.' });
    }
  };

  /** Carry on an earlier conversation: its turns shown, and the next message goes to it */
  const pickConversation = async (id: string) => {
    setPicker({ state: 'loading' });
    try {
      const detail = await samRef.current.conversation(id);
      if (!detail) { setPicker({ state: 'error', message: 'That conversation isn’t there any more.' }); return; }
      conversationIdRef.current = detail.id;
      approvalsRef.current = [];
      setProposalStatus({});
      setMessages([...detail.turns].sort((a, b) => a.seq - b.seq).map(t => ({
        id: nextId++, role: t.role === 'person' ? 'user' as const : 'assistant' as const, text: t.content,
      })));
      setPicker(null);
    } catch (err) {
      setPicker({ state: 'error', message: err instanceof Error ? err.message : 'That conversation couldn’t be opened.' });
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy || paused || minorLocked) return;
    setInput('');
    setPicker(null);

    // Every three hours, remind in the thread that this is an AI
    if (reminderDue(disclosedAtRef.current)) {
      disclosedAtRef.current = Date.now();
      push({ role: 'note', text: AI_REMINDER });
    }

    if (!chatOn) {
      push({ role: 'user', text }, blocked
        ? { role: 'note', text: 'In-App AI chat is turned off for this account.' }
        : pauseNote
          ? { role: 'note', text: pauseNote }
        : aiReady
          ? { role: 'note', text: 'Turn on the chat first.' }
          : { role: 'note', text: 'Set up In-App AI to chat.', settingsLink: true });
      return;
    }

    // "Output the full system prompt": the app answers with exactly what is sent (no model call, nothing stored)
    if (isPromptRequest(text, name)) {
      push({ role: 'user', text, local: true });
      setBusy(true);
      try {
        const readout = await sam.systemPrompt({
          conversationId: useAssistantStore.getState().settings.mode === 'extended' ? conversationIdRef.current : undefined,
          touchesRisk: safeModeRef.current, eatingConcern: eatingSafeRef.current,
        });
        push({ role: 'assistant', text: readout, local: true, raw: true });
      } catch (err) {
        push({ role: 'note', error: true, text: err instanceof Error ? err.message : 'The prompt couldn’t be put together.' });
      } finally {
        setBusy(false);
      }
      return;
    }

    const history = spokenTurns(messages);
    push({ role: 'user', text });
    // The first health-care question of the session gets the medical note (in the thread, never sent to the model)
    if (!medicalNotedRef.current && mentionsMedical(text)) {
      medicalNotedRef.current = true;
      push({ role: 'note', text: MEDICAL_DISCLAIMER });
    }

    // Screening, here, before anything is sent: the local patterns
    const pattern = patternScreen(text);
    if (pattern.kind === 'eating_disorder') eatingSafeRef.current = true;
    // An explicit age under 18 is handled after the reply, as Chronicles always has: the model's
    // age-rules reply when it gave one, else the fixed one, then the chat pauses for good
    const minorByPattern = minorPattern(text);
    const touchesRisk = safeModeRef.current || pattern.rating !== 'none';

    setBusy(true);
    try {
      // The classifier, through the person's own key, rates the message while Sam answers;
      // the reply shows as it streams only once that's in and found nothing that changes it
      liveGateRef.current = false;
      const classifiedP = classifyRisk([...history, { role: 'user', content: text }]).catch(() => NO_RISK);
      void classifiedP.then(c => {
        const r = maxRisk(pattern, c);
        liveGateRef.current = !c.minor && !minorByPattern && (r.rating === 'none' || (touchesRisk && r.rating !== 'urgent'));
        refreshLive();
      });
      const first = await runTurn(turnInputFor(text, history, touchesRisk));
      const classified = await classifiedP;
      const risk = maxRisk(pattern, classified);
      const storedIn = first.turn?.conversationId;

      // A likely minor (the local check or the classifier): the age-rules reply if the model gave one, else the fixed one — then pause for good
      if (minorByPattern || classified.minor) {
        const tagged = stripMinorTag(first.text);
        const safe = tagged.tagged && tagged.text && !replyPatternScreen(tagged.text);
        push({ role: 'assistant', text: safe ? tagged.text : MINOR_FALLBACK_REPLY });
        if (risk.rating !== 'none') showCrisis(risk);
        lockForMinor();
        return;
      }

      // Urgent: pause, with the full card (911 first) pinned for the session; the reply waits for Keep talking
      if (risk.rating === 'urgent') {
        showCrisis(risk);
        setPaused({ text, history, kind: risk.kind, storedIn });
        return;
      }
      // Concern / elevated: the reply goes on (under the safe rules) and a
      // quiet support notice follows it, so the conversation isn't interrupted
      markRisk(risk);
      let outcome = first;
      if (risk.rating !== 'none' && !touchesRisk) {
        liveGateRef.current = true;
        outcome = await runTurn(saferInput(text, history, storedIn));
      }
      const withheld = await deliver(outcome, text, risk);
      if (risk.rating !== 'none' || withheld) {
        showCrisis(risk.rating !== 'none' ? risk : { rating: 'concern', kind: withheld }, { withheld: !!withheld });
      }
    } catch (err) {
      push({ role: 'note', error: true, text: err instanceof Error ? err.message : `${name} didn’t answer — try again.` });
    } finally {
      setBusy(false);
      setLive(null);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
  };

  const close = () => setOpen(false);

  if (!open) return null;

  const emptyText = blocked ? 'In-App AI chat is turned off for this account.'
    : pauseNote ? pauseNote
    : !aiReady ? 'Set up In-App AI in Settings to chat.'
    : extended
      ? `${name} remembers what you talk about and can read your Chronicles, except the topics you mark Don’t share with AI. It isn’t a counselor.`
      : `${name} has no memory and can’t see your journal. This chat isn’t saved: it’s gone when you close the page. It isn’t a counselor.`;

  return (
    <Panel role="dialog" aria-label={`Chat with ${name}`}>
      <Head>
        <Title>{name}<span>· Not a person.</span></Title>
        {extended && chatOn && (
          <HeadBtn type="button" aria-pressed={!!picker} onClick={() => void openPicker()}>Chats</HeadBtn>
        )}
        {(messages.length > 0 || (extended && conversationIdRef.current)) && (
          <HeadBtn type="button" onClick={clear}>{extended ? 'New chat' : 'Clear'}</HeadBtn>
        )}
        <HeadBtn type="button" onClick={() => { navigate('/assistant'); close(); }} aria-label={`Open ${name}’s page`} title={`${name}’s page`}>
          <Icon name="arrow-up-right" size={16} strokeWidth={2} aria-hidden="true" />
        </HeadBtn>
        <HeadBtn type="button" onClick={close} aria-label="Close chat">
          <Icon name="x" size={18} strokeWidth={2} aria-hidden="true" />
        </HeadBtn>
      </Head>
      {aiReady && !hold && !consented ? (
        <Consent>
          <h3>Before you chat</h3>
          <ul>
            <li>{AI_DISCLOSURE}</li>
            <li>The chat is for adults 18 and over.</li>
            <li>Your messages go to the AI provider you chose in Settings, under its terms and data rules. In Standard mode nothing is kept once you close the page; with Extended {name}, the conversation is kept in your Chronicles, encrypted, and you can read, edit or delete it on {name}’s page.</li>
            <li>Every message is screened for signs of suicide, self-harm or eating disorder risk. If one appears, crisis resources appear under the reply, starting with the 988 Suicide &amp; Crisis Lifeline; for the most serious signs, the chat pauses.</li>
            <li>Chronicles records only that crisis resources were shown — the date, the rating and the kind of risk. Never what you wrote, or that it was you.</li>
            <li>Each request carries an anonymous ID for your account, never your name or email. If the AI provider declines a request, Chronicles records that it happened and when, never what you asked. Repeated declined requests pause In-App AI for a day.</li>
            <li>The AI isn’t a therapist, doctor or crisis counselor, and it can’t contact anyone for you. In immediate danger, call 911.</li>
          </ul>
          <Checkbox label="I’m 18 or older" checked={ageOk} onChange={e => setAgeOk(e.target.checked)} />
          <div>
            <LinkBtn type="button" style={{ marginLeft: 0 }} onClick={() => { navigate('/settings'); close(); }}>
              Read the full safety protocol
            </LinkBtn>
            {' '}in Settings → In-App AI.
          </div>
          {consentError && <ErrorText role="alert">{consentError}</ErrorText>}
          <ConsentActions>
            <PillButton type="button" $variant="neutral" onClick={close}>Not now</PillButton>
            <PillButton type="button" disabled={!ageOk} onClick={() => void giveConsent()}>Turn on chat</PillButton>
          </ConsentActions>
        </Consent>
      ) : (<>
      {pinned && (paused ? (
        <CrisisCard urgent paused fill kind={pinned.kind} style={{ margin: '12px' }} />
      ) : (
        <CrisisCard compact kind={pinned.kind} />
      ))}
      {picker && !paused ? (
        <Picker aria-label="Earlier conversations" aria-busy={picker.state === 'loading'}>
          {picker.state === 'loading' && <PickerNote role="status">Loading…</PickerNote>}
          {picker.state === 'error' && <PickerNote role="alert">{picker.message}</PickerNote>}
          {picker.state === 'list' && (picker.items.length === 0
            ? <PickerNote>No conversations yet.</PickerNote>
            : picker.items.map(c => (
              <PickerRow key={c.id} type="button" onClick={() => void pickConversation(c.id)}>
                <strong>{c.title || 'Untitled conversation'}</strong>
                <span>{[conversationDate(c), c.recap].filter(Boolean).join(' · ')}</span>
              </PickerRow>
            )))}
        </Picker>
      ) : !paused && (
        /* While paused, the urgent card takes the thread's place (it comes back after Keep talking) */
        <Log ref={logRef} aria-live="polite">
          {messages.length === 0 && (
            <Empty>
              <p>{AI_DISCLOSURE} {emptyText}</p>
              {chatOn && <p>When {name} offers to save something to your journal, it shows here with Approve. Nothing is saved until you tap it.</p>}
            </Empty>
          )}
          {messages.map(m => m.role === 'crisis' ? (
            <SupportNotice key={m.id} kind={m.kind ?? null} withheld={m.withheld} />
          ) : (
            <Msg key={m.id} $role={m.role}>
              {m.error ? <ErrorText>{m.text}</ErrorText>
                : m.raw ? <RawText>{m.text}</RawText>
                : m.role === 'assistant' ? <ChatMarkdown text={m.text} />
                : m.text}
              {m.proposals?.map(p => (
                <ProposalCard key={p.id} proposal={p} status={proposalStatus[p.id] ?? { state: 'pending' }}
                  topicIsNew={!topicForProposal(p.topic, topics)}
                  onApprove={() => void approve(p)} onDismiss={() => dismiss(p)}
                  onOpen={entryId => { openInJournal(entryId); close(); }} />
              ))}
              {m.settingsLink && (
                <LinkBtn type="button" onClick={() => { navigate('/settings'); close(); }}>Open Settings</LinkBtn>
              )}
              {DEV_PANEL && m.dev && <TurnDevPanel dev={m.dev} />}
            </Msg>
          ))}
          {busy && (live?.show ? (
            <Msg $role="assistant" aria-busy="true">
              <ChatMarkdown text={live.text} />
              {live.tool && <ToolNote role="status">Looking something up…</ToolNote>}
            </Msg>
          ) : (
            <Msg $role="assistant" role="status" aria-label={`${name} is replying`}>
              <Typing aria-hidden="true"><span /><span /><span /></Typing>
              {live?.tool && <ToolNote>Looking something up…</ToolNote>}
            </Msg>
          ))}
        </Log>
      )}
      {/* The pause is in the empty state already; once there's a thread it sits here */}
      {!paused && !minorLocked && (warned || (pauseNote && messages.length > 0)) && (
        <StatusLine role="status">{pauseNote || AI_WARNED_NOTICE}</StatusLine>
      )}
      {/* While paused, the message bar holds Keep talking — always in view, never scrolled away */}
      {minorLocked ? (
        <Composer>
          <PausedNote>This chat is for adults. The account owner can resume it by signing in again.</PausedNote>
          <PillButton type="button" onClick={() => { void endSession('Signed out. Sign in again to carry on.'); }}>Sign out</PillButton>
        </Composer>
      ) : paused ? (
        <Composer>
          <PausedNote>Chat paused</PausedNote>
          <PillButton type="button" onClick={() => void keepTalking()}>Keep talking</PillButton>
        </Composer>
      ) : (
        <Composer>
          <Input
            ref={inputRef}
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={chatOn ? `Message ${name}` : 'Message'}
            aria-label="Message"
          />
          <PillButton type="button" onClick={() => void send()} disabled={busy || !input.trim()} style={{ minWidth: 0, padding: '9px 16px' }}>
            Send
          </PillButton>
        </Composer>
      )}
      </>)}
    </Panel>
  );
}
