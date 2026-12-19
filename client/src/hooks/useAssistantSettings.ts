import { useCallback, useEffect, useRef } from 'react';
import {
  ASSISTANT_SETTING_KEY, DEFAULT_ASSISTANT_NAME, parseAssistantSettings, type AssistantSettings,
} from '@chronicles/shared';
import { useEncryptedSetting } from './useEncryptedSetting.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { orbLook, STANDARD_ORB } from '../utils/orbAvatars.js';

/*
 * The assistant's settings — name (default "Sam"), orb look, voice and mode (Standard unless the
 * person chose Extended) — in the sealed `aiAssistant` setting (shared/src/ai/assistant.ts), so
 * every app shows the same assistant.
 *
 * The look used to be its own sealed setting, `chatAvatar` (Settings → In-App AI → How the chat
 * looks). It moves into `aiAssistant.look`: until `aiAssistant` holds a look, the `chatAvatar`
 * one is shown, and it is written into `aiAssistant` once both have been read (one save, after
 * which `aiAssistant` is the only one read or written; `chatAvatar` is left where it is, unused).
 */

type Saved = Record<string, unknown> | null;

/** What to show: the stored value parsed (anything unreadable: Standard, named Sam), the old look filled in. */
export function resolveAssistantSettings(saved: Saved, legacyLook: string | null): AssistantSettings {
  const settings = parseAssistantSettings(saved);
  if (settings.look === undefined && legacyLook && legacyLook !== STANDARD_ORB) settings.look = orbLook(legacyLook).id;
  return settings;
}

/**
 * [settings, save(change), loaded]. `save` merges the change into what is stored now and seals it;
 * it is refused until the setting has been read (never saving the defaults over the real value).
 */
export function useAssistantSettings(): [AssistantSettings, (change: Partial<AssistantSettings>) => Promise<void>, boolean] {
  const [saved, persist, loaded] = useEncryptedSetting<Saved>(ASSISTANT_SETTING_KEY, null);
  const [legacyLook, , legacyLoaded] = useEncryptedSetting<string | null>('chatAvatar', null);
  const settings = resolveAssistantSettings(saved, legacyLook);
  const ready = loaded && legacyLoaded;
  const latest = useRef(settings);
  latest.current = settings;

  const save = useCallback(async (change: Partial<AssistantSettings>) => {
    if (!ready) throw new Error('The assistant’s settings aren’t loaded yet');
    const next = parseAssistantSettings({ ...latest.current, ...change });
    // A cleared name goes back to the default rather than failing the schema
    if (!next.name.trim()) next.name = DEFAULT_ASSISTANT_NAME;
    await persist(next as unknown as Record<string, unknown>);
  }, [ready, persist]);

  // The old look, moved in once (only when there is one and aiAssistant has none of its own)
  const migrated = useRef(false);
  useEffect(() => {
    if (!ready || migrated.current) return;
    migrated.current = true;
    const stored = parseAssistantSettings(saved);
    if (stored.look === undefined && legacyLook && legacyLook !== STANDARD_ORB) {
      void persist({ ...stored, look: orbLook(legacyLook).id } as unknown as Record<string, unknown>)
        .catch(err => console.warn('The chat’s look could not be moved into the assistant’s settings:', err instanceof Error ? err.message : err));
    }
  }, [ready, saved, legacyLook, persist]);

  return [settings, save, ready];
}

/**
 * Keeps the app-wide copy (stores/assistantStore.ts) in step with the sealed setting, for
 * everything outside React that needs it — the browser host (Standard or Extended), the header,
 * the nav. Mounted once while the journal is unlocked (App.tsx).
 */
export function useAssistantSettingsSync(): void {
  const [settings, , loaded] = useAssistantSettings();
  const setSettings = useAssistantStore(s => s.setSettings);
  const key = JSON.stringify(settings);
  useEffect(() => { setSettings(settings, loaded); }, [key, loaded, setSettings]); // eslint-disable-line react-hooks/exhaustive-deps
}
