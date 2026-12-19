import { useState } from 'react';
import styled from 'styled-components';
import { Toggle } from '../atoms/Toggle.js';
import { Modal } from '../atoms/Modal.js';
import { PillButton } from '../atoms/PillButton.js';
import { SettingsActionRow } from '../molecules/SettingsGroup.js';
import { useAssistantSettings } from '../../hooks/useAssistantSettings.js';
import { useSam } from '../../hooks/useSam.js';

/*
 * Standard or Extended — one value in the assistant's settings, the same switch in Settings →
 * In-App AI and on the assistant's page. Off (Standard) unless the person turns it on.
 *  - On: the account's AI tables are made first (sam.store.enable), then the mode is saved.
 *  - Off: a dialog asks whether to keep the AI data for later (the default — turning Extended on
 *    again brings the memory back) or delete it now. The mode goes back to Standard first, so the
 *    tables stop being used at once even if the server's part fails; then sam.store.disable.
 */

/** The switch's words, under its title "Extended {name}" */
export const extendedDescription = (name: string) =>
  `Gives ${name} a memory and lets it read your Chronicles (entries, your day, goals and health) for more capable chats. Topics you mark Don’t share with AI stay hidden.`;

const Choice = styled.label`
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-secondary);
  cursor: pointer;
  & + & { border-top: 1px solid var(--border-subtle); }
  input { margin-top: 4px; accent-color: var(--color-accent); }
  strong { display: block; font-weight: 500; color: var(--text-primary); }
`;

const Problem = styled.p`
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--color-danger);
`;

export function AssistantModeSwitch() {
  const sam = useSam();
  const [settings, save, loaded] = useAssistantSettings();
  const name = settings.name;
  const on = settings.mode === 'extended';
  const [busy, setBusy] = useState<false | 'on' | 'off'>(false);
  const [problem, setProblem] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [keep, setKeep] = useState(true);

  const turnOn = async () => {
    setBusy('on');
    setProblem('');
    try {
      await sam.store.enable();
      await save({ mode: 'extended', extendedSince: new Date().toISOString() });
    } catch (err) {
      setProblem(err instanceof Error ? `Extended couldn’t be turned on: ${err.message}` : 'Extended couldn’t be turned on. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setConfirming(false);
    setBusy('off');
    setProblem('');
    try {
      await save({ mode: 'standard' });
    } catch (err) {
      setProblem(err instanceof Error ? `Extended couldn’t be turned off: ${err.message}` : 'Extended couldn’t be turned off. Try again.');
      setBusy(false);
      return;
    }
    try {
      await sam.store.disable({ keep });
    } catch (err) {
      setProblem(keep
        ? `${name} is back to Standard. The server didn’t answer (${err instanceof Error ? err.message : 'no reply'}); the AI data is kept.`
        : `${name} is back to Standard, but the AI data couldn’t be deleted (${err instanceof Error ? err.message : 'no reply'}). Turn Extended on and off again to delete it.`);
    } finally {
      setBusy(false);
    }
  };

  const onChange = (next: boolean) => {
    if (!loaded || busy) return;
    if (next) void turnOn();
    else { setKeep(true); setConfirming(true); }
  };

  return (
    <>
      <SettingsActionRow
        title={`Extended ${name}`}
        description={busy === 'on' ? 'Turning on…' : busy === 'off' ? 'Turning off…' : extendedDescription(name)}
        action={<Toggle checked={on} onChange={onChange} aria-label={`Extended ${name}`} />}
      >
        {problem && <Problem role="alert">{problem}</Problem>}
      </SettingsActionRow>
      <Modal open={confirming} onClose={() => setConfirming(false)} title={`Turn off Extended ${name}?`} size="sm"
        footer={<>
          <PillButton type="button" $variant="neutral" onClick={() => setConfirming(false)}>Cancel</PillButton>
          <PillButton type="button" onClick={() => void turnOff()}>Turn off</PillButton>
        </>}>
        <p style={{ margin: '0 0 8px' }}>{name} stops using its memory and your Chronicles from the next message.</p>
        <div role="radiogroup" aria-label="The AI data">
          <Choice>
            <input type="radio" name="assistant-ai-data" checked={keep} onChange={() => setKeep(true)} />
            <span><strong>Keep it for later</strong>Turning Extended on again brings {name}’s memory, conversations and letters back.</span>
          </Choice>
          <Choice>
            <input type="radio" name="assistant-ai-data" checked={!keep} onChange={() => setKeep(false)} />
            <span><strong>Delete it now</strong>Memories, conversations, letters and the summary are deleted for good.</span>
          </Choice>
        </div>
      </Modal>
    </>
  );
}
