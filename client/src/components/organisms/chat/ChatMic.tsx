import { useEffect } from 'react';
import styled from 'styled-components';
import { useDictation } from '../../../hooks/useDictation.js';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';

/*
 * The chat's microphone in Audio first, inside Smith, the native app: Smith's
 * on-device speech recognition (useDictation, `speech.*` on the bridge) puts what
 * was said into the message box as it is heard (`onLiveWords`, the words still being worked
 * out; `onText`, each stretch once it is settled), where it can be read over before Send. Rendered
 * only inside Smith (AiChat); a browser never mounts it.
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
  &[aria-pressed='true'] { border-color: var(--color-accent); color: var(--color-accent); }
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

export function ChatMic({ onText, onLiveWords, disabled }: {
  onText: (text: string) => void;
  /** The words being heard right now, not settled yet ('' when there are none) */
  onLiveWords?: (text: string) => void;
  disabled?: boolean;
}) {
  const dictation = useDictation({ onFinalResult: onText });
  const listening = dictation.isListening;
  const liveWords = listening ? dictation.interimText : '';
  useEffect(() => { onLiveWords?.(liveWords); }, [liveWords, onLiveWords]);
  return (
    <>
      <MicButton
        type="button"
        aria-pressed={listening}
        aria-label={listening ? 'Stop listening' : 'Speak your message'}
        title={dictation.error ?? (listening ? 'Stop listening' : 'Speak your message')}
        disabled={disabled}
        onClick={() => (listening ? dictation.stopListening() : dictation.startListening())}
      >
        <MaterialIcon $size={20} aria-hidden="true">{listening ? 'stop' : 'mic'}</MaterialIcon>
      </MicButton>
      <Heard role="status">{dictation.error ?? (listening ? dictation.interimText : '')}</Heard>
    </>
  );
}
