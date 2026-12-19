/*
 * Saving the sealed In-App AI config (`aiConfig`). Settings → In-App AI and the assistant's page
 * (the chat switch, "Notes for the AI") both save through here, so a save always does the same
 * three things: seal it with the account key, store it (rollback-guarded), and make it the copy in
 * memory every AI feature reads.
 */
import { chooseAiHere, encryptAiConfig, getAiConfigValue, setAiConfig, type AiConfig } from './aiAssistant.js';
import { settings as settingsApi } from './api.js';
import { trackGuardedSave } from './settingCipher.js';

type EncryptBytes = Parameters<typeof encryptAiConfig>[1];

/**
 * Seal and save the whole config. `byHand`: saving is the choice made in this browser — AI on
 * here with its switch on, off with it off (deviceConsent.ts). Not for the form's own fills.
 */
export async function saveAiConfig(next: AiConfig, encryptBytes: EncryptBytes, byHand = true): Promise<void> {
  const encrypted = await encryptAiConfig(next, encryptBytes);
  await trackGuardedSave('aiConfig', () => settingsApi.upsert('aiConfig', encrypted));
  setAiConfig(next, encrypted);
  if (byHand) chooseAiHere(next.enabled);
}

/**
 * Change some fields of the config as it stands in memory now — not a copy a page took earlier,
 * which would put back whatever was changed elsewhere meanwhile. Refused while there is none.
 */
export async function saveAiConfigChange(change: Partial<AiConfig>, encryptBytes: EncryptBytes): Promise<AiConfig> {
  const now = getAiConfigValue();
  if (!now) throw new Error('In-App AI isn’t set up yet');
  const next = { ...now, ...change };
  await saveAiConfig(next, encryptBytes);
  return next;
}
