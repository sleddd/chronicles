import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { VOICE_SPEED_MAX, VOICE_SPEED_MIN, type AiMemory } from '@chronicles/shared';
import type { AiUserSummary, ConversationListItem, Stored } from '@chronicles/sam';
import { ChatOrb } from '../../atoms/ChatOrb.js';
import { Icon } from '../../atoms/core/Icon.jsx';
import { Toggle } from '../../atoms/Toggle.js';
import { RowPill, SettingsActionRow, SettingsGroup, SettingsGroupRow } from '../../molecules/SettingsGroup.js';
import { AssistantNameField } from '../AssistantNameField.js';
import { ChatAvatarPicker } from '../ChatAvatarPicker.js';
import { AiAppSettings } from '../AiAppSettings.js';
import { HideFromAiSettings } from '../HideFromAiSettings.js';
import { UsageSection } from '../UsageSection.js';
import { LegacyMoveCard } from './LegacyMoveCard.js';
import { VoiceCard } from './VoiceCard.js';
import { VoiceStyleCard } from './VoiceStyleCard.js';
import { ChatSettingsGroup } from './SettingsTab.js';
import { Loading, Note, problemText } from './parts.js';
import { HubColumn, HubGroup, HubLabel, HubLink, HubRow } from './hubParts.js';
import { useEncryption } from '../../../contexts/EncryptionContext.js';
import { useAiChatEnabled } from '../../../hooks/useAiReady.js';
import { useSam } from '../../../hooks/useSam.js';
import { useVoiceSetting, useVoiceSettingEditor } from '../../../hooks/useSpeech.js';
import { AI_MODEL_PRESETS, AI_PROVIDER_LABELS, getAiConfigValue, subscribeAi } from '../../../services/aiAssistant.js';
import { saveAiConfigChange } from '../../../services/aiConfigSave.js';
import { showFlash } from '../../../services/flashNotice.js';
import { getSpeechSetting, setSpeechSetting, unlockAudio } from '../../../services/speech.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { orbLook } from '../../../utils/orbAvatars.js';
import { chosenVoiceStyle, voiceStyleChoices } from '../../../utils/voiceStyles.js';

/*
 * The assistant's page in Extended, as a hub (views/AssistantView.tsx):
 *  - SamTab: who it is (its orb, name, the style, voice and model in use), Talk and Message (the
 *    chat, with or without voice replies), then rows to Memory, and to how it works.
 *  - MemoryHub: the summary's first section as a card, rows to the memories by kind and to the
 *    conversations, and the topics it holds as cards to scroll through.
 *  - SettingsHub: a row a group of settings, each opening its page; All settings is everything
 *    in one list, as before.
 *  - The pages those rows open: Voice & Display, AI & Providers, Data & Privacy — the same cards
 *    the full settings show, grouped, so a choice made in either place is the same choice.
 * `go` opens another tab or page of the assistant's page (its `?tab=`).
 */

export type Go = (key: string) => void;

function useAiConfig() {
  return useSyncExternalStore(subscribeAi, getAiConfigValue, () => null);
}

/** The style, voice and model in use, in a few words each */
function useInUse(name: string) {
  const cfg = useAiConfig();
  const voice = useVoiceSetting();
  const style = useAssistantStore(s => s.settings.voiceStyle);
  const styles = useMemo(() => voiceStyleChoices(name), [name]);
  const styleName = styles.find(each => each.id === chosenVoiceStyle(style, styles))?.name ?? '';
  const model = cfg ? (AI_MODEL_PRESETS[cfg.provider] ?? []).find(each => each.id === cfg.model)?.label ?? cfg.model : '';
  const voiceName = voice?.elevenLabsKey && voice.assistantVoiceId ? 'ElevenLabs' : voice?.browserVoice || 'This device';
  return { styleName, model, voiceName, provider: cfg ? AI_PROVIDER_LABELS[cfg.provider] : '' };
}

/* ── Sam ── */

const Hero = styled.section`
  padding: 26px 18px 22px;
  border: 1px solid var(--border-subtle);
  border-radius: 18px;
  background: var(--bg-panel);
  text-align: center;
  font-family: var(--font-sans);
  h2 { margin: 14px 0 6px; font-family: var(--font-display); font-size: 28px; font-weight: 300; color: var(--text-primary); }
  p { margin: 0 auto; max-width: 340px; font-size: 15px; line-height: 1.5; color: var(--text-muted); }
`;

const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin: 16px 0 20px;
  span {
    padding: 5px 12px;
    border-radius: 999px;
    background: var(--bg-tile);
    font-size: 13px;
    color: var(--text-secondary);
  }
`;

const HeroActions = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  /* The card runs the page's width; its two buttons keep to the middle of it */
  max-width: 440px;
  margin: 0 auto;
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 46px;
    border-radius: 999px;
    border: 1px solid var(--border-control, var(--border-strong));
    background: transparent;
    font-family: var(--font-sans);
    font-size: 15px;
    font-weight: 600;
    color: var(--text-primary);
    cursor: pointer;
  }
  button[data-main] { border-color: var(--color-accent); background: var(--color-accent); color: var(--on-accent, #15181d); }
  html[data-theme='dark'] & button[data-main] { color: #10161a; }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

export function SamTab({ go }: { go: Go }) {
  const name = useAssistantStore(s => s.settings.name);
  const look = useAssistantStore(s => orbLook(s.settings.look).id);
  const setChatOpen = useAssistantStore(s => s.setChatOpen);
  const chatOn = useAiChatEnabled();
  const [, saveVoice] = useVoiceSettingEditor();
  const inUse = useInUse(name);

  /** Talk: the chat with voice replies on. Message: the chat as it is */
  const talk = () => {
    unlockAudio();
    const before = getSpeechSetting();
    if (before?.voiceOn !== true) {
      setSpeechSetting({ ...(before ?? { voiceOn: false }), voiceOn: true });
      saveVoice({ voiceOn: true }).catch(() => { setSpeechSetting(before); showFlash('That didn’t save. Try again.'); });
    }
    setChatOpen(true);
  };

  return (
    <HubColumn>
      <Hero aria-label={name}>
        <div style={{ display: 'flex', justifyContent: 'center' }}><ChatOrb mode="idle" size={96} avatar={look} expression={null} giggledAt={-Infinity} /></div>
        <h2>{name}</h2>
        <p>Your companion, coordinator and thinking partner. {name} is an AI.</p>
        <Chips aria-label="In use now">
          {inUse.styleName && <span>{inUse.styleName}</span>}
          <span>Voice · {inUse.voiceName}</span>
          {inUse.model && <span>{inUse.model}</span>}
        </Chips>
        {chatOn ? (
          <HeroActions>
            <button type="button" data-main="" onClick={talk}><Icon name="mic" size={18} strokeWidth={1.9} />Talk</button>
            <button type="button" onClick={() => setChatOpen(true)}><Icon name="message-square" size={18} strokeWidth={1.8} />Message</button>
          </HeroActions>
        ) : (
          <HeroActions style={{ gridTemplateColumns: '1fr' }}>
            <button type="button" onClick={() => go('providers')}>Turn on the chat</button>
          </HeroActions>
        )}
      </Hero>

      <HubLabel>About you</HubLabel>
      <HubGroup>
        <HubRow icon="lightbulb" name="Memory" note={`What ${name} knows and remembers of you`} onClick={() => go('memory')} />
      </HubGroup>

      <HubLabel>How {name} works</HubLabel>
      <HubGroup>
        <HubRow icon="message-square" name="Conversation style" note={inUse.styleName || 'How it puts things into words'} onClick={() => go('voice')} />
        <HubRow icon="sliders" name="Capabilities" note={[inUse.model, inUse.provider].filter(Boolean).join(' · ') || 'The model and provider'} onClick={() => go('providers')} />
        <HubRow icon="shield" name="Privacy & control" note="What it can see, and your data" onClick={() => go('privacy')} />
      </HubGroup>
    </HubColumn>
  );
}

/* ── Memory ── */

const SummaryCard = styled.section`
  padding: 20px 20px 18px;
  border: 1px solid var(--border-subtle);
  border-radius: 18px;
  background: linear-gradient(160deg, color-mix(in srgb, var(--color-accent) 12%, var(--bg-panel)), var(--bg-panel) 70%);
  font-family: var(--font-sans);
  .top { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 12px; font-size: 13px; color: var(--text-muted); }
  .top b { font-size: 12px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; }
  h2 { margin: 0 0 10px; font-family: var(--font-display); font-size: 24px; font-weight: 300; line-height: 1.3; color: var(--text-primary); }
  p { margin: 0 0 14px; font-size: 15px; line-height: 1.6; color: var(--text-secondary); }
  button { padding: 0; border: none; background: none; font: inherit; font-size: 15px; font-weight: 500; color: var(--color-accent-soft, var(--color-accent)); cursor: pointer; }
`;

const Threads = styled.div`
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  article {
    flex: none;
    width: min(240px, 70%);
    padding: 14px 16px;
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    background: var(--bg-panel);
    font-family: var(--font-sans);
  }
  article b { display: block; margin-bottom: 6px; font-size: 12px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-accent-soft, var(--color-accent)); }
  article span { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; font-size: 15px; line-height: 1.4; color: var(--text-primary); }
  article small { display: block; margin-top: 8px; font-size: 13px; color: var(--text-muted); }
`;

/** "today", "yesterday", "Dec 3" */
function dayWord(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** The first sentence, and what follows it */
export function leadAndRest(text: string): { lead: string; rest: string } {
  const plain = text.replace(/[*_#`>]/g, '').replace(/\s+/g, ' ').trim();
  const end = plain.search(/[.!?](\s|$)/);
  if (end < 0 || end > 180) return { lead: plain.slice(0, 180), rest: plain.slice(180) };
  return { lead: plain.slice(0, end + 1), rest: plain.slice(end + 1).trim() };
}

export function MemoryHub({ go }: { go: Go }) {
  const sam = useSam();
  const name = useAssistantStore(s => s.settings.name);
  const [summary, setSummary] = useState<(Stored<AiUserSummary> & { compiledAt: string }) | null | undefined>(undefined);
  const [memories, setMemories] = useState<Stored<AiMemory>[]>([]);
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let live = true;
    Promise.all([sam.store.userSummary(), sam.store.memories(), sam.conversations()])
      .then(([loadedSummary, loadedMemories, loadedConversations]) => {
        if (!live) return;
        setSummary(loadedSummary); setMemories(loadedMemories); setConversations(loadedConversations);
      })
      .catch(err => { if (live) { setSummary(null); setProblem(problemText(err, 'The memory couldn’t be loaded.')); } });
    return () => { live = false; };
  }, [sam]);

  if (summary === undefined) return <Loading />;
  const current = memories.filter(memory => memory.value.state === 'current');
  const count = (kind: AiMemory['kind']) => current.filter(memory => memory.value.kind === kind).length;
  const topics = current.filter(memory => memory.value.kind === 'topic').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const stands = leadAndRest(summary?.value.sections?.whereThingsStand ?? '');

  return (
    <HubColumn>
      {problem && <Note $error role="alert" style={{ marginBottom: 16 }}>{problem}</Note>}
      <SummaryCard aria-label="Summary">
        <div className="top"><b>Summary</b><span>{summary ? `Updated ${dayWord(summary.compiledAt)}` : 'Not written yet'}</span></div>
        {stands.lead
          ? (<><h2>{stands.lead}</h2>{stands.rest && <p>{stands.rest}</p>}</>)
          : <p>{name} writes a summary of where things stand once a day, from its memories and your recent conversations.</p>}
        <button type="button" onClick={() => go('summary')}>{stands.lead ? 'Edit summary' : 'Open the summary'}</button>
      </SummaryCard>

      <HubGroup style={{ marginTop: 16 }}>
        <HubRow icon="target" name="Open threads" note="Ideas, questions and ongoing topics" badge={count('topic')} onClick={() => go('memories')} />
        <HubRow icon="star" name="Meaningful moments" note="Events, and what stood out" badge={count('event')} onClick={() => go('memories')} />
        <HubRow icon="user" name="About you" note="Facts, and what must not be forgotten" badge={count('fact') + count('critical')} onClick={() => go('memories')} />
        <HubRow icon="message-square" name="Recent conversations" note={`Your chats with ${name}`} badge={conversations.length} onClick={() => go('conversations')} />
      </HubGroup>

      {topics.length > 0 && (<>
        <HubLabel>Active threads</HubLabel>
        <Threads>
          {topics.slice(0, 8).map(topic => (
            <article key={topic.id}>
              <b>{topic.value.subject?.trim() || 'Topic'}</b>
              <span>{topic.value.text}</span>
              <small>Noted {dayWord(topic.updatedAt)}</small>
            </article>
          ))}
        </Threads>
      </>)}
      <HubLink type="button" onClick={() => go('memories')}>Manage what {name} remembers</HubLink>
    </HubColumn>
  );
}

/* ── Settings ── */

export function SettingsHub({ go }: { go: Go }) {
  const name = useAssistantStore(s => s.settings.name);
  const inUse = useInUse(name);
  return (
    <HubColumn>
      <HubLabel>{name}</HubLabel>
      <HubGroup>
        <HubRow icon="volume-2" name="Voice & Display" note="Name, look, voice, speed and how it talks" value={inUse.voiceName} onClick={() => go('voice')} />
      </HubGroup>
      <HubLabel>Intelligence</HubLabel>
      <HubGroup>
        <HubRow icon="cpu" name="AI & Providers" note="The chat, the model, memory on or off, usage" value={inUse.model} onClick={() => go('providers')} />
        <HubRow icon="lightbulb" name="Memory" note="Summary, threads and history" onClick={() => go('memory')} />
      </HubGroup>
      <HubLabel>App</HubLabel>
      <HubGroup>
        <HubRow icon="shield" name="Data & Privacy" note="What AI may see, the AI app, your AI data" onClick={() => go('privacy')} />
      </HubGroup>
      <HubLabel>Everything else</HubLabel>
      <HubGroup>
        <HubRow icon="settings" name="All settings" note="Every option in one list" onClick={() => go('all')} />
      </HubGroup>
    </HubColumn>
  );
}

const Stack = styled.div`
  width: 100%;
  & > * + * { margin-top: 32px; }
`;

const Range = styled.input`
  display: block;
  width: 100%;
  accent-color: var(--color-accent);
`;

/** Voice & Display: its name and look, how it speaks, the voice, and the replies */
export function VoiceDisplayPage() {
  const name = useAssistantStore(s => s.settings.name);
  const chatOn = useAiChatEnabled();
  const [voice, saveVoice, loaded] = useVoiceSettingEditor();
  const [speed, setSpeed] = useState<number | null>(null);
  const change = (patch: Parameters<typeof saveVoice>[0]) => {
    const before = getSpeechSetting();
    setSpeechSetting({ ...(before ?? { voiceOn: false }), ...patch });
    saveVoice(patch).catch(() => { setSpeechSetting(before); showFlash('That didn’t save. Try again.'); });
  };
  const shown = speed ?? voice.speed ?? 1;
  return (
    <Stack>
      <SettingsGroup label={name}>
        <AssistantNameField />
        {chatOn && (
          <SettingsActionRow title="How it looks" description="The same looks as the Chronicles AI app.">
            <ChatAvatarPicker />
          </SettingsActionRow>
        )}
      </SettingsGroup>
      <VoiceStyleCard name={name} />
      <VoiceCard name={name} />
      <SettingsGroup label="Replies">
        <SettingsGroupRow label="Speaking speed" labelId="voice-speed">
          <Range type="range" min={VOICE_SPEED_MIN} max={VOICE_SPEED_MAX} step={0.05} value={shown} disabled={!loaded}
            aria-labelledby="voice-speed" aria-valuetext={`${Number(shown.toFixed(2))}×`}
            onChange={event => setSpeed(Number(event.target.value))}
            onPointerUp={() => { if (speed !== null) change({ speed }); }}
            onKeyUp={() => { if (speed !== null) change({ speed }); }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-sans)', fontSize: 13, color: 'var(--text-muted)' }}>
            <span>Slower</span><span>{Number(shown.toFixed(2))}×</span><span>Faster</span>
          </div>
        </SettingsGroupRow>
        <SettingsActionRow title="Speak replies to typed messages" description="Off, only a message you spoke gets a spoken reply."
          action={<Toggle checked={voice.speakTyped !== false} disabled={!loaded} onChange={on => change({ speakTyped: on })} aria-label="Speak replies to typed messages" />} />
        <SettingsActionRow title={`Mute ${name}`} description="Text only, no voice. Every reply still has Hear it."
          action={<Toggle checked={voice.voiceOn !== true} disabled={!loaded} onChange={muted => change({ voiceOn: !muted })} aria-label={`Mute ${name}`} />} />
      </SettingsGroup>
    </Stack>
  );
}

const ModelCard = styled.section`
  display: flex;
  gap: 14px;
  padding: 18px;
  border: 1px solid color-mix(in srgb, var(--color-accent) 35%, var(--border-subtle));
  border-radius: 16px;
  background: color-mix(in srgb, var(--color-accent) 9%, var(--bg-panel));
  font-family: var(--font-sans);
  .tile { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: color-mix(in srgb, var(--color-accent) 18%, transparent); color: var(--color-accent-soft, var(--color-accent)); }
  h3 { margin: 0 0 4px; font-size: 17px; font-weight: 600; color: var(--text-primary); }
  p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--text-secondary); }
`;

/** AI & Providers: the model in use, the chat and memory switches, and what it has cost */
export function ProvidersPage() {
  const name = useAssistantStore(s => s.settings.name);
  const cfg = useAiConfig();
  const navigate = useNavigate();
  const { encryptBytes } = useEncryption();
  const inUse = useInUse(name);
  const models = useMemo(() => {
    if (!cfg) return [];
    const presets = AI_MODEL_PRESETS[cfg.provider] ?? [];
    return cfg.model && !presets.some(each => each.id === cfg.model) ? [{ id: cfg.model, label: cfg.model }, ...presets] : presets;
  }, [cfg]);
  return (
    <Stack>
      {cfg && (
        <ModelCard aria-label="The model in use">
          <span className="tile" aria-hidden="true"><Icon name="cpu" size={20} strokeWidth={1.8} /></span>
          <div>
            <h3>{[inUse.model, inUse.provider].filter(Boolean).join(' · ')}</h3>
            <p>{name}, letters and memory updates all use this model right now.</p>
          </div>
        </ModelCard>
      )}
      <SettingsGroup label="Model & provider">
        {cfg && (
          <SettingsGroupRow label="Model" labelId="hub-model">
            <select aria-labelledby="hub-model" value={cfg.model}
              onChange={event => { saveAiConfigChange({ model: event.target.value }, encryptBytes).catch(() => showFlash('That didn’t save. Try again.')); }}>
              {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select>
          </SettingsGroupRow>
        )}
        <SettingsActionRow title="Provider and keys" description="Your own AI provider, its key and any other model ID are set in Settings, under In-App AI."
          action={<RowPill type="button" onClick={() => navigate('/settings')}>Open Settings</RowPill>} />
      </SettingsGroup>
      <ChatSettingsGroup />
      <UsageSection id="assistant-usage" />
    </Stack>
  );
}

/** Data & Privacy: what AI may see, the Chronicles AI app, and data moved in from before */
export function PrivacyPage({ extended }: { extended: boolean }) {
  return (
    <Stack>
      <HideFromAiSettings shown />
      <AiAppSettings extended={extended} />
      <LegacyMoveCard extended={extended} />
    </Stack>
  );
}
