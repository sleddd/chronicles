/**
 * The chat's messages (AiChat): what one is, and the readings the chat makes of the list — the
 * conversation as the model and a saved chat see it, the latest exchange and its ids.
 */
import type { ConversationDetail, ConversationListItem } from '@chronicles/sam';
import type { ChatTurn } from '../../../services/aiAssistant.js';
import { storedReplyWithheld, WITHHELD_REPLY } from '../../../services/replyScreen.js';
import { speechState, stop as stopSpeech } from '../../../services/speech.js';
import { parseSaveCommand, type TopicRef } from '../../../utils/chatSave.js';
import type { LogItem } from '../../../utils/chatLog.js';
import type { RiskKind } from '../../../utils/chatSafety.js';
import type { TurnDev } from '../TurnDevPanel.js';

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant' | 'note' | 'crisis' | 'loop';
  text: string;
  /** A reply waiting behind the loop card: it shows once they ask for it */
  covered?: boolean;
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
  /** A reply opened from the store (Chats): what was sent for it isn't kept */
  stored?: boolean;
  /** Standard: set on the confirmation note after a /save (Open goes to the entry) */
  savedEntryId?: number;
  /** Standard: a /log reply's suggested entries, reviewed and saved under it */
  logItems?: LogItem[];
  /** When it was sent (ms): shown beside the bubble */
  at?: number;
}

/** A bubble's time: "01:47 PM" today, "Dec 20, 01:47 PM" on another day, with the year when it isn't this year's */
export function messageTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const time = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return time;
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
  return `${day}, ${time}`;
}

let nextMessageId = 1;
/** A new id for a message in the chat */
export const newMessageId = (): number => nextMessageId++;

/** What was said, oldest first: their messages and the replies, without notes, errors, cards, the prompt readout or /save commands */
export function conversationMessages(messages: ChatMessage[], topics: TopicRef[] = []): (ChatMessage & { role: 'user' | 'assistant' })[] {
  return messages
    .filter((message): message is ChatMessage & { role: 'user' | 'assistant' } =>
      (message.role === 'user' || message.role === 'assistant') && !message.error && !message.local)
    .filter(message => parseSaveCommand(message.text, topics).kind === 'none');
}

/** The conversation so far as the classifier and Standard's open chat see it */
export function spokenTurns(messages: ChatMessage[], topics: TopicRef[] = []): ChatTurn[] {
  return conversationMessages(messages, topics).map(message => ({ role: message.role, content: message.text }));
}

export const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', bedrock: 'Amazon Bedrock' };
export const providerName = (provider: string | undefined): string => (provider && PROVIDER_NAMES[provider]) || 'the AI provider';

/** A reply as a reaction quotes it: one line, shortened */
export const quoteReply = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
};

export interface Exchange { reply: ChatMessage; user: ChatMessage | null; userIndex: number }

/**
 * The latest exchange: the assistant's last reply with nothing of theirs after it, and the message
 * of theirs it answers (null when it answers none). Null while their last message has no reply.
 */
export function latestExchange(messages: ChatMessage[]): Exchange | null {
  for (let replyIndex = messages.length - 1; replyIndex >= 0; replyIndex--) {
    const message = messages[replyIndex];
    if (message.local) continue;
    if (message.role === 'user') return null;
    if (message.role !== 'assistant') continue;
    for (let earlierIndex = replyIndex - 1; earlierIndex >= 0; earlierIndex--) {
      const before = messages[earlierIndex];
      if (before.local) continue;
      if (before.role === 'user') return { reply: message, user: before, userIndex: earlierIndex };
      if (before.role === 'assistant') break;
    }
    return { reply: message, user: null, userIndex: -1 };
  }
  return null;
}

/** The ids of an exchange: their message and the replies after it (notes and crisis notices stay) */
export function exchangeIds(messages: ChatMessage[], exchange: Exchange): Set<number> {
  if (!exchange.user) return new Set([exchange.reply.id]);
  return new Set([exchange.user.id, ...messages.slice(exchange.userIndex + 1).filter(message => message.role === 'assistant' && !message.local).map(message => message.id)]);
}

/** When a conversation was last had, for the Chats list */
export const conversationDate = (conversation: ConversationListItem): string => {
  const date = new Date(conversation.lastTurnAt ?? conversation.startedAt);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/**
 * A stored conversation's turns as the chat shows them (Chats): oldest first. A stored reply the patterns
 * find harm in is shown as withheld, never its text.
 */
export function messagesFromStoredTurns(turns: ConversationDetail['turns']): ChatMessage[] {
  return [...turns].sort((first, second) => first.seq - second.seq).map(turn => {
    if (turn.role === 'assistant' && storedReplyWithheld(turn.content)) {
      return { id: newMessageId(), role: 'note' as const, text: WITHHELD_REPLY };
    }
    const at = Date.parse(turn.createdAt);
    return {
      id: newMessageId(),
      role: turn.role === 'person' ? 'user' as const : 'assistant' as const,
      text: turn.content,
      ...(Number.isFinite(at) ? { at } : {}),
      ...(turn.role === 'assistant' ? { stored: true } : {}),
    };
  });
}

/** Stops a chat reply being read aloud (a letter being read goes on) */
export function stopChatSpeech(): void {
  if (speechState().tag?.startsWith('chat-')) stopSpeech();
}
