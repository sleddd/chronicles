import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';

/*
 * The chat's microphone button in Audio first, inside Smith, the native app. The listening
 * itself is useChatListening (AiChat): this shows whether it is on and starts or stops it.
 * Rendered only inside Smith; a browser never mounts it.
 */

const MicButton = styled.button`
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid var(--border-card);
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  /* On: filled in the accent, so it can't be missed */
  &[aria-pressed='true'] { border-color: var(--color-accent); background: var(--color-accent); color: var(--bg-app); }
  &:disabled { opacity: 0.5; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Heard = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
`;

export function ChatMic({ on, listening, liveWords, error, onToggle, disabled }: {
  /** Listening is switched on (open now, or again after the reply) */
  on: boolean;
  /** The microphone is open right now */
  listening: boolean;
  liveWords: string;
  error: string | null;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <>
      <MicButton
        type="button"
        aria-pressed={on}
        aria-label={on ? 'Turn listening off' : 'Speak your message'}
        title={error ?? (on ? 'Turn listening off' : 'Speak your message')}
        disabled={disabled}
        onClick={onToggle}
      >
        <MaterialIcon $size={20} aria-hidden="true">{on ? 'stop' : 'mic'}</MaterialIcon>
      </MicButton>
      <Heard role="status">{error ?? liveWords}</Heard>
    </>
  );
}
