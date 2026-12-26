import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import styled from 'styled-components';
import { VOICE_SPEED_MAX, VOICE_SPEED_MIN, type VoiceSetting } from '@chronicles/shared';
import { Icon } from '../../atoms/core/Icon.jsx';
import type { IconName } from '../../atoms/core/Icon.jsx';
import { Toggle } from '../../atoms/Toggle.js';
import { TickMark } from '../../atoms/TickMark.js';
import { cardLabel } from '../../../styles/cardLabel.js';
import { useEncryption } from '../../../contexts/EncryptionContext.js';
import { useAssistantSettings } from '../../../hooks/useAssistantSettings.js';
import { useBrowserVoices, useVoiceSettingEditor } from '../../../hooks/useSpeech.js';
import { AI_MODEL_PRESETS, getAiConfigValue, subscribeAi } from '../../../services/aiAssistant.js';
import { saveAiConfigChange } from '../../../services/aiConfigSave.js';
import { showFlash } from '../../../services/flashNotice.js';
import { getSpeechSetting, loadElevenLabsVoices, setSpeechSetting, type ElevenLabsVoice } from '../../../services/speech.js';
import { chosenVoiceStyle, voiceStyleChoices } from '../../../utils/voiceStyles.js';

/*
 * The chat's settings, opened by the sliders button in its header (AiChat): a sheet that rises
 * from the bottom on phones ("Chat settings", Done), a panel under the button on wider screens,
 * over the thread dimmed behind it.
 *  - This chat: Chat history (Extended: the earlier conversations, with how many), Save to journal
 *    (the whole conversation, as `/save chat` does), Use memory here (Extended: off, this chat's
 *    replies are written without the assistant's memory and remember nothing).
 *  - The assistant, by name: Voice replies and Speak typed messages (Extended), then Voice, Style
 *    and Model, each opening its choices in place, and the speaking speed.
 *  - All settings: the assistant's Settings tab.
 * Every choice is saved where the assistant's own page saves it (the sealed `aiVoice`,
 * `aiAssistant` and `aiConfig` settings), so the two never disagree.
 */

const Scrim = styled.div`
  position: absolute;
  inset: 0;
  z-index: 5;
  background: rgba(4, 8, 12, 0.55);
  html[data-theme='light'] & { background: rgba(38, 54, 72, 0.28); }
  @media (max-width: 768px) { position: fixed; }
`;

const Sheet = styled.div`
  position: absolute;
  z-index: 6;
  top: 8px;
  right: 12px;
  width: min(360px, calc(100% - 24px));
  max-height: calc(100% - 20px);
  overflow-y: auto;
  padding: 18px 0 6px;
  background: var(--bg-panel);
  border: 1px solid var(--border-default);
  border-radius: 18px;
  box-shadow: var(--shadow-xl, 0 16px 48px rgba(0, 0, 0, 0.3));
  font-family: var(--font-sans);
  color: var(--text-primary);
  /* It takes focus when it opens (for the keyboard): no ring round the whole sheet */
  &:focus, &:focus-visible { outline: none; }
  /* Phones: a sheet from the bottom of the screen, edge to edge */
  @media (max-width: 768px) {
    position: fixed;
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    max-height: min(88dvh, calc(100dvh - 72px - env(safe-area-inset-top, 0px)));
    padding: 10px 16px calc(18px + env(safe-area-inset-bottom, 0px));
    border-radius: 22px 22px 0 0;
    border-width: 1px 0 0;
    animation: chatSheetUp 220ms ease-out;
    @keyframes chatSheetUp { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { animation: none; }
  }
`;

/* Phones only: the grab handle, then "Chat settings" across from Done */
const Handle = styled.div`
  display: none;
  @media (max-width: 768px) {
    display: block;
    width: 40px;
    height: 5px;
    margin: 0 auto 14px;
    border-radius: 3px;
    background: var(--border-strong);
  }
`;

const SheetHead = styled.div`
  display: none;
  @media (max-width: 768px) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
    h3 { margin: 0; font-family: var(--font-sans); font-size: 19px; font-weight: 600; color: var(--text-primary); }
  }
`;

const TextBtn = styled.button`
  padding: 6px 2px;
  border: none;
  background: none;
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
`;

const GroupLabel = styled.p`
  ${cardLabel}
  margin: 0;
  padding: 0 20px 6px;
  @media (max-width: 768px) { padding: 0 4px 8px; }
`;

/* Wide: plain rows in the panel. Phones: each group is a card with hairlines between its rows */
const Group = styled.div`
  margin-bottom: 14px;
  @media (max-width: 768px) {
    margin-bottom: 18px;
    background: var(--bg-tile);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    overflow: hidden;
    && > * + * { border-top: 1px solid var(--border-subtle); }
  }
`;

const rowBase = `
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 44px;
  padding: 0 20px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 15px;
  color: var(--text-primary);
  text-align: left;
  @media (max-width: 768px) { min-height: 52px; padding: 0 14px; }
`;

const RowButton = styled.button`
  ${rowBase}
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  &:disabled { cursor: default; opacity: 0.5; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

const RowDiv = styled.div`${rowBase}`;

const RowIcon = styled.span`
  flex: none;
  display: inline-flex;
  color: var(--color-accent-soft, var(--color-accent));
`;

const RowName = styled.span`
  flex: 1;
  min-width: 0;
`;

const RowValue = styled.span`
  flex: none;
  max-width: 48%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  color: var(--text-muted);
`;

const Chevron = styled.span`
  flex: none;
  display: inline-flex;
  color: var(--text-muted);
`;

const SpeedRow = styled.div`
  padding: 8px 20px 14px;
  @media (max-width: 768px) { padding: 12px 14px 16px; }
  .top { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; font-size: 15px; }
  .top span:last-child { font-size: 13px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
`;

/* The speed: a rule filled in the accent up to the thumb */
const Range = styled.input<{ $fill: number }>`
  display: block;
  width: 100%;
  height: 20px;
  margin: 0;
  background: transparent;
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
  &::-webkit-slider-runnable-track {
    height: 6px;
    border-radius: 3px;
    background: linear-gradient(to right, var(--color-accent) ${({ $fill }) => $fill}%, var(--progress-track, var(--border-strong)) ${({ $fill }) => $fill}%);
  }
  &::-moz-range-track { height: 6px; border-radius: 3px; background: var(--progress-track, var(--border-strong)); }
  &::-moz-range-progress { height: 6px; border-radius: 3px; background: var(--color-accent); }
  &::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 16px;
    height: 16px;
    margin-top: -5px;
    border: none;
    border-radius: 50%;
    background: var(--color-accent);
  }
  &::-moz-range-thumb { width: 16px; height: 16px; border: none; border-radius: 50%; background: var(--color-accent); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 4px; }
`;

const Foot = styled.div`
  padding: 6px 20px 8px;
  border-top: 1px solid var(--border-subtle);
  text-align: center;
  @media (max-width: 768px) { border-top: none; padding: 0 0 4px; }
`;

/* A choice list opened in place (Voice, Style, Model): back to the settings, then the options */
const SubHead = styled.div`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px 10px;
  @media (max-width: 768px) { padding: 0 0 12px; }
  h3 { margin: 0; font-family: var(--font-sans); font-size: 16px; font-weight: 600; }
`;

const BackBtn = styled.button`
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: none;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Option = styled.button`
  ${rowBase}
  align-items: flex-start;
  && { padding-top: 12px; padding-bottom: 12px; }
  cursor: pointer;
  &:disabled { cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .text { flex: 1; min-width: 0; }
  .detail { display: block; margin-top: 2px; font-size: 13px; line-height: 1.45; color: var(--text-muted); }
`;

const Note = styled.p`
  margin: 0;
  padding: 10px 20px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
  @media (max-width: 768px) { padding: 12px 14px; }
`;

function useAiConfig() {
  return useSyncExternalStore(subscribeAi, getAiConfigValue, () => null);
}

const speedLabel = (speed: number) => `${Number(speed.toFixed(2))}×`;

export interface ChatSettingsProps {
  name: string;
  extended: boolean;
  onClose: () => void;
  /** Extended: how many earlier conversations there are (null until counted), and opening them */
  historyCount: number | null;
  onHistory: () => void;
  /** There is something in this chat to save */
  canSave: boolean;
  onSaveToJournal: () => void;
  memoryHere: boolean;
  onMemoryHere: (on: boolean) => void;
  voiceOn: boolean;
  onVoice: (on: boolean) => void;
  onAllSettings: () => void;
}

type View = 'main' | 'voice' | 'style' | 'model';

export function ChatSettings({
  name, extended, onClose, historyCount, onHistory, canSave, onSaveToJournal, memoryHere, onMemoryHere, voiceOn, onVoice, onAllSettings,
}: ChatSettingsProps) {
  const [view, setView] = useState<View>('main');
  const sheetRef = useRef<HTMLDivElement>(null);
  const { encryptBytes } = useEncryption();
  const cfg = useAiConfig();
  const [voice, saveVoice, voiceLoaded] = useVoiceSettingEditor();
  const [assistant, saveAssistant, assistantReady] = useAssistantSettings();
  const browser = useBrowserVoices();
  const [eleven, setEleven] = useState<ElevenLabsVoice[] | null>(null);
  const [speed, setSpeed] = useState<number | null>(null);
  const elevenKey = voice.elevenLabsKey?.trim() ?? '';

  // Escape steps back from a choice list, then closes; focus starts in the sheet
  useEffect(() => { sheetRef.current?.focus(); }, [view]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (view === 'main') onClose(); else setView('main');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [view, onClose]);

  // With an ElevenLabs key, its voices (to name the chosen one and to choose another)
  useEffect(() => {
    if (!extended || !elevenKey) { setEleven(null); return; }
    let live = true;
    loadElevenLabsVoices(elevenKey).then(list => { if (live) setEleven(list); }).catch(() => { if (live) setEleven([]); });
    return () => { live = false; };
  }, [extended, elevenKey]);

  /** A voice setting changed: the speech service's copy at once, then the sealed setting (put back if that fails) */
  const changeVoice = (patch: Partial<VoiceSetting>) => {
    const before = getSpeechSetting();
    setSpeechSetting({ ...(before ?? { voiceOn: false }), ...patch });
    saveVoice(patch).catch(() => {
      setSpeechSetting(before);
      showFlash('That didn’t save. Try again.');
    });
  };

  const styles = useMemo(() => voiceStyleChoices(name), [name]);
  const styleId = chosenVoiceStyle(assistant.voiceStyle, styles);
  const chooseStyle = (id: string) => {
    if (!assistantReady || id === styleId) { setView('main'); return; }
    saveAssistant({ voiceStyle: id }).catch(() => showFlash('That didn’t save. Try again.'));
    setView('main');
  };

  const models = useMemo(() => {
    if (!cfg) return [];
    const presets = AI_MODEL_PRESETS[cfg.provider] ?? [];
    return cfg.model && !presets.some(preset => preset.id === cfg.model) ? [{ id: cfg.model, label: cfg.model }, ...presets] : presets;
  }, [cfg]);
  const modelLabel = models.find(model => model.id === cfg?.model)?.label ?? cfg?.model ?? '';
  const chooseModel = (id: string) => {
    setView('main');
    if (!cfg || id === cfg.model) return;
    saveAiConfigChange({ model: id }, encryptBytes).catch(() => showFlash('That didn’t save. Try again.'));
  };

  const voiceName = elevenKey
    ? (voice.assistantVoiceId ? eleven?.find(each => each.id === voice.assistantVoiceId)?.name ?? 'ElevenLabs' : 'On this device')
    : (browser.some(each => each.name === voice.browserVoice) ? voice.browserVoice! : 'Best available');
  const shownSpeed = speed ?? voice.speed ?? 1;
  const speakTyped = voice.speakTyped !== false;

  const row = (icon: IconName, label: string, value: ReactNode, onClick: () => void, disabled = false) => (
    <RowButton type="button" onClick={onClick} disabled={disabled}>
      <RowIcon><Icon name={icon} size={18} strokeWidth={1.8} /></RowIcon>
      <RowName>{label}</RowName>
      {value !== null && <RowValue>{value}</RowValue>}
      <Chevron><Icon name="chevron-right" size={16} strokeWidth={1.8} /></Chevron>
    </RowButton>
  );
  const toggleRow = (icon: IconName, label: string, checked: boolean, onChange: (on: boolean) => void, disabled = false) => (
    <RowDiv>
      <RowIcon><Icon name={icon} size={18} strokeWidth={1.8} /></RowIcon>
      <RowName>{label}</RowName>
      <Toggle checked={checked} disabled={disabled} onChange={onChange} aria-label={label} />
    </RowDiv>
  );
  const option = (key: string, label: string, chosen: boolean, onClick: () => void, detail?: string) => (
    <Option key={key} type="button" role="radio" aria-checked={chosen} onClick={onClick}>
      <span className="text">{label}{detail && <span className="detail">{detail}</span>}</span>
      <TickMark checked={chosen} size={20} />
    </Option>
  );
  const subHead = (title: string) => (
    <SubHead>
      <BackBtn type="button" aria-label="Back to chat settings" onClick={() => setView('main')}>
        <Icon name="chevron-left" size={20} strokeWidth={2} />
      </BackBtn>
      <h3>{title}</h3>
    </SubHead>
  );

  return (
    <>
      <Scrim onClick={onClose} aria-hidden="true" />
      <Sheet ref={sheetRef} role="dialog" aria-label="Chat settings" tabIndex={-1}>
        <Handle aria-hidden="true" />
        {view === 'main' && (<>
          <SheetHead>
            <h3>Chat settings</h3>
            <TextBtn type="button" onClick={onClose}>Done</TextBtn>
          </SheetHead>

          <GroupLabel>This chat</GroupLabel>
          <Group>
            {extended && row('message-square', 'Chat history', historyCount === null ? '' : String(historyCount), onHistory)}
            {row('archive', 'Save to journal', null, onSaveToJournal, !canSave)}
            {extended && toggleRow('lightbulb', 'Use memory here', memoryHere, onMemoryHere)}
          </Group>

          <GroupLabel>{name}</GroupLabel>
          <Group>
            {extended && toggleRow('volume-2', 'Voice replies', voiceOn, onVoice)}
            {extended && toggleRow('align-left', 'Speak typed messages', voiceOn && speakTyped, on => changeVoice({ speakTyped: on }), !voiceOn || !voiceLoaded)}
            {extended && row('mic', 'Voice', voiceName, () => setView('voice'), !voiceLoaded)}
            {extended && row('message-square', 'Style', styles.find(style => style.id === styleId)?.name ?? '', () => setView('style'))}
            {row('cpu', 'Model', modelLabel, () => setView('model'), !cfg)}
            {extended && (
              <SpeedRow>
                <div className="top"><span id="chat-speed-label">Speaking speed</span><span>{speedLabel(shownSpeed)}</span></div>
                <Range
                  type="range" min={VOICE_SPEED_MIN} max={VOICE_SPEED_MAX} step={0.05} value={shownSpeed} disabled={!voiceLoaded}
                  $fill={((shownSpeed - VOICE_SPEED_MIN) / (VOICE_SPEED_MAX - VOICE_SPEED_MIN)) * 100}
                  aria-labelledby="chat-speed-label" aria-valuetext={speedLabel(shownSpeed)}
                  onChange={event => setSpeed(Number(event.target.value))}
                  // Saved once the drag or key press ends, not on every step
                  onPointerUp={() => { if (speed !== null) changeVoice({ speed }); }}
                  onKeyUp={() => { if (speed !== null) changeVoice({ speed }); }}
                  onBlur={() => { if (speed !== null && speed !== (voice.speed ?? 1)) changeVoice({ speed }); }}
                />
              </SpeedRow>
            )}
          </Group>

          <Foot>
            <TextBtn type="button" onClick={onAllSettings}>All {name} settings</TextBtn>
          </Foot>
        </>)}

        {view === 'voice' && (<>
          {subHead('Voice')}
          <Group role="radiogroup" aria-label="Voice">
            {elevenKey ? (<>
              {option('device', 'A voice on this device', !voice.assistantVoiceId, () => { changeVoice({ assistantVoiceId: undefined }); setView('main'); })}
              {eleven === null && <Note role="status">Loading your voices…</Note>}
              {eleven?.map(each => option(each.id, each.name, voice.assistantVoiceId === each.id,
                () => { changeVoice({ assistantVoiceId: each.id }); setView('main'); }, each.detail || undefined))}
            </>) : (<>
              {option('best', 'Best available', !browser.some(each => each.name === voice.browserVoice), () => { changeVoice({ browserVoice: undefined }); setView('main'); })}
              {browser.map(each => option(each.name, each.name, voice.browserVoice === each.name,
                () => { changeVoice({ browserVoice: each.name }); setView('main'); }))}
            </>)}
          </Group>
          <Note>{elevenKey
            ? `What ${name} says aloud in an ElevenLabs voice is sent to ElevenLabs, with your key, to become speech.`
            : `These voices speak on this device. Nothing ${name} says is sent anywhere to be spoken.`}</Note>
        </>)}

        {view === 'style' && (<>
          {subHead('Style')}
          <Group role="radiogroup" aria-label="Style">
            {styles.map(style => option(style.id, style.name, style.id === styleId, () => chooseStyle(style.id), style.description))}
          </Group>
        </>)}

        {view === 'model' && (<>
          {subHead('Model')}
          <Group role="radiogroup" aria-label="Model">
            {models.map(model => option(model.id, model.label, model.id === cfg?.model, () => chooseModel(model.id)))}
          </Group>
          <Note>Any other model ID can be set in Settings, under In-App AI.</Note>
        </>)}
      </Sheet>
    </>
  );
}
