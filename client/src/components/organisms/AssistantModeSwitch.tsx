import { useState } from 'react';
import styled from 'styled-components';
import { Toggle } from '../atoms/Toggle.js';
import { Modal } from '../atoms/Modal.js';
import { PillButton } from '../atoms/PillButton.js';
import { SettingsActionRow } from '../molecules/SettingsGroup.js';
import { useAssistantSettings } from '../../hooks/useAssistantSettings.js';
import { useSam } from '../../hooks/useSam.js';
import { useOptionalEncryption } from '../../contexts/EncryptionContext.js';
import { sessionAiStoreKey } from '../../services/aiStoreKey.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { useOptionalAuth } from '../../contexts/AuthContext.js';
import { useAiPrivacy } from '../../hooks/useAiPrivacy.js';
import { aiPrivacyLoaded, getAiPrivacy, updateAiPrivacy } from '../../services/aiPrivacy.js';

/*
 * Standard or Extended — one value in the assistant's settings, the switch on the assistant's page.
 * Off (Standard) unless the person turns it on. The Chronicles AI app (Mac and iPad) comes with it:
 * there is no switch of its own, but the server still enforces the readable `aiPrivacy.appEnabled`
 * for the app's sign-in, so the switch sets that too.
 *  - On: a consent dialog first (Extended is experimental; privacy can't be guaranteed; where
 *    Hide from AI is), and nothing happens until they agree. Then the account's AI tables are made first (sam.store.enable), then
 *    the AI data key that seals them (services/aiStoreKey.ts: made once for the account; if making it fails here, the first
 *    record saved makes it), then the mode is saved, and
 *    last — for an account the app is offered to (`assistantAvailable`) — the app may sign in
 *    (appEnabled on). Letting it in comes last, so a failure before never leaves it in.
 *  - Off: a dialog asks whether to keep the AI data for later (the default — turning Extended on
 *    again brings the memory back) or delete it now. A reply the chat's urgent pause holds back
 *    (stored, Extended) is withdrawn before anything else, while Sam still can: in Standard it
 *    can't reach the store. If that fails, Extended stays on and they are asked to try again.
 *    Then the app is signed out (appEnabled off,
 *    which ends its sessions), then the mode goes back to Standard, so the tables stop being used
 *    at once, then sam.store.disable. Each step is tried whatever happened to the one before.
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
  const encryption = useOptionalEncryption();
  const [settings, save, loaded] = useAssistantSettings();
  const appOffered = useOptionalAuth()?.user?.assistantAvailable === true;
  const privacy = useAiPrivacy();
  const name = settings.name;
  const on = settings.mode === 'extended';
  const [busy, setBusy] = useState<false | 'on' | 'off'>(false);
  const [problem, setProblem] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [consenting, setConsenting] = useState(false);
  const [keep, setKeep] = useState(true);

  const turnOn = async () => {
    setConsenting(false);
    setBusy('on');
    setProblem('');
    try {
      await sam.store.enable();
      // The AI data key, made now if the account has none (another device's if it made one first). Not a reason to
      // stop: the first record saved makes it if this didn't
      if (encryption) {
        await sessionAiStoreKey({ encryptBytes: encryption.encryptBytes, decryptBytes: encryption.decryptBytes }, { create: true })
          .catch(err => console.warn('The assistant’s data key wasn’t made yet:', err instanceof Error ? err.message : 'unknown error'));
      }
      await save({ mode: 'extended', extendedSince: new Date().toISOString() });
    } catch (err) {
      setProblem(err instanceof Error ? `Extended couldn’t be turned on: ${err.message}` : 'Extended couldn’t be turned on. Try again.');
      setBusy(false);
      return;
    }
    // The Chronicles AI app comes with Extended (only where it's offered, and only once the
    // choices have been read: an unreadable copy is put right under Hide from AI first)
    const now = getAiPrivacy();
    if (appOffered && aiPrivacyLoaded(now) && !now.appEnabled) {
      try {
        await updateAiPrivacy(p => ({ ...p, appEnabled: true }));
      } catch (err) {
        setProblem(`Extended is on, but the Chronicles AI app can’t sign in yet (${err instanceof Error ? err.message : 'no reply'}). Let it sign in from its row below.`);
      }
    }
    setBusy(false);
  };

  /** The app signed out (its sessions end). Tried when it may be signed in, or when that isn't known yet. */
  const signAppOut = async (): Promise<string> => {
    const now = getAiPrivacy();
    if (aiPrivacyLoaded(now) && !now.appEnabled) return '';
    try {
      await updateAiPrivacy(p => ({ ...p, appEnabled: false }));
      return '';
    } catch (err) {
      return ` The Chronicles AI app couldn’t be signed out (${err instanceof Error ? err.message : 'no reply'}): sign it out from its row below, or under Security → Sessions.`;
    }
  };

  const turnOff = async () => {
    setConfirming(false);
    setBusy('off');
    setProblem('');
    // A reply the chat's urgent pause holds back is stored: withdrawn now, while Sam still can (in Standard it can't)
    const held = useAssistantStore.getState().takeHeldReply();
    if (held) {
      try {
        await sam.deleteLastExchange(held);
      } catch (err) {
        useAssistantStore.getState().setHeldReplyIn(held);
        setProblem(`Extended is still on. The reply held back in the chat couldn’t be removed from the saved conversation (${err instanceof Error ? err.message : 'no reply'}). Try again.`);
        setBusy(false);
        return;
      }
    }
    // The app first: switching Extended off signs it out, whatever happens after
    const appProblem = await signAppOut();
    try {
      await save({ mode: 'standard' });
    } catch (err) {
      setProblem((err instanceof Error ? `Extended couldn’t be turned off: ${err.message}` : 'Extended couldn’t be turned off. Try again.') + appProblem);
      setBusy(false);
      return;
    }
    try {
      await sam.store.disable({ keep });
      // Deleted: the open chat lets go of its conversation
      if (!keep) useAssistantStore.getState().noteAiDataDeleted();
      if (appProblem) setProblem(`${name} is back to Standard.${appProblem}`);
    } catch (err) {
      setProblem((keep
        ? `${name} is back to Standard. The server didn’t answer (${err instanceof Error ? err.message : 'no reply'}); the AI data is kept.`
        : `${name} is back to Standard, but the AI data couldn’t be deleted (${err instanceof Error ? err.message : 'no reply'}). Turn Extended on and off again to delete it.`) + appProblem);
    } finally {
      setBusy(false);
    }
  };

  const onChange = (next: boolean) => {
    if (!loaded || busy) return;
    if (next) setConsenting(true);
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
      <Modal open={consenting} onClose={() => setConsenting(false)} title={`Turn on Extended ${name}?`} size="sm"
        footer={<>
          <PillButton type="button" $variant="neutral" onClick={() => setConsenting(false)}>Cancel</PillButton>
          <PillButton type="button" onClick={() => void turnOn()}>I understand, turn it on</PillButton>
        </>}>
        <p style={{ margin: '0 0 8px' }}>Extended {name} is experimental, and your privacy cannot be guaranteed.</p>
        <p style={{ margin: '0 0 8px' }}>To keep topics confidential, check the Hide from AI settings and turn on any topics you want hidden from AI.</p>
        <p style={{ margin: 0 }}>Individual entries also show an AI icon in their bottom toolbar that you can click to hide just that entry.</p>
      </Modal>
      <Modal open={confirming} onClose={() => setConfirming(false)} title={`Turn off Extended ${name}?`} size="sm"
        footer={<>
          <PillButton type="button" $variant="neutral" onClick={() => setConfirming(false)}>Cancel</PillButton>
          <PillButton type="button" onClick={() => void turnOff()}>Turn off</PillButton>
        </>}>
        <p style={{ margin: '0 0 8px' }}>{name} stops using its memory and your Chronicles from the next message.</p>
        {appOffered && privacy.appEnabled && (
          <p style={{ margin: '0 0 8px' }}>The Chronicles AI app (Mac and iPad) is signed out everywhere and can’t sign in again until Extended is back on.</p>
        )}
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
