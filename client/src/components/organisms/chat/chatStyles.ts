/* The chat's thread: its bubbles and what sits in them (AiChat, ChatMessageList, LiveReply) */
import styled, { keyframes } from 'styled-components';

export const Log = styled.div`
  flex: 1;
  overflow-y: auto;
  padding: 16px 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
`;

/* Alternating bubbles: the assistant on the left on a lifted panel, the user on the right on a deep
   tint of the accent worked out over the panel colour (never the accent itself, so the standard
   text colour stays readable on it in both themes); notes sit centred and quiet. */
export const Msg = styled.div<{ $role: 'user' | 'assistant' | 'note'; $wrapped?: boolean }>`
  position: relative;
  max-width: ${({ $role, $wrapped }) => ($role === 'note' || $wrapped ? '100%' : '84%')};
  align-self: ${({ $role }) => ($role === 'user' ? 'flex-end' : $role === 'assistant' ? 'flex-start' : 'center')};
  padding: ${({ $role }) => ($role === 'note' ? '0 4px' : '11px 15px')};
  background: ${({ $role }) => ($role === 'user' ? 'color-mix(in srgb, var(--color-accent) 30%, var(--bg-panel))' : $role === 'assistant' ? 'var(--bg-tile)' : 'transparent')};
  ${({ $role }) => ($role === 'user' ? "html[data-theme='light'] & { background: color-mix(in srgb, var(--color-accent) 16%, var(--bg-panel)); }" : '')}
  border-radius: ${({ $role }) => ($role === 'user' ? '18px 18px 6px 18px' : $role === 'assistant' ? '18px 18px 18px 6px' : '0')};
  font-family: var(--font-sans);
  font-size: ${({ $role }) => ($role === 'note' ? '12px' : '15px')};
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

/* A bubble with its time beside it: on the left of their message, on the right of a reply */
export const TimedRow = styled.div<{ $mine: boolean }>`
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  /* Their message: the bubble's 85% plus room for the time; a reply's row fills its column */
  max-width: ${({ $mine }) => ($mine ? '92%' : '100%')};
  align-self: ${({ $mine }) => ($mine ? 'flex-end' : 'flex-start')};
  justify-content: ${({ $mine }) => ($mine ? 'flex-end' : 'flex-start')};
  & > ${Msg} { max-width: 100%; min-width: 0; }
`;

/* The time beside a bubble: small and quiet */
export const MsgTime = styled.time`
  flex: none;
  font-family: var(--font-sans);
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
`;

/* A reply with its tools under it (Copy, React, Hear it, …): the bubble's column */
export const ReplyWrap = styled.div`
  align-self: flex-start;
  max-width: 84%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
`;

/* Their reaction, on the bubble's top corner like one on a text message */
export const ReactionBadge = styled.span`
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

/** The system prompt readout: as sent, line breaks kept, scrollable */
export const RawText = styled.pre`
  margin: 0;
  max-height: 60vh;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
`;

export const ErrorText = styled.span`
  color: var(--color-danger, #c0392b);
`;

export const LinkBtn = styled.button`
  font: inherit;
  color: var(--color-accent);
  background: none;
  border: none;
  padding: 0;
  margin-left: 6px;
  cursor: pointer;
  text-decoration: underline;
`;

/* "Thinking" dots: three dots rising and brightening in turn */
const dotPulse = keyframes`
  0%, 60%, 100% { opacity: 0.3; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-3px); }
`;

export const Typing = styled.span`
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

export const ToolNote = styled.span`
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
`;
