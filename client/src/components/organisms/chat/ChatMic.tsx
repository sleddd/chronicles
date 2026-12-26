import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { Icon } from '../../atoms/core/Icon.jsx';

/*
 * The chat's microphone button. The listening itself is useChatListening (AiChat): this shows
 * whether it is on, and starts or stops it.
 */

const MicButton = styled.button`
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  /* At rest: just the microphone, in the accent, inside the message bar */
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  /* On: filled in the accent, so it can't be missed */
  &[aria-pressed='true'] { background: var(--color-accent); color: var(--on-accent, var(--bg-app)); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Heard = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
`;

export function ChatMic({ on, liveWords, error, onToggle, idleLabel = 'Speak your message', idleTitle }: {
  /** Listening is switched on (open now, or again after the reply) */
  on: boolean;
  liveWords: string;
  error: string | null;
  onToggle: () => void;
  /** The button's name while it is off, and its tooltip then (the name unless given) */
  idleLabel?: string;
  idleTitle?: string;
}) {
  return (
    <>
      <MicButton
        type="button"
        aria-pressed={on}
        aria-label={on ? 'Turn listening off' : idleLabel}
        title={error ?? (on ? 'Turn listening off' : idleTitle ?? idleLabel)}
        onClick={onToggle}
      >
        {on ? <MaterialIcon $size={20} aria-hidden="true">stop</MaterialIcon> : <Icon name="mic" size={20} strokeWidth={1.8} />}
      </MicButton>
      <Heard role="status">{error ?? liveWords}</Heard>
    </>
  );
}
