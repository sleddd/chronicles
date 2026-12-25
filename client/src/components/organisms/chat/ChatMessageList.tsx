import { memo } from 'react';
import { ChatMarkdown } from '../../molecules/ChatMarkdown.js';
import { SupportNotice } from '../../molecules/CrisisCard.js';
import { CoveredReply, LoopNotice } from '../../molecules/LoopNotice.js';
import { ChatReplyTools } from '../../molecules/ChatReplyTools.js';
import { ChatLogReview } from '../ChatLogReview.js';
import { TurnDevPanel, DEV_PANEL } from '../TurnDevPanel.js';
import { logReplyNote } from '../../../utils/chatLog.js';
import { messageTime, type ChatMessage } from './chatMessages.js';
import { ErrorText, LinkBtn, Msg, MsgTime, RawText, ReactionBadge, ReplyWrap, TimedRow } from './chatStyles.js';

/*
 * The chat's thread (AiChat): their messages, the replies with their tools, notes and support notices.
 * Drawn again only when the messages, the latest reply's tools or what is being read aloud change —
 * never while a reply streams in (that is LiveReply's), so the replies above aren't parsed again.
 * The actions come in one object that stays the same from draw to draw.
 */

export interface ChatListActions {
  react(message: ChatMessage, emoji: string | null): void;
  hear(message: ChatMessage): void;
  stopSpeaking(): void;
  regenerate(): void;
  editLast(): void;
  deleteLast(): void;
  /** A `/save …` suggestion in a reply goes into the message box (never sent by itself) */
  putInMessageBox(command: string): void;
  openEntry(entryId: number): void;
  openSettings(): void;
  /** Uncover a reply waiting behind the loop card */
  showReply(message: ChatMessage): void;
  /** Close the chat for now (it stays as it is) */
  takeBreak(): void;
}

export interface ChatMessageListProps {
  messages: ChatMessage[];
  /** Hear it on each reply (Extended; Standard stays text only) */
  canHear: boolean;
  /** The reply whose tools include Regenerate, Edit my message and Delete (none while a reply is on its way, paused or locked) */
  latestReplyId: number | null;
  canRegenerate: boolean;
  canEdit: boolean;
  /** Delete withdraws a stored exchange for good: asked first */
  confirmDelete: boolean;
  /** The reply being read aloud (`chat-<id>`), or null */
  speakingTag: string | null;
  /** A /log reply's review estimates nutrients (not after an eating concern) */
  estimateNutrition: boolean;
  actions: ChatListActions;
}

/** The time beside a bubble, when the message has one */
function Time({ at }: { at?: number }) {
  if (at === undefined) return null;
  return <MsgTime dateTime={new Date(at).toISOString()}>{messageTime(at)}</MsgTime>;
}

/** One message in the thread, as it shows */
function MessageBody({ message, estimateNutrition, actions }: { message: ChatMessage; estimateNutrition: boolean; actions: ChatListActions }) {
  const savedEntryId = message.savedEntryId;
  return (<>
    {message.error ? <ErrorText>{message.text}</ErrorText>
      : message.raw ? <RawText>{message.text}</RawText>
      : message.role === 'assistant' && message.logItems ? (<>
        {logReplyNote(message.text) ? <ChatMarkdown text={logReplyNote(message.text)} onSave={actions.putInMessageBox} />
          : <p style={{ margin: 0 }}>Here’s what I’d save. Untick anything that’s wrong.</p>}
        <ChatLogReview items={message.logItems} estimateNutrition={estimateNutrition} />
      </>)
      : message.role === 'assistant' ? <ChatMarkdown text={message.text} onSave={actions.putInMessageBox} />
      : message.text}
    {savedEntryId !== undefined && (
      <LinkBtn type="button" onClick={() => actions.openEntry(savedEntryId)}>Open</LinkBtn>
    )}
    {message.settingsLink && (
      <LinkBtn type="button" onClick={actions.openSettings}>Open Settings</LinkBtn>
    )}
    {DEV_PANEL && message.dev && <TurnDevPanel dev={message.dev} />}
  </>);
}

export const ChatMessageList = memo(function ChatMessageList({
  messages, canHear, latestReplyId, canRegenerate, canEdit, confirmDelete, speakingTag, estimateNutrition, actions,
}: ChatMessageListProps) {
  return (<>
    {messages.map(message => message.role === 'crisis' ? (
      <SupportNotice key={message.id} kind={message.kind ?? null} withheld={message.withheld} />
    ) : message.role === 'loop' ? (
      <LoopNotice key={message.id} />
    ) : message.covered ? (
      <CoveredReply key={message.id} onShow={() => actions.showReply(message)} onBreak={actions.takeBreak} />
    ) : message.role === 'assistant' && !message.local && !message.error ? (
      <ReplyWrap key={message.id}>
        <TimedRow $mine={false}>
          <Msg $role="assistant" $wrapped>
            <MessageBody message={message} estimateNutrition={estimateNutrition} actions={actions} />
            {message.reaction && <ReactionBadge role="img" aria-label={`You reacted ${message.reaction}`}>{message.reaction}</ReactionBadge>}
          </Msg>
          <Time at={message.at} />
        </TimedRow>
        <ChatReplyTools
          text={message.text}
          reaction={message.reaction ?? null}
          onReact={emoji => actions.react(message, emoji)}
          speaking={speakingTag === `chat-${message.id}`}
          onHear={canHear ? () => actions.hear(message) : undefined}
          onStop={actions.stopSpeaking}
          latest={latestReplyId === message.id ? {
            onRegenerate: canRegenerate ? actions.regenerate : undefined,
            onEdit: canEdit ? actions.editLast : undefined,
            onDelete: actions.deleteLast,
            confirmDelete,
          } : undefined}
          sent={message.sent}
          sentNotKept={message.stored}
        />
      </ReplyWrap>
    ) : message.role === 'user' && !message.local && message.at !== undefined ? (
      // Their message, its time on the left
      <TimedRow key={message.id} $mine>
        <Time at={message.at} />
        <Msg $role="user">
          <MessageBody message={message} estimateNutrition={estimateNutrition} actions={actions} />
        </Msg>
      </TimedRow>
    ) : (
      <Msg key={message.id} $role={message.role}>
        <MessageBody message={message} estimateNutrition={estimateNutrition} actions={actions} />
      </Msg>
    ))}
  </>);
});
