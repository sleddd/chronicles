import { useEffect, useRef, useState, type ReactNode } from 'react';
import styled from 'styled-components';
import type { VoiceSetting } from '@chronicles/shared';
import { PasswordInput } from '../../atoms/PasswordInput.js';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { RowNote, RowPill, SettingsActionRow, SettingsGroup, SettingsGroupRow } from '../../molecules/SettingsGroup.js';
import { useBrowserVoices, useSpeechState, useVoiceSettingEditor } from '../../../hooks/useSpeech.js';
import { showFlash } from '../../../services/flashNotice.js';
import {
  DEFAULT_ELEVENLABS_MODEL, DEFAULT_EXPRESSION, ELEVENLABS_MODELS, EXPRESSIONS, LETTERS_ELEVENLABS_MODEL,
  clearSpeechError, loadElevenLabsVoices, performsCues, previewVoice, stop, unlockAudio, type ElevenLabsVoice, type VoicePreview,
} from '../../../services/speech.js';

/*
 * Voice (Smith's SettingsSpeechCard, SettingsElevenLabsCard and VoicePicker, for the browser):
 *  - Voice: the replies are read aloud as they arrive (the chat sends `spoken` with each message);
 *  - ElevenLabs: the person's own key — checked by loading their voices before it is kept, sealed in
 *    `aiVoice`, never shown again in full; then a voice for the assistant and one for letters (each
 *    with a sample to hear), the model and the expression, as Smith offers them;
 *  - without a key: the browser's own voices, with a sample to hear.
 * The key is used for api.elevenlabs.io only (services/speech.ts).
 */

const Status = styled(RowNote)<{ $ok?: boolean }>`
  margin-top: 0;
  ${({ $ok }) => ($ok ? 'color: var(--text-secondary);' : '')}
`;

const KeyLine = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  & > :first-child { flex: 1; min-width: 0; }
`;

const PickLine = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  & > select { flex: 1; min-width: 0; }
`;

const PlayBtn = styled.button`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--color-accent-line);
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--bg-hover); }
  &:disabled { color: var(--text-disabled); cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Caption = styled.p<{ $warn?: boolean }>`
  margin: 0;
  padding: 14px 20px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.55;
  color: ${({ $warn }) => ($warn ? 'var(--color-warning, var(--text-muted))' : 'var(--text-muted)')};
`;

const ASSISTANT_SAMPLE = 'Good morning. Here’s what’s on today.';
const LETTERS_SAMPLE = 'I’ve been thinking about you all day.';

const keyEnding = (key: string) => key.trim().slice(-4);

function HearButton({ label, disabled, onHear }: { label: string; disabled?: boolean; onHear: () => void }) {
  const playing = useSpeechState().tag === 'preview';
  return (
    <PlayBtn type="button" disabled={disabled} aria-label={playing ? 'Stop' : label} title={playing ? 'Stop' : label}
      onClick={() => { if (playing) { stop(); return; } unlockAudio(); onHear(); }}>
      <MaterialIcon $size={22} aria-hidden="true">{playing ? 'stop' : 'play_arrow'}</MaterialIcon>
    </PlayBtn>
  );
}

export function VoiceCard({ name }: { name: string }) {
  const [setting, save, loaded] = useVoiceSettingEditor();
  const speech = useSpeechState();
  const browser = useBrowserVoices();
  const [keyDraft, setKeyDraft] = useState('');
  const [voices, setVoices] = useState<ElevenLabsVoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const asked = useRef(false);
  const savedKey = setting.elevenLabsKey?.trim() ?? '';

  const change = (patch: Partial<VoiceSetting>) => {
    save(patch).catch(() => showFlash('That didn’t save. Try again.'));
  };

  /** Checks a key by loading the voices with it */
  const loadVoices = async (key: string): Promise<ElevenLabsVoice[] | null> => {
    if (loading) return null;
    setLoading(true); setProblem(''); setStatus('');
    try {
      const list = await loadElevenLabsVoices(key);
      setVoices(list);
      clearSpeechError();
      return list;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Your voices couldn’t be loaded.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  // Asked for once when the card opens with a key saved (Load my voices asks again)
  useEffect(() => {
    if (!loaded || !savedKey || asked.current) return;
    asked.current = true;
    void loadVoices(savedKey).then(list => { if (list) setStatus(`${list.length} voices loaded.`); });
  }, [loaded, savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A new key: kept only once ElevenLabs takes it; the assistant and letters get a voice if they have none, and it says hello */
  const saveKey = async () => {
    const key = keyDraft.trim();
    if (!key || !loaded) return;
    // The voices are loaded here: the card's own first load isn't needed once a key is saved
    asked.current = true;
    unlockAudio();
    const list = await loadVoices(key);
    if (!list) return;
    const has = (id?: string) => !!id && list.some(v => v.id === id);
    const assistantVoiceId = has(setting.assistantVoiceId) ? setting.assistantVoiceId : list[0]?.id;
    const lettersVoiceId = has(setting.lettersVoiceId) ? setting.lettersVoiceId : (list[1] ?? list[0])?.id;
    try {
      await save({ elevenLabsKey: key, assistantVoiceId, lettersVoiceId });
    } catch {
      setProblem('The key couldn’t be saved. Try again.');
      return;
    }
    setKeyDraft('');
    const spoken = list.find(v => v.id === assistantVoiceId);
    setStatus(spoken
      ? `Key saved. ${list.length} voices loaded — ${name} now speaks as ${spoken.name}. Pick another below.`
      : 'Key saved, but there are no voices on that account yet.');
    if (assistantVoiceId) {
      previewVoice({ kind: 'eleven', key, voiceId: assistantVoiceId, model: setting.model || DEFAULT_ELEVENLABS_MODEL }, 'Hello. This is my new voice. Pick another in Settings if you’d like.');
    }
  };

  const removeKey = () => {
    stop();
    setVoices([]);
    setStatus('Key removed.');
    setProblem('');
    change({ elevenLabsKey: undefined, assistantVoiceId: undefined, lettersVoiceId: undefined });
  };

  const elevenPreview = (voiceId: string | undefined, model: string): VoicePreview | null =>
    savedKey && voiceId ? { kind: 'eleven', key: savedKey, voiceId, model, expression: setting.expression } : null;

  const model = setting.model || DEFAULT_ELEVENLABS_MODEL;
  const modelLabel = ELEVENLABS_MODELS.find(m => m.id === model)?.label.split(' (')[0] ?? 'this model';
  const failure = problem || speech.error;

  return (
    <SettingsGroup label="Voice">
      <SettingsActionRow
        title="Voice"
        description={`In Extended, the speaker at the top of the chat turns voice replies on or off: on, ${name}’s replies are read aloud as they arrive, and every reply has Hear it either way. The chat’s settings also hold the speaking speed and whether replies to typed messages are spoken. The Standard chat is text only.`}
      />

      <SettingsActionRow
        title="ElevenLabs voices"
        description={savedKey
          ? `Your key is saved (ending ${keyEnding(savedKey)}). Paste a new one to replace it.`
          : 'Your own ElevenLabs key, for its voices. Without one, your browser’s own voices speak.'}
      >
        <KeyLine>
          <PasswordInput value={keyDraft} maxLength={200} autoComplete="off" spellCheck={false} disabled={!loaded}
            placeholder={savedKey ? 'Paste a new key to replace it' : 'ElevenLabs API key'} aria-label="ElevenLabs API key"
            onChange={e => setKeyDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveKey(); } }} />
          <RowPill type="button" $tone="accent" disabled={!loaded || loading || !keyDraft.trim()} onClick={() => { void saveKey(); }}>Save</RowPill>
          {savedKey && <RowPill type="button" disabled={loading} onClick={removeKey}>Remove</RowPill>}
        </KeyLine>
        {loading && <Status role="status">Checking your key and loading your voices…</Status>}
        {!loading && status && <Status role="status" $ok>{status}</Status>}
        {!loading && failure && <Status role="alert" $error>{failure}</Status>}
        {savedKey && !loading && !voices.length && (
          <div><RowPill type="button" onClick={() => { void loadVoices(savedKey).then(list => { if (list) setStatus(`${list.length} voices loaded.`); }); }}>Load my voices</RowPill></div>
        )}
      </SettingsActionRow>

      {savedKey && voices.length > 0 && (<>
        <VoiceRow label={`${name}’s voice`} labelId="voice-assistant">
          <select aria-labelledby="voice-assistant" value={setting.assistantVoiceId ?? ''}
            onChange={e => change({ assistantVoiceId: e.target.value || undefined })}>
            <option value="">Browser voice</option>
            {voices.map(v => <option key={v.id} value={v.id}>{v.detail ? `${v.name} · ${v.detail}` : v.name}</option>)}
          </select>
          <HearButton label="Hear this voice" disabled={!setting.assistantVoiceId}
            onHear={() => { const p = elevenPreview(setting.assistantVoiceId, model); if (p) previewVoice(p, ASSISTANT_SAMPLE); }} />
        </VoiceRow>
        <VoiceRow label="Letters voice" labelId="voice-letters">
          <select aria-labelledby="voice-letters" value={setting.lettersVoiceId ?? ''}
            onChange={e => change({ lettersVoiceId: e.target.value || undefined })}>
            <option value="">The same as {name}’s</option>
            {voices.map(v => <option key={v.id} value={v.id}>{v.detail ? `${v.name} · ${v.detail}` : v.name}</option>)}
          </select>
          <HearButton label="Hear this voice" disabled={!(setting.lettersVoiceId ?? setting.assistantVoiceId)}
            onHear={() => { const p = elevenPreview(setting.lettersVoiceId ?? setting.assistantVoiceId, LETTERS_ELEVENLABS_MODEL); if (p) previewVoice(p, LETTERS_SAMPLE); }} />
        </VoiceRow>
        <SettingsGroupRow label="Model" labelId="voice-model">
          <select aria-labelledby="voice-model" value={model} onChange={e => change({ model: e.target.value })}>
            {ELEVENLABS_MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </SettingsGroupRow>
        <SettingsGroupRow label="Expression" labelId="voice-expression">
          <select aria-labelledby="voice-expression" value={setting.expression || DEFAULT_EXPRESSION} onChange={e => change({ expression: e.target.value })}>
            {EXPRESSIONS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </SettingsGroupRow>
        <Caption>
          Only Eleven v4 and v4 Turbo perform {name}’s voice cues out loud (*laughs*, *sighs*, *warmly*). Flash, Multilingual and
          the browser voices say the words without them. Expressive gives the voice the most room; Steady keeps it even and can
          flatten them. Letters are always read with Eleven v4.
        </Caption>
        {!performsCues(model) && (
          <Caption $warn>With {modelLabel}, {name}’s laughs and tones aren’t heard. Choose Eleven v4 or v4 Turbo to hear them.</Caption>
        )}
      </>)}

      {!savedKey && (
        <VoiceRow label={`${name}’s voice`} labelId="voice-browser">
          <select aria-labelledby="voice-browser" value={browser.some(voice => voice.name === setting.browserVoice) ? setting.browserVoice : ''} disabled={!loaded}
            onChange={e => change({ browserVoice: e.target.value || undefined })}>
            <option value="">Best available</option>
            {browser.map(v => <option key={v.name} value={v.name}>{v.name}</option>)}
          </select>
          <HearButton label="Hear this voice" onHear={() => previewVoice({ kind: 'browser', voiceName: setting.browserVoice }, ASSISTANT_SAMPLE)} />
        </VoiceRow>
      )}

      <Caption>{voiceCaption(name, { savedKey: !!savedKey, assistantVoice: !!setting.assistantVoiceId, lettersVoice: !!(setting.lettersVoiceId ?? setting.assistantVoiceId) })}</Caption>
    </SettingsGroup>
  );
}

const ON_DEVICE = 'Only voices that speak on this device are offered: a browser’s online voices, which send the text to their maker, aren’t used.';

/** Where what is read aloud goes, for the voices as they are set now */
export function voiceCaption(name: string, voices: { savedKey: boolean; assistantVoice: boolean; lettersVoice: boolean }): string {
  if (!voices.savedKey) {
    return `${name} speaks with a voice on this device: nothing ${name} says is sent anywhere to be spoken. ${ON_DEVICE} More voices may be available in your system’s speech settings.`;
  }
  const sent = voices.assistantVoice
    ? `What ${name} says aloud${voices.lettersVoice ? ' and a letter when you press Hear it are' : ' is'} sent to ElevenLabs, with your key, to become speech.`
    : voices.lettersVoice
      ? `${name}’s replies are spoken by a voice on this device and aren’t sent anywhere. A letter, when you press Hear it, is sent to ElevenLabs, with your key, to become speech.`
      : `${name} speaks with a voice on this device: nothing is sent anywhere to be spoken.`;
  const fallback = voices.assistantVoice || voices.lettersVoice
    ? ' If ElevenLabs can’t be reached, a voice on this device speaks instead for a minute, and that isn’t sent anywhere.'
    : '';
  return `${sent}${fallback} ${ON_DEVICE} The key is kept encrypted in your Chronicles settings.`;
}

function VoiceRow({ label, labelId, children }: { label: string; labelId: string; children: ReactNode }) {
  return (
    <SettingsGroupRow label={label} labelId={labelId}>
      <PickLine>{children}</PickLine>
    </SettingsGroupRow>
  );
}
