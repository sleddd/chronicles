import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { VOICE_SETTING_KEY, parseVoiceSetting, type VoiceSetting } from '@chronicles/shared';
import { useEncryptedSetting } from './useEncryptedSetting.js';
import {
  browserVoices, getSpeechSetting, setSpeechSetting, speechState, subscribeBrowserVoices, subscribeSpeech, type SpeechState,
} from '../services/speech.js';

/*
 * The assistant's spoken voice for React (services/speech.ts does the speaking):
 *  - useVoiceSettingSync: mounted once while the journal is unlocked (AssistantSync) — keeps the
 *    speech service's copy of the sealed `aiVoice` setting current, so the chat and the letters
 *    speak with the chosen voice without each reading the setting;
 *  - useVoiceSetting: that copy (null until read), for the chat's Voice switch;
 *  - useVoiceSettingEditor: the setting itself, for Settings (saves merge into what is stored);
 *  - useSpeechState: what is playing (to show Stop on the reply or letter being read);
 *  - useBrowserVoices: the browser's own voices, kept current as it loads them.
 */

type Saved = Record<string, unknown> | null;

export function useVoiceSettingEditor(): [VoiceSetting, (change: Partial<VoiceSetting>) => Promise<void>, boolean] {
  const [saved, persist, loaded] = useEncryptedSetting<Saved>(VOICE_SETTING_KEY, null);
  const setting = parseVoiceSetting(saved);
  const latest = useRef(setting);
  latest.current = setting;
  const save = useCallback(async (change: Partial<VoiceSetting>) => {
    if (!loaded) throw new Error('The voice settings aren’t loaded yet');
    const next = parseVoiceSetting({ ...latest.current, ...change });
    // A field set back to nothing is left out, not stored empty
    for (const key of Object.keys(next) as (keyof VoiceSetting)[]) if (next[key] === undefined || next[key] === '') delete next[key];
    latest.current = next;
    await persist(next as unknown as Record<string, unknown>);
  }, [loaded, persist]);
  return [setting, save, loaded];
}

export function useVoiceSettingSync(): void {
  const [saved, , loaded] = useEncryptedSetting<Saved>(VOICE_SETTING_KEY, null);
  const key = loaded ? JSON.stringify(saved) : null;
  useEffect(() => {
    setSpeechSetting(key === null ? null : parseVoiceSetting(saved));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function useVoiceSetting(): VoiceSetting | null {
  return useSyncExternalStore(subscribeSpeech, getSpeechSetting, () => null);
}

export function useSpeechState(): SpeechState {
  return useSyncExternalStore(subscribeSpeech, speechState, speechState);
}

let voicesSnapshot: SpeechSynthesisVoice[] = [];
let voicesKey = '';
function voicesNow(): SpeechSynthesisVoice[] {
  const voices = browserVoices();
  const key = voices.map(v => v.name).join('\n');
  if (key !== voicesKey) { voicesKey = key; voicesSnapshot = voices; }
  return voicesSnapshot;
}

export function useBrowserVoices(): SpeechSynthesisVoice[] {
  return useSyncExternalStore(subscribeBrowserVoices, voicesNow, () => voicesSnapshot);
}
