import { useEndSession } from '../../hooks/useSignOut.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import styled from 'styled-components';
import { useNavigate } from 'react-router-dom';
import type { ConversationListItem } from '@chronicles/sam';
import { expressionFromCue } from '../atoms/ChatOrb.js';
import { ASSISTANT_SETTINGS_PATH, HeaderOrb } from './AssistantHeader.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { PillButton } from '../atoms/PillButton.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useAiReady } from '../../hooks/useAiReady.js';
import { useOpenInJournal } from '../../hooks/useOpenInJournal.js';
import { useSam } from '../../hooks/useSam.js';
import { chatTranscriptHtml, parseSaveCommand, SAVED_CHATS_TOPIC, type TopicRef } from '../../utils/chatSave.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useSaveCommand, JOURNAL_PLACEHOLDER_ID } from '../../hooks/useSaveCommand.js';
import { entries as entriesApi } from '../../services/api.js';
import { showFlash } from '../../services/flashNotice.js';
import { useUIStore } from '../../stores/uiStore.js';
import { getOrCreateTopic } from '../../utils/getOrCreateJournalTopic.js';
import { isLogRequest } from '../../utils/chatLog.js';
import { aiDisclosure, aiReminder, MEDICAL_DISCLAIMER, mentionsMedical, reminderDue } from '../../utils/chatDisclosure.js';
import { useAiChatStore, hasCurrentConsent } from '../../stores/aiChatStore.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { isPromptRequest } from '../../utils/promptRequest.js';
import { AI_WARNED_NOTICE, aiHold, aiHoldMessage, aiWarned } from '../../services/aiAccess.js';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { CrisisCard } from '../molecules/CrisisCard.js';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { useSpeechState, useVoiceSetting, useVoiceSettingEditor } from '../../hooks/useSpeech.js';
import { getSpeechSetting, setSpeechSetting, speak, stop as stopSpeech, unlockAudio } from '../../services/speech.js';
import { nativeSpeechAvailable, playHaptic } from '../../services/nativeFeatures.js';
import { ChatMic } from './chat/ChatMic.js';
import { ChatSettings } from './chat/ChatSettings.js';
import { useMediaQuery } from '../../hooks/useMediaQuery.js';
import { joinHeard, useChatListening } from './chat/useChatListening.js';
import {
  conversationDate, conversationMessages, exchangeIds, latestExchange, messagesFromStoredTurns, newMessageId, spokenTurns, stopChatSpeech,
  type ChatMessage,
} from './chat/chatMessages.js';
import { ErrorText, LinkBtn, Log } from './chat/chatStyles.js';
import { ChatMessageList, type ChatListActions } from './chat/ChatMessageList.js';
import { LiveReply } from './chat/LiveReply.js';
import { useChatTurn, type NewChatMessage } from './chat/useChatTurn.js';

/* ── Styles (floating overlay: the one place a shadow is allowed) ── */

/* Opened from the assistant at the top of the app (AssistantHeader). Wide screens: a panel at the
   top right, under the corner's bell. Tablets: the same panel under the top bar. Phones (≤768px):
   the whole screen, with a back arrow in its header in place of the close button. */
const PHONE = '(max-width: 768px)';

const Panel = styled.section`
  position: fixed;
  right: 24px;
  top: 64px;
  z-index: 900;
  width: 420px;
  height: min(680px, calc(100dvh - 64px - 24px));
  display: flex;
  flex-direction: column;
  background: var(--bg-app);
  border: 1px solid var(--border-default);
  /* The chat is a soft, conversational overlay — rounded on purpose */
  border-radius: 18px;
  box-shadow: var(--shadow-xl, 0 16px 48px rgba(0,0,0,0.3));
  overflow: hidden;
  ${NAV_COMPACT} {
    right: calc(12px + env(safe-area-inset-right, 0px));
    top: calc(76px + env(safe-area-inset-top, 0px) + 8px);
    height: auto;
    /* Tablets: above the tab bar while it shows */
    bottom: calc(16px + var(--tab-bar-h, env(safe-area-inset-bottom, 0px)));
    max-height: calc(100dvh - 76px - env(safe-area-inset-top, 0px) - 24px - var(--tab-bar-h, 0px));
  }
  @media ${PHONE} {
    inset: 0;
    width: auto;
    height: auto;
    max-height: none;
    border: none;
    border-radius: 0;
    box-shadow: none;
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
  }
  @media print { display: none; }
`;

const Head = styled.header`
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 12px 10px 12px 14px;
  border-bottom: 1px solid var(--border-subtle);
  @media ${PHONE} { gap: 6px; padding: 14px 10px 14px 6px; }
`;

/* The assistant's look (its orb, live), its name and what it is; the disclosure in words is in the
   thread too (the empty state, then SessionNote at the top of the thread) */
const Title = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-right: 6px;
  @media ${PHONE} { gap: 12px; }
  .orb { display: inline-flex; flex: none; }
  .text { min-width: 0; }
  h2 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 17px;
    font-weight: 600;
    line-height: 1.25;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;

const Status = styled.p`
  margin: 1px 0 0;
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 1.3;
  color: var(--text-muted);
  @media ${PHONE} { font-size: 13px; }
  &::before {
    content: '';
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--color-accent);
  }
`;

/* The header's buttons: a rounded square each; the one that is on (voice replies, the open
   settings) sits on a tint of the accent with its icon in the accent */
const HeadBtn = styled.button`
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  @media (hover: hover) { &:hover:not(:disabled) { color: var(--color-accent-soft, var(--color-accent)); } }
  &[aria-pressed='true'], &[aria-expanded='true'] {
    background: color-mix(in srgb, var(--color-accent) 24%, transparent);
    color: var(--color-accent-soft, var(--color-accent));
  }
  &:disabled { opacity: 0.4; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const BackBtn = styled(HeadBtn)`
  color: var(--color-accent-soft, var(--color-accent));
`;

const HeadRule = styled.span`
  flex: none;
  width: 1px;
  height: 22px;
  margin: 0 4px;
  background: var(--border-default);
`;

/* Everything under the header: the settings open over it, with the thread dimmed behind */
const Body = styled.div`
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

/* The AI disclosure at the top of a thread once it has messages, with when the chat began: every
   session says it, a conversation brought back (Extended) included */
const SessionNote = styled.p`
  align-self: center;
  margin: 0 0 6px;
  padding: 5px 14px;
  border-radius: 999px;
  background: var(--bg-panel);
  text-align: center;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--text-muted);
`;

/* "Editing your last message" over the message box, with Cancel */
const EditingLine = styled.p`
  margin: 0;
  padding: 8px 18px 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--text-tertiary);
`;

const Composer = styled.div`
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px 14px;
  border-top: 1px solid var(--border-subtle);
`;

/* The message bar: one rounded outline holding +, the message, the microphone and Send */
const Bar = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 5px 5px 5px 6px;
  border: 1px solid var(--border-default);
  border-radius: 26px;
  background: var(--bg-panel);
  &:focus-within { border-color: var(--border-strong); }
`;

const BarBtn = styled.button`
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-soft, var(--text-secondary));
  cursor: pointer;
  &[aria-expanded='true'] { color: var(--color-accent-soft, var(--color-accent)); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Send: the one filled thing in the chat */
const SendBtn = styled.button`
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-left: 4px;
  padding: 0 2px 0 0;
  border: none;
  border-radius: 50%;
  background: var(--color-accent);
  color: var(--on-accent, #15181d);
  html[data-theme='dark'] & { color: #10161a; }
  cursor: pointer;
  &:disabled { opacity: 0.45; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Grows with what you type (see the auto-size effect) up to ~9 lines, then scrolls */
const Input = styled.textarea`
  flex: 1;
  min-width: 0;
  min-height: 40px;
  max-height: 200px;
  overflow-y: auto;
  resize: none;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.4;
  color: var(--text-primary);
  background: transparent;
  border: none;
  padding: 10px 6px;
  &:focus { outline: none; }
  &::placeholder { color: var(--text-muted); }
`;

/* What + offers, over the message bar: the chat's own commands, by name */
const AddMenu = styled.div`
  position: absolute;
  left: 14px;
  bottom: calc(100% - 4px);
  z-index: 4;
  min-width: 240px;
  padding: 6px;
  background: var(--bg-menu, var(--bg-panel));
  border: 1px solid var(--border-pop, var(--border-default));
  border-radius: 14px;
  box-shadow: var(--shadow-lg, 0 8px 28px rgba(0, 0, 0, 0.3));
  button {
    display: block;
    width: 100%;
    padding: 10px 12px;
    border: none;
    border-radius: 9px;
    background: none;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    &:disabled { color: var(--text-disabled); cursor: default; }
    &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  }
  @media (hover: hover) { button:hover:not(:disabled) { background: var(--bg-hover); } }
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
  padding: 8px 18px 0;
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

const PickerHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0 6px;
  h3 { margin: 0; font-size: 16px; font-weight: 600; color: var(--text-primary); }
  button {
    padding: 6px 2px;
    border: none;
    background: none;
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    color: var(--color-accent-soft, var(--color-accent));
    cursor: pointer;
  }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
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

/** When the chat began, beside the disclosure: "Today 9:25 AM" (just the time on phones), an earlier day by its date */
function sessionTime(at: number, short: boolean): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() !== new Date().toDateString()) return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
  return short ? time : `Today ${time}`;
}

/* ── The chat ── */

/** How close to the bottom (px) counts as "at the bottom": the thread follows a reply down only from there */
const FOLLOW_SLACK_PX = 48;

/**
 * The assistant's chat. Replies come from Sam (`sam.turn`, through the browser host): text as it
 * streams, tool use, and the developer panel's steps.
 *  - Standard (the default): the open chat's turns go with each message; nothing is stored, and
 *    it's gone with the page or the session. Clear empties it.
 *  - Extended: Sam keeps the conversation (it picks the last one if it's recent, or a new one);
 *    Chats opens an earlier one to carry on, New chat ends this one. Turning Extended off (or deleting
 *    the AI data) empties the chat.
 * The turns and their safety — the screening before anything is sent and before a reply shows, the
 * crisis support, the pause, the minor lock, and cancelling a turn on New chat or Chats — are
 * useChatTurn's (./chat/useChatTurn.ts); the thread is ChatMessageList, the reply on its way LiveReply.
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
  // (the app-wide copy shows it at once; the sealed setting keeps it, and if that save fails the switch goes back)
  const voiceCopy = useVoiceSetting();
  const [, changeVoiceSetting] = useVoiceSettingEditor();
  const voiceChosen = voiceCopy?.voiceOn === true;
  const chooseAudioFirst = (on: boolean) => {
    const wasOn = getSpeechSetting()?.voiceOn === true;
    setSpeechSetting({ ...(getSpeechSetting() ?? { voiceOn: false }), voiceOn: on });
    changeVoiceSetting({ voiceOn: on }).catch(() => {
      setSpeechSetting({ ...(getSpeechSetting() ?? { voiceOn: false }), voiceOn: wasOn });
      showFlash('That didn’t save. Try again.');
    });
  };
  const voiceOnRef = useRef(false);
  const speech = useSpeechState();

  const open = useAssistantStore(s => s.chatOpen);
  const setOpen = useAssistantStore(s => s.setChatOpen);
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const setOrbMode = useAssistantStore(s => s.setOrbMode);
  const setOrbFace = useAssistantStore(s => s.setOrbFace);
  const aiDataDeleted = useAssistantStore(s => s.aiDataDeleted);
  const extended = mode === 'extended';
  // Standard stays text only: never read aloud, whatever was chosen in Extended
  const voiceOn = extended && voiceChosen;
  // "Speak typed messages" off: a typed message's reply is shown, not read; one that was spoken still gets a spoken reply
  const speakTyped = voiceCopy?.speakTyped !== false;
  // Words came in by the microphone since the last message was sent
  const heardRef = useRef(false);
  // Whether the last message sent came in that way (its reply, written again or not, follows it)
  const lastSpokenRef = useRef(false);
  voiceOnRef.current = voiceOn && (speakTyped || lastSpokenRef.current);
  const phone = useMediaQuery(PHONE);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  // "Use memory here" (Extended): off, this chat's replies go without the assistant's memory. A new chat starts with it on
  const [memoryHere, setMemoryHere] = useState(true);
  const memoryOffRef = useRef(false);
  memoryOffRef.current = !memoryHere;
  // The earlier conversations, counted when the settings open (and shown by Chat history)
  const [history, setHistory] = useState<ConversationListItem[] | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  // "Edit my message": their last message is back in the box, and sending it replaces that exchange
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState<null | { state: 'loading' } | { state: 'error'; message: string } | { state: 'list'; items: ConversationListItem[] }>(null);
  // When the session began or the AI disclosure was last repeated (memory only)
  const disclosedAtRef = useRef(Date.now());
  // The medical note shows once a session (memory only; Clear starts again)
  const medicalNotedRef = useRef(false);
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
  // The thread follows new text down only while it is at the bottom (scrolled up to read, it stays put)
  const followRef = useRef(true);

  // "Journal" is the app's default home for notes — always offer it, creating
  // the topic on first save (JOURNAL_PLACEHOLDER_ID) if it doesn't exist yet
  const topicRefs: TopicRef[] = useMemo(() => {
    const refs = topics.map(topic => ({ id: topic.id, name: topic.name }));
    if (!refs.some(topic => topic.name.toLowerCase() === 'journal')) refs.unshift({ id: JOURNAL_PLACEHOLDER_ID, name: 'Journal' });
    return refs;
  }, [topics]);
  const topicRefsRef = useRef(topicRefs);
  topicRefsRef.current = topicRefs;

  const push = (...newMessages: NewChatMessage[]) => {
    // Their messages and the replies carry when they were sent, shown beside the bubble
    const withIds = newMessages.map(message => ({
      ...message, id: message.id ?? newMessageId(),
      ...((message.role === 'user' || message.role === 'assistant') && message.at === undefined ? { at: Date.now() } : {}),
    }));
    setMessages(previous => [...previous, ...withIds]);
    return withIds[withIds.length - 1]?.id ?? 0;
  };

  const chatTurn = useChatTurn({ sam, assistantName: name, topicRefsRef, topicCustomFields, voiceOnRef, memoryOffRef, push });
  const { busy, setBusy, paused, pinned, minorLocked, liveStore, conversationIdRef, eatingSafeRef, safeModeRef } = chatTurn;

  // Auto-size the message box to its text (shrinks back after sending)
  useLayoutEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 200)}px`;
  }, [input, open]);

  useEffect(() => { void loadConsent(); }, [loadConsent]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  /** Down to the newest, if the thread was at the bottom */
  const followDown = useCallback(() => {
    if (followRef.current) logRef.current?.scrollTo?.({ top: logRef.current.scrollHeight });
  }, []);
  const noteScroll = () => {
    const log = logRef.current;
    if (log) followRef.current = log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_SLACK_PX;
  };
  // A new loop card is read from its top: the thread goes there, not down to the newest
  const lastLoopIdRef = useRef<number | null>(null);
  useEffect(() => {
    const loopId = messages.filter(message => message.role === 'loop').at(-1)?.id ?? null;
    if (loopId !== null && loopId !== lastLoopIdRef.current) {
      lastLoopIdRef.current = loopId;
      const log = logRef.current;
      const card = [...(log?.querySelectorAll<HTMLElement>('[data-loop-notice]') ?? [])].pop();
      if (log && card) {
        followRef.current = false;
        log.scrollTo?.({ top: card.offsetTop - log.offsetTop - 12 });
        return;
      }
    }
    followDown();
  }, [messages, busy, followDown]);

  // The orb in the header thinks while a reply is on its way
  useEffect(() => { setOrbMode(busy ? 'thinking' : 'idle'); }, [busy, setOrbMode]);
  useEffect(() => () => setOrbMode('idle'), [setOrbMode]);

  useEffect(() => {
    if (!open) return;
    // Escape closes and puts focus back on the assistant in the header, so a keyboard user isn't left nowhere
    const onKey = (event: globalThis.KeyboardEvent) => {
      // A menu (React, More) takes its own Escape first
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (addOpenRef.current) { setAddOpen(false); return; }
      setOpen(false);
      document.querySelector<HTMLElement>('[data-assistant-header]')?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const addOpenRef = useRef(false);
  addOpenRef.current = addOpen;
  // The settings and the + menu close with the chat
  useEffect(() => { if (!open) { setSettingsOpen(false); setAddOpen(false); } }, [open]);
  // The settings opened (Extended): how many earlier conversations there are
  useEffect(() => {
    if (!settingsOpen || !extended) return;
    let live = true;
    sam.conversations().then(items => { if (live) setHistory(items); }).catch(() => { if (live) setHistory(null); });
    return () => { live = false; };
  }, [settingsOpen, extended, sam]);

  // A new reply with a cue in asterisks: the orb makes that face
  const lastReplyId = useRef<number | null>(null);
  useEffect(() => {
    const reply = [...messages].reverse().find(message => message.role === 'assistant' && !message.covered);
    if (!reply || reply.id === lastReplyId.current) return;
    lastReplyId.current = reply.id;
    const kind = expressionFromCue(reply.text);
    if (kind) setOrbFace({ kind, at: performance.now() });
  }, [messages, setOrbFace]);

  // Closing the chat stops a reply being read aloud (a letter being read goes on)
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) stopChatSpeech();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => () => { stopChatSpeech(); }, []);

  /** The chat emptied (its notes, edit, picker and medical note start again) */
  const emptyChat = () => {
    stopChatSpeech();
    setEditing(false);
    setMessages([]);
    setPicker(null);
    setMemoryHere(true);
    disclosedAtRef.current = Date.now();
    medicalNotedRef.current = false;
  };

  // Extended turned off: the stored conversation isn't this chat's any more (the store is off, so it isn't ended
  // here). The AI data deleted (all of it, or this conversation): the same.
  const wasExtended = useRef(extended);
  useEffect(() => {
    if (wasExtended.current && !extended) {
      chatTurn.leaveConversation({ end: false });
      emptyChat();
    }
    wasExtended.current = extended;
  }, [extended]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenDeletion = useRef(aiDataDeleted);
  useEffect(() => {
    if (!aiDataDeleted || aiDataDeleted === seenDeletion.current) return;
    seenDeletion.current = aiDataDeleted;
    if (aiDataDeleted.conversationId !== null && aiDataDeleted.conversationId !== conversationIdRef.current) return;
    chatTurn.leaveConversation({ end: false });
    emptyChat();
  }, [aiDataDeleted]); // eslint-disable-line react-hooks/exhaustive-deps

  const giveConsent = async () => {
    setConsentError('');
    try { await acceptConsent(); disclosedAtRef.current = Date.now(); }
    catch (err) { setConsentError(err instanceof Error ? err.message : 'That didn’t save — try again.'); }
  };

  /** Clear (Standard) empties the open chat; New chat (Extended) ends the conversation, so the next message starts another.
   *  A reply on its way is cancelled; one held back by the urgent pause is withdrawn from the store. */
  const clear = () => {
    chatTurn.leaveConversation({ end: extended });
    emptyChat();
  };

  /** Chat history (the chat's settings): the earlier conversations in place of the thread, until one is picked or Done */
  const openPicker = async () => {
    setSettingsOpen(false);
    if (history) { setPicker({ state: 'list', items: history }); return; }
    setPicker({ state: 'loading' });
    try {
      setPicker({ state: 'list', items: await sam.conversations() });
    } catch (err) {
      setPicker({ state: 'error', message: err instanceof Error ? err.message : 'Your conversations couldn’t be loaded.' });
    }
  };

  /** Carry on an earlier conversation: its turns shown (a stored reply that isn't safe shows as withheld), and the next message goes to it */
  const pickConversation = async (id: string) => {
    // A reply still on its way belongs to the chat being left: cancelled, never shown in this one
    chatTurn.leaveConversation({ end: false });
    setPicker({ state: 'loading' });
    try {
      const detail = await sam.conversation(id);
      if (!detail) { setPicker({ state: 'error', message: 'That conversation isn’t there any more.' }); return; }
      conversationIdRef.current = detail.id;
      setMemoryHere(!detail.memoryOff);
      setEditing(false);
      setMessages(messagesFromStoredTurns(detail.turns));
      setPicker(null);
    } catch (err) {
      setPicker({ state: 'error', message: err instanceof Error ? err.message : 'That conversation couldn’t be opened.' });
    }
  };

  /** Standard's /save commands, as they always worked: help, the whole chat to Saved Chats, or one entry to a topic */
  const handleSave = async (raw: string) => {
    const command = parseSaveCommand(raw, topicRefs);
    push({ role: 'user', text: raw });
    if (command.kind === 'help') {
      push({ role: 'note', text: 'Type /save chat to keep this conversation, or /save, a topic, then the text — for example: /save Journal Felt calm after my walk today.' });
      return;
    }
    if (command.kind === 'chat') {
      // The conversation so far (no notes, errors or /save commands), oldest first
      const turns = conversationMessages(messages, topicRefs).map(message => ({ role: message.role, text: message.text }));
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
        const entryId = result.id as number;
        addDecryptedEntry({
          id: entryId, content, metadata, isEncrypted: true,
          createdAt: new Date(result.createdAt as string),
          updatedAt: new Date((result.updatedAt || result.createdAt) as string),
        });
        push({ role: 'note', text: `Chat saved to ${SAVED_CHATS_TOPIC}.`, savedEntryId: entryId });
      } catch (err) {
        console.error('Chat save failed:', err instanceof Error ? err.message : 'unknown error');
        push({ role: 'note', error: true, text: 'That didn’t save — try again.' });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (command.kind === 'noTopic') {
      const names = topicRefs.map(topic => topic.name).slice(0, 12).join(', ');
      push({ role: 'note', error: true, text: `No topic called “${command.attempted}”.${names ? ` Your topics: ${names}.` : ''}` });
      return;
    }
    if (command.kind === 'noText') {
      push({ role: 'note', error: true, text: `Add the text to save after “${command.topic.name}”.` });
      return;
    }
    if (command.kind !== 'save') return;
    setBusy(true);
    try {
      // Shaped like the topic's own form (useSaveCommand); a meal lands in the
      // Meals log for today with its nutrients estimated by the AI
      const { id: entryId, estimated } = await saveCommand(command.topic, command.text, { estimateNutrition: aiReady && !eatingSafeRef.current });
      push({ role: 'note', text: `Saved to ${command.topic.name}${estimated ? ' with AI nutrient estimates' : ''}.`, savedEntryId: entryId });
    } catch (err) {
      console.error('Chat save failed:', err instanceof Error ? err.message : 'unknown error');
      push({ role: 'note', error: true, text: 'That didn’t save — try again.' });
    } finally {
      setBusy(false);
    }
  };

  /** React to a reply (or take the reaction off): shown at once, told to the assistant with the next message */
  const react = (message: ChatMessage, emoji: string | null) => {
    chatTurn.noteReaction(message, emoji);
    setMessages(previous => previous.map(each => (each.id === message.id ? { ...each, reaction: emoji ?? undefined } : each)));
  };

  /** A reply waiting behind the loop card, shown because they asked */
  const showReply = (message: ChatMessage) => {
    // It opens where the buttons were, read from its start
    followRef.current = false;
    setMessages(previous => previous.map(each => (each.id === message.id ? { ...each, covered: undefined } : each)));
  };

  const hear = (message: ChatMessage) => {
    unlockAudio();
    speak(message.text, { voice: 'assistant', tag: `chat-${message.id}` });
  };

  /** Their messages and replies dropped from the chat (and any reactions on those replies forgotten) */
  const dropFromChat = (ids: Set<number>) => {
    chatTurn.forgetReactions(ids);
    setMessages(previous => previous.filter(message => !ids.has(message.id)));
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
    stopChatSpeech();
    if (voiceOnRef.current) unlockAudio();
    const replies = exchangeIds(messages, exchange);
    replies.delete(exchange.user.id);
    dropFromChat(replies);
    setEditing(false);
    followRef.current = true;
    await chatTurn.regenerateReply(text, history, conversationId);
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

  /** Delete the latest exchange (asked first when stored). Extended: withdrawn from the stored conversation (its memories undone). Standard: dropped from the open chat. */
  const deleteLast = async () => {
    const exchange = latestExchange(messages);
    if (!exchange || busy) return;
    stopChatSpeech();
    const conversationId = extended ? conversationIdRef.current : undefined;
    if (conversationId) {
      try {
        await chatTurn.deleteLastStored(conversationId);
      } catch (err) {
        push({ role: 'note', error: true, text: err instanceof Error ? err.message : 'That couldn’t be deleted. Try again.' });
        return;
      }
    }
    dropFromChat(exchangeIds(messages, exchange));
    setEditing(false);
  };

  /** The system prompt readout ("output the full system prompt"): exactly what is sent; no model call, nothing stored */
  const showPrompt = async (text: string) => {
    push({ role: 'user', text, local: true });
    setBusy(true);
    try {
      const readout = useAssistantStore.getState().settings.mode === 'extended'
        ? await sam.systemPrompt({
          conversationId: conversationIdRef.current,
          touchesRisk: safeModeRef.current, eatingConcern: eatingSafeRef.current, spoken: voiceOnRef.current, withoutMemory: memoryOffRef.current, saveTargets: chatTurn.saveTargets(),
        })
        // Standard sends Chronicles' own prompt, unchanged: that is what is shown
        : chatTurn.standardPrompt(safeModeRef.current);
      push({ role: 'assistant', text: readout, local: true, raw: true });
    } catch (err) {
      push({ role: 'note', error: true, text: err instanceof Error ? err.message : 'The prompt couldn’t be put together.' });
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (busy || paused || minorLocked) return;
    // With the microphone on, Send stops it and takes everything heard so far
    const spoken = heardRef.current || !!chatListening.liveWords || (micOffered && chatListening.on);
    const text = chatListening.takeForSend(input).trim();
    if (!text) return;
    heardRef.current = false;
    setAddOpen(false);
    // Read aloud or not, for this message's reply
    lastSpokenRef.current = spoken;
    voiceOnRef.current = voiceOn && (speakTyped || spoken);
    // Inside Smith, the native app: a light tap as it goes (nothing in a browser)
    playHaptic('light');
    setInput('');
    setPicker(null);
    followRef.current = true;
    // A new message stops whatever is being read aloud
    stopSpeech();
    if (voiceOnRef.current) unlockAudio();

    // Every three hours, remind in the thread that this is an AI
    if (reminderDue(disclosedAtRef.current)) {
      disclosedAtRef.current = Date.now();
      push({ role: 'note', text: aiReminder(name) });
    }

    // A command sent while editing (/save, /log) is that command, as at any other time: the edit is cancelled first
    const isSave = parseSaveCommand(text, topicRefs).kind !== 'none';
    const replacing = editing && !isSave && !isLogRequest(text);
    if (editing && !replacing) setEditing(false);

    // /save, /save chat and /save <topic> <text> work as they always have, in both modes and with the chat
    // off too (they are handled here and never go to the AI)
    if (isSave) { await handleSave(text); return; }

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
    if (isPromptRequest(text, name)) { await showPrompt(text); return; }

    // Sending an edited message: the exchange it replaces leaves the chat (Extended: Sam withdraws it first)
    let before = messages;
    let replacesLast = false;
    if (replacing) {
      setEditing(false);
      const exchange = latestExchange(messages);
      if (exchange?.user) {
        const ids = exchangeIds(messages, exchange);
        before = messages.filter(message => !ids.has(message.id));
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
    await chatTurn.answer(text, history, replacesLast, replacing);
  };

  // The microphone: hands-free with voice replies on inside Smith, plain dictation in a browser that can
  const sendRef = useRef(send);
  sendRef.current = send;
  const micOffered = voiceOn && nativeSpeechAvailable();
  const chatListening = useChatListening({
    offered: micOffered,
    dictate: chatOn && !paused && !minorLocked && !nativeSpeechAvailable(),
    open,
    ready: chatOn && !busy && !paused && !minorLocked && !speech.speaking,
    written: input,
    addHeard: heard => { heardRef.current = true; setInput(current => joinHeard(current, heard)); },
    send: () => void sendRef.current(),
  });
  const liveWords = chatListening.liveWords;
  // The orb is the microphone while the chat is open: each tap on it starts a round, or stops it
  const setMicOffered = useAssistantStore(s => s.setMicOffered);
  useEffect(() => {
    setMicOffered(micOffered && open);
    return () => setMicOffered(false);
  }, [micOffered, open, setMicOffered]);
  const micToggleAsked = useAssistantStore(s => s.micToggleAsked);
  const micToggleSeenRef = useRef(micToggleAsked);
  const toggleMic = chatListening.toggle;
  useEffect(() => {
    if (micToggleAsked === micToggleSeenRef.current) return;
    micToggleSeenRef.current = micToggleAsked;
    // Also while a reply is on its way: listening can always be turned off
    if (micOffered) toggleMic();
  }, [micToggleAsked, micOffered, toggleMic]);
  // The orb's rings show while the microphone listens, and go when it stops
  const setMicListening = useAssistantStore(s => s.setMicListening);
  useEffect(() => {
    setMicListening(chatListening.listening);
    return () => setMicListening(false);
  }, [chatListening.listening, setMicListening]);
  const setMicOn = useAssistantStore(s => s.setMicOn);
  useEffect(() => {
    setMicOn(chatListening.on);
    return () => setMicOn(false);
  }, [chatListening.on, setMicOn]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
  };

  const close = () => setOpen(false);

  /** Voice replies on or off (the header's speaker, and the settings' switch) */
  const setVoiceReplies = (on: boolean) => {
    if (on === voiceOn) return;
    if (on) unlockAudio(); else stopSpeech();
    chooseAudioFirst(on);
  };
  // The session's start, beside the disclosure at the top of the thread
  const startedAt = messages.find(message => message.at !== undefined)?.at ?? disclosedAtRef.current;

  // A `/save …` suggestion in a reply goes into the message box (never sent by itself)
  const putInMessageBox = (command: string) => {
    setInput(command);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  // The + menu's commands go in front of what's already written, taking the place of one put there before
  const startCommand = (command: string) => {
    putInMessageBox(command + input.replace(/^\/(log|save journal)(\s+|$)/i, ''));
  };

  // The thread's actions: one object for the life of the chat, calling the latest of each
  const latestActions = useRef<ChatListActions | null>(null);
  latestActions.current = {
    react, hear, stopSpeaking: stopSpeech,
    regenerate: () => { void regenerate(); },
    editLast: startEdit,
    deleteLast: () => { void deleteLast(); },
    putInMessageBox,
    openEntry: entryId => { openInJournal(entryId); close(); },
    openSettings: () => { navigate('/settings'); close(); },
    showReply,
    takeBreak: close,
  };
  const listActions = useMemo<ChatListActions>(() => ({
    react: (message, emoji) => latestActions.current?.react(message, emoji),
    hear: message => latestActions.current?.hear(message),
    stopSpeaking: () => latestActions.current?.stopSpeaking(),
    regenerate: () => latestActions.current?.regenerate(),
    editLast: () => latestActions.current?.editLast(),
    deleteLast: () => latestActions.current?.deleteLast(),
    putInMessageBox: command => latestActions.current?.putInMessageBox(command),
    openEntry: entryId => latestActions.current?.openEntry(entryId),
    openSettings: () => latestActions.current?.openSettings(),
    showReply: message => latestActions.current?.showReply(message),
    takeBreak: () => latestActions.current?.takeBreak(),
  }), []);

  if (!open) return null;

  // The latest reply's own tools (Regenerate, Edit my message, Delete): not while a reply is on its way, paused or locked
  const latest = chatOn && !busy && !paused && !minorLocked ? latestExchange(messages) : null;
  const holdsStored = extended && !!conversationIdRef.current;

  const emptyText = blocked ? 'In-App AI chat is turned off for this account.'
    : pauseNote ? pauseNote
    : !aiReady ? 'Set up In-App AI in Settings to chat.'
    : extended
      ? `${name} remembers what you talk about and can read your Chronicles, except the topics you mark Don’t share with AI. It isn’t a counselor.`
      : `${name} has no memory and can’t see your journal. This chat isn’t saved: it’s gone when you close the page. It isn’t a counselor.`;

  return (
    <Panel role="dialog" aria-label={`Chat with ${name}`}>
      <Head>
        {phone && (
          <BackBtn type="button" onClick={close} aria-label="Close chat">
            <Icon name="chevron-left" size={24} strokeWidth={2} />
          </BackBtn>
        )}
        <Title>
          <span className="orb" aria-hidden="true"><HeaderOrb size={phone ? 44 : 34} /></span>
          <div className="text">
            <h2>{name}</h2>
            {/* Phones: the lit speaker beside it says the voice is on */}
            <Status>AI companion{voiceOn && !phone ? ' · Voice on' : ''}</Status>
          </div>
        </Title>
        {extended && (
          <HeadBtn type="button" aria-pressed={voiceOn} aria-label="Voice replies"
            title={voiceOn ? 'Voice replies are on: replies are read aloud as they arrive' : 'Voice replies are off (each reply has Hear it)'}
            onClick={() => setVoiceReplies(!voiceOn)}>
            <Icon name="volume-2" size={20} strokeWidth={1.8} />
          </HeadBtn>
        )}
        <HeadBtn type="button" onClick={clear} disabled={!(messages.length > 0 || holdsStored)}
          aria-label={extended ? 'New chat' : 'Clear'} title={extended ? 'New chat' : 'Clear the chat'}>
          <Icon name="pencil" size={19} strokeWidth={1.8} />
        </HeadBtn>
        <HeadBtn type="button" aria-expanded={settingsOpen} aria-haspopup="dialog" aria-label="Chat settings" title="Chat settings"
          onClick={() => { setAddOpen(false); setSettingsOpen(shown => !shown); }}>
          <Icon name="sliders" size={20} strokeWidth={1.8} />
        </HeadBtn>
        {!phone && (<>
          <HeadRule aria-hidden="true" />
          <HeadBtn type="button" onClick={() => { navigate('/assistant'); close(); }} aria-label={`Open ${name}’s page`} title={`${name}’s page`}>
            <Icon name="external-link" size={18} strokeWidth={1.8} />
          </HeadBtn>
          <HeadBtn type="button" onClick={close} aria-label="Close chat">
            <Icon name="x" size={20} strokeWidth={1.8} />
          </HeadBtn>
        </>)}
      </Head>
      <Body>
      {settingsOpen && (
        <ChatSettings
          name={name}
          extended={extended && chatOn}
          onClose={() => setSettingsOpen(false)}
          historyCount={history ? history.length : null}
          onHistory={() => void openPicker()}
          canSave={!busy && conversationMessages(messages, topicRefs).length > 0}
          onSaveToJournal={() => { setSettingsOpen(false); void handleSave('/save chat'); }}
          memoryHere={memoryHere}
          onMemoryHere={setMemoryHere}
          voiceOn={voiceOn}
          onVoice={setVoiceReplies}
          onAllSettings={() => { navigate(ASSISTANT_SETTINGS_PATH); close(); }}
        />
      )}
      {aiReady && !hold && !consented ? (
        <Consent>
          <h3>Before you chat</h3>
          <ul>
            <li>{aiDisclosure(name)}</li>
            <li>The chat is for adults 18 and over.</li>
            <li>Your messages go to the AI provider you chose in Settings, under its terms and data rules. In Standard mode nothing is kept once you close the page; with Extended {name}, the conversation is kept in your Chronicles, encrypted, and you can read, edit or delete it on {name}’s page.</li>
            <li>Every message is screened for signs of suicide, self-harm or eating disorder risk. If one appears, crisis resources appear under the reply, starting with the 988 Suicide &amp; Crisis Lifeline; for the most serious signs, the chat pauses.</li>
            <li>Chronicles records only that crisis resources were shown — the date, the rating and the kind of risk. Never what you wrote, or that it was you.</li>
            <li>Each request carries an anonymous ID for your account, never your name or email. If the AI provider declines a request, Chronicles records that it happened and when, never what you asked. Repeated declined requests pause In-App AI for a day.</li>
            <li>The AI isn’t a therapist, doctor or crisis counselor, and it can’t contact anyone for you. In immediate danger, call 911.</li>
          </ul>
          <Checkbox label="I’m 18 or older" checked={ageOk} onChange={event => setAgeOk(event.target.checked)} />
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
          <PickerHead>
            <h3>Chat history</h3>
            <button type="button" onClick={() => setPicker(null)}>Done</button>
          </PickerHead>
          {picker.state === 'loading' && <PickerNote role="status">Loading…</PickerNote>}
          {picker.state === 'error' && <PickerNote role="alert">{picker.message}</PickerNote>}
          {picker.state === 'list' && (picker.items.length === 0
            ? <PickerNote>No conversations yet.</PickerNote>
            : picker.items.map(conversation => (
              <PickerRow key={conversation.id} type="button" onClick={() => void pickConversation(conversation.id)}>
                <strong>{conversation.title || 'Untitled conversation'}</strong>
                <span>{[conversationDate(conversation), conversation.recap].filter(Boolean).join(' · ')}</span>
              </PickerRow>
            )))}
        </Picker>
      ) : !paused && (
        /* While paused, the urgent card takes the thread's place (it comes back after Keep talking) */
        <Log ref={logRef} aria-live="polite" onScroll={noteScroll}>
          {messages.length === 0 && (
            <Empty>
              <p>{aiDisclosure(name)} {emptyText}</p>
              <p>To keep something, type <code>/save topic text</code> — it becomes a journal entry — or <code>/save chat</code> to keep the whole conversation.</p>
              {chatOn && <p>To log several things at once, type <code>/log</code> and describe them, for example <code>/log bad migraine since 2, took ibuprofen, slept 5 hours</code>. You check each entry before it’s saved.</p>}
            </Empty>
          )}
          {messages.length > 0 && (
            <SessionNote>
              <span>{aiDisclosure(name).replace(/\.$/, '')}</span>
              {' · '}
              <time dateTime={new Date(startedAt).toISOString()}>{sessionTime(startedAt, phone)}</time>
            </SessionNote>
          )}
          <ChatMessageList
            messages={messages}
            canHear={extended}
            latestReplyId={latest?.reply.id ?? null}
            canRegenerate={!!latest?.user && (!extended || !!conversationIdRef.current)}
            canEdit={!!latest?.user}
            confirmDelete={holdsStored}
            speakingTag={speech.speaking ? speech.tag : null}
            estimateNutrition={aiReady && !eatingSafeRef.current}
            actions={listActions}
          />
          {busy && <LiveReply store={liveStore} assistantName={name} onGrow={followDown} />}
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
          <PillButton type="button" onClick={() => void chatTurn.keepTalking()}>Keep talking</PillButton>
        </Composer>
      ) : (<>
        {editing && (
          <EditingLine role="status">
            Editing your last message. Sending it replaces that exchange.
            <LinkBtn type="button" onClick={cancelEdit}>Cancel</LinkBtn>
          </EditingLine>
        )}
        {/* Listening is never on without saying so, and how to turn it off */}
        {micOffered && chatListening.on && (
          <EditingLine role="status">
            {chatListening.listening ? `${name} is listening.` : `${name} will listen again after the reply.`}
            <LinkBtn type="button" onClick={chatListening.toggle}>Turn off</LinkBtn>
          </EditingLine>
        )}
        {micOffered && !chatListening.on && chatListening.error && (
          <EditingLine role="status">{chatListening.error}</EditingLine>
        )}
        <Composer>
          {addOpen && (
            <AddMenu role="menu" aria-label="Add">
              <button type="button" role="menuitem" onClick={() => { setAddOpen(false); startCommand('/save Journal '); }}>Save a note to a topic</button>
              <button type="button" role="menuitem" disabled={busy || conversationMessages(messages, topicRefs).length === 0}
                onClick={() => { setAddOpen(false); void handleSave('/save chat'); }}>Save this chat to the journal</button>
              {chatOn && <button type="button" role="menuitem" onClick={() => { setAddOpen(false); startCommand('/log '); }}>Log several things at once</button>}
            </AddMenu>
          )}
          <Bar>
            <BarBtn type="button" aria-label="Add" aria-haspopup="menu" aria-expanded={addOpen} onClick={() => setAddOpen(shown => !shown)}>
              <Icon name="plus" size={20} strokeWidth={1.8} />
            </BarBtn>
            <Input
              ref={inputRef}
              rows={1}
              // While speaking, the words show as they are heard, after what is already written
              value={liveWords ? joinHeard(input, liveWords) : input}
              readOnly={!!liveWords}
              onChange={event => {
                setInput(event.target.value);
                // Emptied: what was heard is gone, so what's typed next is typed
                if (!event.target.value) heardRef.current = false;
              }}
              onKeyDown={onKeyDown}
              placeholder={chatOn ? `Message ${name}…` : '/save topic text'}
              aria-label="Message"
            />
            {/* Audio first inside Smith, the native app: speak the message, hands-free. In a browser that can: dictate it */}
            {micOffered ? (
              <ChatMic on={chatListening.on} liveWords={liveWords} error={chatListening.error} onToggle={chatListening.toggle} />
            ) : chatOn && !nativeSpeechAvailable() && chatListening.supported && (
              <ChatMic on={chatListening.on} liveWords={liveWords} error={chatListening.error} onToggle={chatListening.toggle}
                idleLabel="Dictate your message" idleTitle="Dictate your message. Your browser’s speech service hears the words." />
            )}
            <SendBtn type="button" aria-label="Send" title="Send" onClick={() => void send()} disabled={busy || !(input.trim() || liveWords.trim())}>
              <Icon name="send" size={18} strokeWidth={1.9} />
            </SendBtn>
          </Bar>
        </Composer>
      </>)}
      </>)}
      </Body>
    </Panel>
  );
}
