import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { SettingsGroup, SettingsGroupRow, SettingsActionRow, RowPill, FieldFoot } from '../../molecules/SettingsGroup.js';
import { Toggle } from '../../atoms/Toggle.js';
import { Textarea } from '../../atoms/Textarea.js';
import { AssistantNameField } from '../AssistantNameField.js';
import { AssistantModeSwitch } from '../AssistantModeSwitch.js';
import { ChatAvatarPicker } from '../ChatAvatarPicker.js';
import { UsageSection } from '../UsageSection.js';
import { AiAppSettings } from '../AiAppSettings.js';
import { HideFromAiSettings } from '../HideFromAiSettings.js';
import { Card, CardLabel, Note } from './parts.js';
import { LegacyMoveCard } from './LegacyMoveCard.js';
import { AboutYouCard } from './AboutYouCard.js';
import { VoiceStyleCard } from './VoiceStyleCard.js';
import { VoiceCard } from './VoiceCard.js';
import { useEncryption } from '../../../contexts/EncryptionContext.js';
import { useOptionalAuth } from '../../../contexts/AuthContext.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { useAiPrivacy } from '../../../hooks/useAiPrivacy.js';
import { chooseAiHere, getAiConfigValue, isAiOnButNotHere, isAiOnHere, subscribeAi } from '../../../services/aiAssistant.js';
import { saveAiConfigChange } from '../../../services/aiConfigSave.js';
import { showFlash } from '../../../services/flashNotice.js';
import { MAX_CHAT_NOTES } from '../../../utils/chatSave.js';

/*
 * The assistant's settings, on its own page (views/AssistantView.tsx) — the Settings tab in
 * Extended, the page itself in Standard:
 *  - Chat: the AI chat switch (`chatEnabled` in the sealed aiConfig), the name, and while the chat
 *    is on, how it looks and "Notes for the AI" (`chatNotes`, sent with every message in Standard
 *    and Extended alike — the host's `chatNotes()`).
 *  - What {name} knows about you: Smith's questions (interests, rather-not subjects, likes, dislikes),
 *    sealed `aiAboutYou` (AboutYouCard).
 *  - How {name} speaks: the voice style (`voiceStyle` in the assistant's settings, VoiceStyleCard).
 *  - Voice: replies read aloud, ElevenLabs with the person's key or the browser's voices (VoiceCard).
 *  - Standard or Extended (in Standard, what Extended adds is said first).
 *  - The Chronicles AI app (Mac and iPad), for accounts it's offered to: it comes with Extended.
 *  - Moving Smith's AI Memory here (LegacyMoveCard): while anything is left to move or remove; moving needs Extended.
 *  - Hide from AI: it governs every AI feature, so it shows while Extended is on and, in Standard,
 *    while any other AI is — In-App AI (its estimates run whenever it's on, and insights, planning
 *    and the kitchen are switches under it) or the Chronicles AI app still signed in from before.
 *  - Usage.
 * The chat's rows need In-App AI on in this browser; until then they say where to turn it on.
 */

const Stack = styled.div`
  & > * + * { margin-top: 36px; }
`;

const Adds = styled.ul`
  margin: 14px 0 0;
  padding-left: 20px;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-secondary);
  li + li { margin-top: 6px; }
`;

/** The sealed aiConfig as it stands in memory, kept current */
function useAiConfig() {
  return useSyncExternalStore(subscribeAi, getAiConfigValue, () => null);
}

export function AssistantSettingsArea({ extended }: { extended: boolean }) {
  const name = useAssistantStore(s => s.settings.name);
  const cfg = useAiConfig();
  const onHere = useSyncExternalStore(subscribeAi, isAiOnHere, () => false);
  const notHere = useSyncExternalStore(subscribeAi, isAiOnButNotHere, () => false);
  const privacy = useAiPrivacy();
  const appOffered = useOptionalAuth()?.user?.assistantAvailable === true;
  // Hide from AI governs every AI feature: in Standard it shows while any other one is on
  const hideShown = extended || cfg?.enabled === true || privacy.appEnabled;

  return (
    <Stack>
      <SettingsGroup label="Chat">
        {/* AI chat, then Extended right under it */}
        <ChatRows name={name} onHere={onHere} notHere={notHere} modeSwitch={<AssistantModeSwitch />} />
      </SettingsGroup>

      {!extended && (
        <Card aria-label={`What Extended ${name} adds`}>
          <CardLabel><span>What Extended {name} adds</span></CardLabel>
          <Note>{name} is in Standard mode: it has no memory, can’t see your Chronicles, and nothing from your chats is kept.</Note>
          <Adds>
            <li>A memory: what you tell {name} — facts, events, what matters to you — noted as you talk, for you to read, edit or delete here.</li>
            <li>Conversations kept, encrypted, to pick up later, each with a recap you can edit.</li>
            <li>A daily summary of where things stand, written from its memories and recent conversations.</li>
            <li>Reading your Chronicles when it helps: entries, your day, goals and health. Topics you mark Don’t share with AI stay hidden.</li>
            <li>Letters from {name}, to read and keep here.</li>
            {appOffered && <li>The Chronicles AI app (Mac and iPad): with Extended on, it can sign in with your password.</li>}
          </Adds>
        </Card>
      )}

      {/* Extended-only settings: shown only while Extended is on (Standard is Chronicles' own assistant:
          no questionnaire, no voice style, text only, no AI store) */}
      {extended && (
        <>
          <AboutYouCard name={name} />
          <VoiceStyleCard name={name} />
          <VoiceCard name={name} />
          {/* Smith's AI Memory, letters and saved chats, moved into the AI store (shown only while there is any) */}
          <LegacyMoveCard extended={extended} />
        </>
      )}
      <AiAppSettings extended={extended} />
      <HideFromAiSettings shown={hideShown} />
      {/* Tokens and estimated cost, month by month (folded to one line until opened) — never shown in the chat */}
      <UsageSection id="assistant-usage" />
    </Stack>
  );
}

/** The Chat group on its own (the hub's AI & Providers page): the same rows as the full settings show */
export function ChatSettingsGroup() {
  const name = useAssistantStore(s => s.settings.name);
  const onHere = useSyncExternalStore(subscribeAi, isAiOnHere, () => false);
  const notHere = useSyncExternalStore(subscribeAi, isAiOnButNotHere, () => false);
  return (
    <SettingsGroup label="Chat">
      <ChatRows name={name} onHere={onHere} notHere={notHere} modeSwitch={<AssistantModeSwitch />} />
    </SettingsGroup>
  );
}

/** The chat's switch, Extended right under it, then its name, look and notes — or, with In-App AI off here,
 *  where to turn it on (Extended still under it) */
function ChatRows({ name, onHere, notHere, modeSwitch }: { name: string; onHere: boolean; notHere: boolean; modeSwitch: ReactNode }) {
  const { encryptBytes } = useEncryption();
  const navigate = useNavigate();
  const cfg = useAiConfig();
  // The switch shows the choice at once; the saved config catches up
  const [chatPending, setChatPending] = useState<boolean | null>(null);
  const chatOn = chatPending ?? cfg?.chatEnabled === true;

  if (!onHere) {
    return (
      <>
        {notHere ? (
          <SettingsActionRow
            title="This browser"
            description={`In-App AI is on, but not used from this browser. Turn it on here to chat with ${name}.`}
            action={<RowPill type="button" $tone="accent" onClick={() => chooseAiHere(true)}>Turn on here</RowPill>}
          />
        ) : (
          <SettingsActionRow
            title="In-App AI is off"
            description={`Turn it on in Settings → In-App AI, with your own AI provider, to chat with ${name}.`}
            action={<RowPill type="button" onClick={() => navigate('/settings')}>Open Settings</RowPill>}
          />
        )}
        {modeSwitch}
      </>
    );
  }

  const setChat = async (on: boolean) => {
    setChatPending(on);
    try {
      await saveAiConfigChange({ chatEnabled: on }, encryptBytes);
    } catch {
      showFlash('That didn’t save. Try again.');
    } finally {
      setChatPending(null);
    }
  };

  return (
    <>
      {/* The chat is separate from the estimates: off, there's no chat bubble */}
      <SettingsActionRow
        title="AI chat"
        description={chatOn
          ? 'The assistant’s orb and name appear at the top of every page and open the chat. No part of your journal is shared with it unless you turn on Extended below, however you may save to your journal from chat by approving what it suggests.'
          : 'Off. The AI only estimates calories. Click here to enable In-App AI Chat.'}
        action={<Toggle checked={chatOn} disabled={chatPending !== null} onChange={v => { void setChat(v); }} aria-label="AI chat" />}
      />
      {modeSwitch}
      <AssistantNameField />
      {chatOn && (
        <SettingsActionRow title="How the chat looks" description="The same looks as the Chronicles AI app.">
          <ChatAvatarPicker />
        </SettingsActionRow>
      )}
      {chatOn && <NotesField />}
    </>
  );
}

/** "Notes for the AI": saved as you type (a short pause), and on leaving the page */
function NotesField() {
  const { encryptBytes } = useEncryption();
  const cfg = useAiConfig();
  const saved = cfg?.chatNotes ?? '';
  const [draft, setDraft] = useState(saved);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Saved elsewhere (another tab's load): shown here unless something typed is waiting
  useEffect(() => { if (pending.current === null) setDraft(saved); }, [saved]);

  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const notes = pending.current;
    if (notes === null) return;
    pending.current = null;
    saveAiConfigChange({ chatNotes: notes }, encryptBytes)
      .catch(() => showFlash('Couldn’t save your notes for the AI. Try again.'));
  };
  // Typing then leaving the page still saves
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (value: string) => {
    const notes = value.slice(0, MAX_CHAT_NOTES);
    setDraft(notes);
    pending.current = notes;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  };

  return (
    <SettingsGroupRow label="Notes for the AI" alignTop>
      <Textarea
        value={draft}
        onChange={e => change(e.target.value)}
        onBlur={flush}
        placeholder="Call me Alex. I'm training for a 10k and journaling to manage stress. Keep answers short."
        aria-label="Notes for the AI"
        style={{ minHeight: 96 }}
      />
      <FieldFoot>
        <span>Sent with every chat message.</span>
        <span>{draft.length} / {MAX_CHAT_NOTES}</span>
      </FieldFoot>
    </SettingsGroupRow>
  );
}
