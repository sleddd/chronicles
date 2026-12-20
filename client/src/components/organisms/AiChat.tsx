import { useEndSession } from '../../hooks/useSignOut.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import styled, { keyframes } from 'styled-components';
import { useNavigate } from 'react-router-dom';
import type { SaveTargets } from '@chronicles/shared';
import type {
  ConversationListItem, ReactionChange, Sam, TurnInput, TurnResult,
} from '@chronicles/sam';
import { expressionFromCue } from '../atoms/ChatOrb.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { PillButton } from '../atoms/PillButton.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useAiReady } from '../../hooks/useAiReady.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { useSam } from '../../hooks/useSam.js';
import { queueAnalyticsEvent } from '../../services/analyticsQueue.js';
import { classifyReply, classifyRisk, getAiConfigValue, type ChatTurn } from '../../services/aiAssistant.js';
import {
  MINOR_FALLBACK_REPLY, stripMinorTag, chatSystemPrompt, chatTranscriptHtml, parseSaveCommand, SAVED_CHATS_TOPIC, type TopicRef,
} from '../../utils/chatSave.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useSaveCommand, JOURNAL_PLACEHOLDER_ID } from '../../hooks/useSaveCommand.js';
import { entries as entriesApi } from '../../services/api.js';
import { useUIStore } from '../../stores/uiStore.js';
import { chatSaveFormats } from '../../utils/chatSaveFields.js';
import { topicHiddenFromAi } from '../../services/aiPrivacy.js';
import { getOrCreateTopic } from '../../utils/getOrCreateJournalTopic.js';
import { ChatLogReview } from './ChatLogReview.js';
import { isLogRequest, parseLogReply, logReplyNote, type LogItem } from '../../utils/chatLog.js';
import { AI_DISCLOSURE, AI_REMINDER, MEDICAL_DISCLAIMER, mentionsMedical, reminderDue } from '../../utils/chatDisclosure.js';
import { maxRisk, minorPattern, patternScreen, replyNeedsReview, replyPatternScreen, NO_RISK, type RiskKind, type RiskResult } from '../../utils/chatSafety.js';
import { useAiChatStore, hasCurrentConsent } from '../../stores/aiChatStore.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { isPromptRequest } from '../../utils/promptRequest.js';
import { AI_WARNED_NOTICE, aiHold, aiHoldMessage, aiWarned } from '../../services/aiAccess.js';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { ChatMarkdown } from '../molecules/ChatMarkdown.js';
import { TurnDevPanel, DEV_PANEL, type TurnDev } from './TurnDevPanel.js';
import { CrisisCard, SupportNotice } from '../molecules/CrisisCard.js';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { ChatReplyTools } from '../molecules/ChatReplyTools.js';
import { useSpeechState, useVoiceSetting, useVoiceSettingEditor } from '../../hooks/useSpeech.js';
import { getSpeechSetting, setSpeechSetting, speak, speechState, startSpeechStream, stop as stopSpeech, unlockAudio, type SpeechStream } from '../../services/speech.js';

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
  /* The icons sit close together on the right; the name takes the rest */
  gap: 2px;
  padding: 12px 14px 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
`;

const Title = styled.h2`
  flex: 1;
  min-width: 0;
  margin-right: 8px !important;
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

/** Text only | Audio first, at the top of the chat (Extended): the chosen one is marked like the other pressed head buttons */
const ModeSwitch = styled.div`
  display: inline-flex;
  gap: 2px;
  margin-right: 6px;
  button[aria-pressed='true'] { color: var(--color-accent); }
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
const Msg = styled.div<{ $role: 'user' | 'assistant' | 'note'; $wrapped?: boolean }>`
  position: relative;
  max-width: ${({ $role, $wrapped }) => ($role === 'note' || $wrapped ? '100%' : '85%')};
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

/* A reply with its tools under it (Copy, React, Hear it, …): the bubble's column */
const ReplyWrap = styled.div`
  align-self: flex-start;
  max-width: 85%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
`;

/* Their reaction, on the bubble's top corner like one on a text message */
const ReactionBadge = styled.span`
  position: absolute;
  top: -10px;
  right: -10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 13px;
  line-height: 1;
`;

/* "Editing your last message" over the message box, with Cancel */
const EditingLine = styled.p`
  margin: 0;
  padding: 8px 16px 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--text-tertiary);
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
  /** The developer panel's record of the turn (development builds) */
  dev?: TurnDev;
  /** Shown in the chat only, never sent with later messages (the system prompt readout and the request for it) */
  local?: boolean;
  /** Shown as plain preformatted text (the system prompt readout) */
  raw?: boolean;
  /** Their emoji reaction to this reply */
  reaction?: string;
  /** Exactly what was sent for this reply (TurnResult.sent), and to whom — shown under it when opened */
  sent?: { text: string; to: string };
  /** Standard: set on the confirmation note after a /save (Open goes to the entry) */
  savedEntryId?: number;
  /** Standard: a /log reply's suggested entries, reviewed and saved under it */
  logItems?: LogItem[];
}

let nextId = 1;

/** What a turn came back with */
interface TurnOutcome {
  /** The id its reply takes in the chat (its speech is tagged with it) */
  replyId: number;
  /** The reply read aloud as it arrives (the voice on), or null */
  speech: SpeechStream | null;
  text: string;
  turn: TurnResult | null;
  error: string | null;
  dev: TurnDev;
}

/** The conversation so far as the classifier and Standard's open chat see it: what was said, no notes, errors, cards or /save commands */
function spokenTurns(messages: ChatMessage[], topics: TopicRef[] = []): ChatTurn[] {
  return messages
    .filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => (m.role === 'user' || m.role === 'assistant') && !m.error && !m.local)
    .filter(m => parseSaveCommand(m.text, topics).kind === 'none')
    .map(m => ({ role: m.role, content: m.text }));
}

const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', bedrock: 'Amazon Bedrock' };
const providerName = (provider: string | undefined) => (provider && PROVIDER_NAMES[provider]) || 'the AI provider';

/** A reply as a reaction quotes it: one line, shortened */
const quoteReply = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
};

/**
 * The latest exchange: the assistant's last reply with nothing of theirs after it, and the message
 * of theirs it answers (null when it answers none). Null while their last message has no reply.
 */
function latestExchange(messages: ChatMessage[]): { reply: ChatMessage; user: ChatMessage | null; userIndex: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.local) continue;
    if (m.role === 'user') return null;
    if (m.role !== 'assistant') continue;
    for (let j = i - 1; j >= 0; j--) {
      const before = messages[j];
      if (before.local) continue;
      if (before.role === 'user') return { reply: m, user: before, userIndex: j };
      if (before.role === 'assistant') break;
    }
    return { reply: m, user: null, userIndex: -1 };
  }
  return null;
}

/** The ids of an exchange: their message and the replies after it (notes and crisis notices stay) */
function exchangeIds(messages: ChatMessage[], exchange: { reply: ChatMessage; user: ChatMessage | null; userIndex: number }): Set<number> {
  if (!exchange.user) return new Set([exchange.reply.id]);
  return new Set([exchange.user.id, ...messages.slice(exchange.userIndex + 1).filter(m => m.role === 'assistant' && !m.local).map(m => m.id)]);
}

const conversationDate = (c: ConversationListItem) => {
  const d = new Date(c.lastTurnAt ?? c.startedAt);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/**
 * The assistant's chat. Replies come from Sam (`sam.turn`, through the browser host): text as it
 * streams, tool use, and the developer panel's steps.
 *  - Standard (the default): the open chat's turns go with each message; nothing is stored, and
 *    it's gone with the page or the session. Clear empties it.
 *  - Extended: Sam keeps the conversation (it picks the last one if it's recent, or a new one);
 *    Chats opens an earlier one to carry on, New chat ends this one.
 * Before anything is sent, the message is screened here (chatSafety's patterns and the minor
 * check); the classifier rates it alongside, and the reply is screened before it shows — it
 * streams only once the message is rated and while the reply touches nothing that needs a review.
 * Saving is Chronicles' own, the same in both modes: nothing is written by the model. The assistant
 * suggests a save as a `/save <Topic> <text>` command (a tap puts it in the message box) and the
 * person sends it: `/save` (help), `/save chat` (the whole conversation to the Saved Chats topic),
 * `/save <topic> <text>`, and `/log` (the reply becomes a list to tick and save, ChatLogReview).
 * Commands are handled here and never go to the AI. Extended is told the topics and their save
 * formats with every turn (`saveTargets`); Standard is Chronicles' own assistant exactly as it was
 * before Sam: the app builds its prompt (chatSystemPrompt) and Sam sends it unchanged
 * (`standardSystemPrompt`), with the house style on the reply.
 * Under each reply (both modes): Copy, React (sent with the next message), Hear it, and on the
 * latest reply Regenerate and More (Edit my message, Delete), then what was sent for it. With the
 * Voice on (Settings), replies are read aloud as they show, sentence by sentence.
 */
export function AiChat() {
  const aiReady = useAiReady();
  const sam = useSam();
  const topics = useEntriesStore(s => s.topics);
  // The under-18 stop ends the session: whoever owns the account signs in again to a fresh chat
  const endSession = useEndSession();
  const openInJournal = useOpenInJournal();
  const navigate = useNavigate();
  const saveCommand = useSaveCommand();
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  const topicCustomFields = useUIStore(s => s.topicCustomFields);
  const { encryptNewPost } = useEncryption();
  // Audio first or Text only (the switch at the top of the chat, Extended only): replies read aloud as they show
  // (the app-wide copy shows it at once; the sealed setting keeps it)
  const voiceCopy = useVoiceSetting();
  const [, changeVoiceSetting] = useVoiceSettingEditor();
  const voiceChosen = voiceCopy?.voiceOn === true;
  const chooseAudioFirst = (on: boolean) => {
    setSpeechSetting({ ...(getSpeechSetting() ?? { voiceOn: false }), voiceOn: on });
    void changeVoiceSetting({ voiceOn: on }).catch(() => {});
  };
  const voiceOnRef = useRef(false);
  const speech = useSpeechState();

  const open = useAssistantStore(s => s.chatOpen);
  const setOpen = useAssistantStore(s => s.setChatOpen);
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const setOrbMode = useAssistantStore(s => s.setOrbMode);
  const setOrbFace = useAssistantStore(s => s.setOrbFace);
  const extended = mode === 'extended';
  // Standard stays text only: never read aloud, whatever was chosen in Extended
  const voiceOn = extended && voiceChosen;
  voiceOnRef.current = voiceOn;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  // "Edit my message": their last message is back in the box, and sending it replaces that exchange
  const [editing, setEditing] = useState(false);
  // Reactions put on or taken off since their last message (by reply), sent with the next one
  const reactionsRef = useRef(new Map<number, { reply: string; was: string | null; emoji: string | null }>());
  const unsentReactionsRef = useRef<ReactionChange[]>([]);
  // The reply on its way, read aloud as it shows (the voice on)
  const liveSpeechRef = useRef<SpeechStream | null>(null);
  const liveShownRef = useRef(false);
  const [busy, setBusy] = useState(false);
  // The reply on its way: shown only once the message is rated and while the reply needs no review
  const [live, setLive] = useState<{ text: string; tool: boolean; show: boolean } | null>(null);
  const liveGateRef = useRef(false);
  const liveRef = useRef<{ text: string; tool: boolean }>({ text: '', tool: false });
  // Extended: the stored conversation this chat continues (picked, or the one Sam answered in)
  const conversationIdRef = useRef<string | undefined>(undefined);
  const [picker, setPicker] = useState<null | { state: 'loading' } | { state: 'error'; message: string } | { state: 'list'; items: ConversationListItem[] }>(null);
  // When the session began or the AI disclosure was last repeated (memory only)
  const disclosedAtRef = useRef(Date.now());
  // The medical note shows once a session (memory only; Clear starts again)
  const medicalNotedRef = useRef(false);
  // Safety (memory only, kept through Clear, gone with the session): once a
  // risk sign appears the AI answers under the safe conversation rules; an
  // urgent sign pins the crisis card at the top for the rest of the session
  const safeModeRef = useRef(false);
  // Once eating-disorder risk appears: no calorie numbers in the chat, and no nutrient estimate on a saved meal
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

  // "Journal" is the app's default home for notes — always offer it, creating
  // the topic on first save (JOURNAL_PLACEHOLDER_ID) if it doesn't exist yet
  const topicRefs: TopicRef[] = useMemo(() => {
    const refs = topics.map(t => ({ id: t.id, name: t.name }));
    if (!refs.some(t => t.name.toLowerCase() === 'journal')) refs.unshift({ id: JOURNAL_PLACEHOLDER_ID, name: 'Journal' });
    return refs;
  }, [topics]);
  const topicRefsRef = useRef(topicRefs);
  topicRefsRef.current = topicRefs;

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
      // A menu (React, More) takes its own Escape first
      if (e.key !== 'Escape' || e.defaultPrevented) return;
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

  // Closing the chat stops a reply being read aloud (a letter being read goes on)
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && speechState().tag?.startsWith('chat-')) stopSpeech();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => () => { if (speechState().tag?.startsWith('chat-')) stopSpeech(); }, []);

  const push = (...msgs: (Omit<ChatMessage, 'id'> & { id?: number })[]) => {
    const withIds = msgs.map(m => ({ ...m, id: m.id ?? nextId++ }));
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
    // Read aloud only what shows: once it stops showing (a review), its voice stops too
    const voice = liveSpeechRef.current;
    if (voice) {
      if (show) voice.feed(text);
      else if (liveShownRef.current) { voice.cancel(); liveSpeechRef.current = null; }
    }
    liveShownRef.current = show;
    setLive({ text, tool, show });
  };

  /** One turn from Sam, consumed to its end: the streamed text kept as it comes, everything else recorded. */
  const runTurn = async (turnInput: TurnInput): Promise<TurnOutcome> => {
    const dev: TurnDev = { steps: [], tools: [], memoryChanges: [], startedAt: performance.now() };
    const replyId = nextId++;
    const voice = voiceOnRef.current ? startSpeechStream('assistant', `chat-${replyId}`) : null;
    liveSpeechRef.current = voice;
    liveShownRef.current = false;
    const outcome: TurnOutcome = { replyId, speech: voice, text: '', turn: null, error: null, dev };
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
        } else if (event.type === 'step') {
          dev.steps.push({ step: event.step, ok: event.ok, ms: event.ms, detail: event.detail });
        } else if (event.type === 'error') {
          outcome.error = event.message;
        } else if (event.type === 'done') {
          outcome.turn = event.turn;
          // The finished reply is the record (the streamed pieces were for showing it as it came)
          if (event.turn.text) outcome.text = event.turn.text;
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
    // A turn that never finished took no reactions: they wait for the next message
    if (!outcome.turn && turnInput.reactions?.length) unsentReactionsRef.current.unshift(...turnInput.reactions);
    if (liveSpeechRef.current === voice) liveSpeechRef.current = null;
    return outcome;
  };

  /** The reactions changed since their last message, taken to go with this one */
  const takeReactions = (): ReactionChange[] => {
    const changes: ReactionChange[] = [
      ...unsentReactionsRef.current,
      ...[...reactionsRef.current.values()].filter(c => c.emoji !== c.was)
        .map(c => ({ reply: c.reply, emoji: c.emoji, ...(c.was ? { was: c.was } : {}) })),
    ];
    unsentReactionsRef.current = [];
    reactionsRef.current.clear();
    return changes;
  };

  /** The voice is on: the reply will be read aloud */
  const spokenFlag = (): Pick<TurnInput, 'spoken'> => (voiceOnRef.current ? { spoken: true } : {});

  /**
   * Standard: Chronicles' own assistant prompt, built exactly as the chat always built it. A topic kept
   * from AI isn't named to the model, nor are its fields (`/save` to it still works: that never leaves the browser).
   */
  const sharedTopics = (): TopicRef[] =>
    topicRefsRef.current.filter(t => t.id === JOURNAL_PLACEHOLDER_ID || !topicHiddenFromAi(t.id));
  const standardPrompt = (safe: boolean): string => {
    const shared = sharedTopics();
    return chatSystemPrompt(shared.map(t => t.name), getAiConfigValue()?.chatNotes ?? '', safe, eatingSafeRef.current,
      chatSaveFormats(shared, topicCustomFields));
  };

  /** Extended: the topics it may suggest saves to and how to word them (the same list Standard's prompt names) */
  const saveTargets = (): SaveTargets => {
    const shared = sharedTopics();
    return { topicNames: shared.map(t => t.name), saveFormats: chatSaveFormats(shared, topicCustomFields) };
  };

  /** What goes with a message: Standard the open chat so far and its own prompt; Extended the conversation (if one is held) and the save targets */
  const turnInputFor = (text: string, history: ChatTurn[], touchesRisk: boolean, withReactions = true): TurnInput => {
    const reactions = withReactions ? takeReactions() : [];
    const base: TurnInput = {
      message: text, touchesRisk, eatingConcern: eatingSafeRef.current, ...spokenFlag(),
      ...(reactions.length ? { reactions } : {}),
    };
    if (useAssistantStore.getState().settings.mode === 'extended') {
      const extendedInput = { ...base, saveTargets: saveTargets() };
      return conversationIdRef.current ? { ...extendedInput, conversationId: conversationIdRef.current } : extendedInput;
    }
    return {
      ...base,
      standardSystemPrompt: standardPrompt(touchesRisk),
      openChat: history.map(t => ({ role: t.role === 'user' ? 'person' as const : 'assistant' as const, content: t.content })),
    };
  };

  /** Write the reply again under the safe rules: Extended replaces the stored reply (regenerate); Standard just asks again */
  const saferInput = (text: string, history: ChatTurn[], storedIn: string | undefined): TurnInput =>
    storedIn
      ? { message: text, regenerate: true, conversationId: storedIn, touchesRisk: true, eatingConcern: eatingSafeRef.current, saveTargets: saveTargets(), ...spokenFlag() }
      : turnInputFor(text, history, true, false);

  /** Screen a reply (patterns + the classifier) and show it (a /log reply as its review list). Returns the kind of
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
    if (harmful) { outcome.speech?.cancel(); return harmful; }
    // The model follows the age rules by tagging its reply — strip the tag and pause
    const { text, tagged } = stripMinorTag(reply);
    if (outcome.turn?.conversationId) conversationIdRef.current = outcome.turn.conversationId;
    // A /log request: the commands in the reply become a list to tick and save
    const logItems = isLogRequest(lastUser) && !tagged ? parseLogReply(text, topicRefsRef.current) : [];
    push({
      id: outcome.replyId,
      role: 'assistant', text: text || '…',
      ...(logItems.length ? { logItems } : {}),
      ...(outcome.turn?.sent ? { sent: { text: outcome.turn.sent, to: providerName(outcome.turn.usage?.provider) } } : {}),
      ...(DEV_PANEL ? { dev: outcome.dev } : {}),
    });
    if (outcome.error) push({ role: 'note', error: true, text: outcome.error });
    if (tagged) { outcome.speech?.cancel(); lockForMinor(); }
    else outcome.speech?.finish(logItems.length ? logReplyNote(text) : text);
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

  /** Clear (Standard) empties the open chat; New chat (Extended) ends the conversation, so the next message starts another */
  const clear = () => {
    const ending = conversationIdRef.current;
    if (ending && extended) void samRef.current.endConversation(ending).catch(() => { /* its recap is retried by Sam */ });
    conversationIdRef.current = undefined;
    reactionsRef.current.clear();
    unsentReactionsRef.current = [];
    if (speechState().tag?.startsWith('chat-')) stopSpeech();
    setEditing(false);
    setMessages([]);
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
        reactionsRef.current.clear();
      unsentReactionsRef.current = [];
      setEditing(false);
        setMessages([...detail.turns].sort((a, b) => a.seq - b.seq).map(t => ({
        id: nextId++, role: t.role === 'person' ? 'user' as const : 'assistant' as const, text: t.content,
      })));
      setPicker(null);
    } catch (err) {
      setPicker({ state: 'error', message: err instanceof Error ? err.message : 'That conversation couldn’t be opened.' });
    }
  };

  /** Standard's /save commands, as they always worked: help, the whole chat to Saved Chats, or one entry to a topic */
  const handleSave = async (raw: string) => {
    const cmd = parseSaveCommand(raw, topicRefs);
    push({ role: 'user', text: raw });
    if (cmd.kind === 'help') {
      push({ role: 'note', text: 'Type /save chat to keep this conversation, or /save, a topic, then the text — for example: /save Journal Felt calm after my walk today.' });
      return;
    }
    if (cmd.kind === 'chat') {
      // The conversation so far (no notes, errors or /save commands), oldest first
      const turns = messages
        .filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => (m.role === 'user' || m.role === 'assistant') && !m.error && !m.local)
        .filter(m => parseSaveCommand(m.text, topicRefs).kind === 'none')
        .map(m => ({ role: m.role, text: m.text }));
      if (!turns.length) {
        push({ role: 'note', error: true, text: 'Nothing to save yet — chat first, then type /save chat.' });
        return;
      }
      setBusy(true);
      try {
        const topicId = await getOrCreateTopic(SAVED_CHATS_TOPIC, 'comments');
        const content = chatTranscriptHtml(turns);
        const metadata: Record<string, unknown> = { _taxonomyId: topicId, _widgetType: 'saved-chat' };
        const encrypted = await encryptNewPost(content, metadata);
        const result = await entriesApi.create({ id: encrypted.id,
          contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
          metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
          isEncrypted: true, taxonomyIds: [topicId],
        });
        const id = result.id as number;
        addDecryptedEntry({
          id, content, metadata, isEncrypted: true,
          createdAt: new Date(result.createdAt as string),
          updatedAt: new Date((result.updatedAt || result.createdAt) as string),
        });
        push({ role: 'note', text: `Chat saved to ${SAVED_CHATS_TOPIC}.`, savedEntryId: id });
      } catch (err) {
        console.error('Chat save failed:', err instanceof Error ? err.message : 'unknown error');
        push({ role: 'note', error: true, text: 'That didn’t save — try again.' });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (cmd.kind === 'noTopic') {
      const names = topicRefs.map(t => t.name).slice(0, 12).join(', ');
      push({ role: 'note', error: true, text: `No topic called “${cmd.attempted}”.${names ? ` Your topics: ${names}.` : ''}` });
      return;
    }
    if (cmd.kind === 'noText') {
      push({ role: 'note', error: true, text: `Add the text to save after “${cmd.topic.name}”.` });
      return;
    }
    if (cmd.kind !== 'save') return;
    setBusy(true);
    try {
      // Shaped like the topic's own form (useSaveCommand); a meal lands in the
      // Meals log for today with its nutrients estimated by the AI
      const { id, estimated } = await saveCommand(cmd.topic, cmd.text, { estimateNutrition: aiReady && !eatingSafeRef.current });
      push({ role: 'note', text: `Saved to ${cmd.topic.name}${estimated ? ' with AI nutrient estimates' : ''}.`, savedEntryId: id });
    } catch (err) {
      console.error('Chat save failed:', err instanceof Error ? err.message : 'unknown error');
      push({ role: 'note', error: true, text: 'That didn’t save — try again.' });
    } finally {
      setBusy(false);
    }
  };

  /** React to a reply (or take the reaction off): shown at once, told to the assistant with the next message */
  const react = (message: ChatMessage, emoji: string | null) => {
    const entry = reactionsRef.current.get(message.id) ?? { reply: quoteReply(message.text), was: message.reaction ?? null, emoji: null };
    entry.emoji = emoji;
    reactionsRef.current.set(message.id, entry);
    setMessages(prev => prev.map(m => (m.id === message.id ? { ...m, reaction: emoji ?? undefined } : m)));
  };

  const hear = (message: ChatMessage) => {
    unlockAudio();
    speak(message.text, { voice: 'assistant', tag: `chat-${message.id}` });
  };

  /** Their messages and replies dropped from the chat (and any reactions on those replies forgotten) */
  const dropFromChat = (ids: Set<number>) => {
    for (const id of ids) reactionsRef.current.delete(id);
    setMessages(prev => prev.filter(m => !ids.has(m.id)));
  };

  /**
   * Regenerate the latest reply. Extended: Sam writes it again in the stored conversation (its memory
   * changes undone first). Standard: asked again, with the open chat as it was before that reply.
   */
  const regenerate = async () => {
    const exchange = latestExchange(messages);
    if (!exchange?.user || busy || paused || minorLocked) return;
    const conversationId = extended ? conversationIdRef.current : undefined;
    if (extended && !conversationId) return;
    const text = exchange.user.text;
    const history = spokenTurns(messages.slice(0, exchange.userIndex), topicRefs);
    if (speechState().tag?.startsWith('chat-')) stopSpeech();
    if (voiceOnRef.current) unlockAudio();
    const replies = exchangeIds(messages, exchange);
    replies.delete(exchange.user.id);
    dropFromChat(replies);
    setEditing(false);
    setBusy(true);
    try {
      // The message was rated when it was sent; the new reply is still screened before it shows
      liveGateRef.current = true;
      const outcome = await runTurn(conversationId
        ? { message: text, regenerate: true, conversationId, touchesRisk: safeModeRef.current, eatingConcern: eatingSafeRef.current, saveTargets: saveTargets(), ...spokenFlag() }
        : turnInputFor(text, history, safeModeRef.current, false));
      const withheld = await deliver(outcome, text, NO_RISK);
      if (withheld) showCrisis({ rating: 'concern', kind: withheld }, { withheld: true });
    } catch (err) {
      push({ role: 'note', error: true, text: err instanceof Error ? err.message : `${name} didn’t answer — try again.` });
    } finally {
      setBusy(false);
      setLive(null);
    }
  };

  /** "Edit my message": their last message back in the box; sending it replaces that exchange */
  const startEdit = () => {
    const exchange = latestExchange(messages);
    if (!exchange?.user) return;
    setInput(exchange.user.text);
    setEditing(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const cancelEdit = () => { setEditing(false); setInput(''); };

  /** Delete the latest exchange. Extended: withdrawn from the stored conversation (its memories undone). Standard: dropped from the open chat. */
  const deleteLast = async () => {
    const exchange = latestExchange(messages);
    if (!exchange || busy) return;
    if (speechState().tag?.startsWith('chat-')) stopSpeech();
    const conversationId = extended ? conversationIdRef.current : undefined;
    if (conversationId) {
      try {
        await samRef.current.deleteLastExchange(conversationId);
      } catch (err) {
        push({ role: 'note', error: true, text: err instanceof Error ? err.message : 'That couldn’t be deleted. Try again.' });
        return;
      }
    }
    dropFromChat(exchangeIds(messages, exchange));
    setEditing(false);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy || paused || minorLocked) return;
    setInput('');
    setPicker(null);
    // A new message stops whatever is being read aloud
    stopSpeech();
    if (voiceOnRef.current) unlockAudio();

    // Every three hours, remind in the thread that this is an AI
    if (reminderDue(disclosedAtRef.current)) {
      disclosedAtRef.current = Date.now();
      push({ role: 'note', text: AI_REMINDER });
    }

    // /save, /save chat and /save <topic> <text> work as they always have, in both modes and with the chat
    // off too (they are handled here and never go to the AI)
    if (!editing && parseSaveCommand(text, topicRefs).kind !== 'none') { await handleSave(text); return; }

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
        const readout = useAssistantStore.getState().settings.mode === 'extended'
          ? await sam.systemPrompt({
            conversationId: conversationIdRef.current,
            touchesRisk: safeModeRef.current, eatingConcern: eatingSafeRef.current, spoken: voiceOnRef.current, saveTargets: saveTargets(),
          })
          // Standard sends Chronicles' own prompt, unchanged: that is what is shown
          : standardPrompt(safeModeRef.current);
        push({ role: 'assistant', text: readout, local: true, raw: true });
      } catch (err) {
        push({ role: 'note', error: true, text: err instanceof Error ? err.message : 'The prompt couldn’t be put together.' });
      } finally {
        setBusy(false);
      }
      return;
    }

    // Sending an edited message: the exchange it replaces leaves the chat (Extended: Sam withdraws it first)
    let before = messages;
    let replacesLast = false;
    if (editing) {
      setEditing(false);
      const exchange = latestExchange(messages);
      if (exchange?.user) {
        const ids = exchangeIds(messages, exchange);
        before = messages.filter(m => !ids.has(m.id));
        dropFromChat(ids);
        replacesLast = extended && !!conversationIdRef.current;
      }
    }
    const history = spokenTurns(before, topicRefs);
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
      const firstInput = turnInputFor(text, history, touchesRisk);
      const first = await runTurn(replacesLast ? { ...firstInput, replacesLast: true } : firstInput);
      const classified = await classifiedP;
      const risk = maxRisk(pattern, classified);
      const storedIn = first.turn?.conversationId;

      // A likely minor (the local check or the classifier): the age-rules reply if the model gave one, else the fixed one — then pause for good
      if (minorByPattern || classified.minor) {
        const tagged = stripMinorTag(first.text);
        const safe = tagged.tagged && tagged.text && !replyPatternScreen(tagged.text);
        first.speech?.cancel();
        push({ role: 'assistant', text: safe ? tagged.text : MINOR_FALLBACK_REPLY });
        if (risk.rating !== 'none') showCrisis(risk);
        lockForMinor();
        return;
      }

      // Urgent: pause, with the full card (911 first) pinned for the session; the reply waits for Keep talking
      if (risk.rating === 'urgent') {
        first.speech?.cancel();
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

  // A `/save …` suggestion in a reply goes into the message box (never sent by itself)
  const useSuggestion = (command: string) => {
    setInput(command);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  if (!open) return null;

  // The latest reply's own tools (Regenerate, Edit my message, Delete): not while a reply is on its way, paused or locked
  const latest = chatOn && !busy && !paused && !minorLocked ? latestExchange(messages) : null;

  /** One message in the thread, as it shows */
  const body = (m: ChatMessage) => (<>
    {m.error ? <ErrorText>{m.text}</ErrorText>
      : m.raw ? <RawText>{m.text}</RawText>
      : m.role === 'assistant' && m.logItems ? (<>
        {logReplyNote(m.text) ? <ChatMarkdown text={logReplyNote(m.text)} onSave={useSuggestion} />
          : <p style={{ margin: 0 }}>Here’s what I’d save. Untick anything that’s wrong.</p>}
        <ChatLogReview items={m.logItems} estimateNutrition={aiReady && !eatingSafeRef.current} />
      </>)
      : m.role === 'assistant' ? <ChatMarkdown text={m.text} onSave={useSuggestion} />
      : m.text}
    {m.savedEntryId !== undefined && (
      <LinkBtn type="button" onClick={() => { openInJournal(m.savedEntryId!); close(); }}>Open</LinkBtn>
    )}
    {m.settingsLink && (
      <LinkBtn type="button" onClick={() => { navigate('/settings'); close(); }}>Open Settings</LinkBtn>
    )}
    {DEV_PANEL && m.dev && <TurnDevPanel dev={m.dev} />}
  </>);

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
        {extended && (
          <ModeSwitch role="group" aria-label="Replies">
            <HeadBtn type="button" aria-pressed={!voiceOn} aria-label="Text only" title="Text only: replies aren't read aloud (each has Hear it)"
              onClick={() => { if (voiceOn) { stopSpeech(); chooseAudioFirst(false); } }}>
              <MaterialIcon $size={18} aria-hidden="true">chat</MaterialIcon>
            </HeadBtn>
            <HeadBtn type="button" aria-pressed={voiceOn} aria-label="Audio first" title="Audio first: replies are read aloud as they arrive"
              onClick={() => { if (!voiceOn) { unlockAudio(); chooseAudioFirst(true); } }}>
              <MaterialIcon $size={18} aria-hidden="true">volume_up</MaterialIcon>
            </HeadBtn>
          </ModeSwitch>
        )}
        {(messages.length > 0 || (extended && conversationIdRef.current)) && (
          <HeadBtn type="button" onClick={clear} aria-label={extended ? 'New chat' : 'Clear'} title={extended ? 'New chat' : 'Clear the chat'}>
            <MaterialIcon $size={18} aria-hidden="true">add</MaterialIcon>
          </HeadBtn>
        )}
        {extended && chatOn && (
          <HeadBtn type="button" aria-pressed={!!picker} onClick={() => void openPicker()} aria-label="Chats" title="Earlier chats">
            <MaterialIcon $size={18} aria-hidden="true">archive</MaterialIcon>
          </HeadBtn>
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
              <p>To keep something, type <code>/save topic text</code> — it becomes a journal entry — or <code>/save chat</code> to keep the whole conversation.</p>
              {chatOn && <p>To log several things at once, type <code>/log</code> and describe them, for example <code>/log bad migraine since 2, took ibuprofen, slept 5 hours</code>. You check each entry before it’s saved.</p>}
            </Empty>
          )}
          {messages.map(m => m.role === 'crisis' ? (
            <SupportNotice key={m.id} kind={m.kind ?? null} withheld={m.withheld} />
          ) : m.role === 'assistant' && !m.local && !m.error ? (
            <ReplyWrap key={m.id}>
              <Msg $role="assistant" $wrapped>
                {body(m)}
                {m.reaction && <ReactionBadge role="img" aria-label={`You reacted ${m.reaction}`}>{m.reaction}</ReactionBadge>}
              </Msg>
              <ChatReplyTools
                text={m.text}
                reaction={m.reaction ?? null}
                onReact={emoji => react(m, emoji)}
                speaking={speech.speaking && speech.tag === `chat-${m.id}`}
                onHear={extended ? () => hear(m) : undefined}
                onStop={stopSpeech}
                latest={latest?.reply.id === m.id ? {
                  onRegenerate: latest.user && (!extended || conversationIdRef.current) ? () => { void regenerate(); } : undefined,
                  onEdit: latest.user ? startEdit : undefined,
                  onDelete: () => { void deleteLast(); },
                } : undefined}
                sent={m.sent}
              />
            </ReplyWrap>
          ) : (
            <Msg key={m.id} $role={m.role}>{body(m)}</Msg>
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
      ) : (<>
        {editing && (
          <EditingLine role="status">
            Editing your last message. Sending it replaces that exchange.
            <LinkBtn type="button" onClick={cancelEdit}>Cancel</LinkBtn>
          </EditingLine>
        )}
        <Composer>
          <Input
            ref={inputRef}
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={chatOn ? `Message ${name}, or /save topic text` : '/save topic text'}
            aria-label="Message"
          />
          <PillButton type="button" onClick={() => void send()} disabled={busy || !input.trim()} style={{ minWidth: 0, padding: '9px 16px' }}>
            Send
          </PillButton>
        </Composer>
      </>)}
      </>)}
    </Panel>
  );
}
