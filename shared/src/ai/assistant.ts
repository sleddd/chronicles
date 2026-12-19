/**
 * The assistant's own settings: its name, look, voice and mode. Kept in Chronicles' sealed
 * settings (not an AI table), so they exist in Standard mode too and every app shows the same
 * assistant. Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';

/** The sealed setting key. */
export const ASSISTANT_SETTING_KEY = 'aiAssistant';

/**
 * Standard (the default): today's behaviour — no access to Chronicles, no memory, no AI tables.
 * Extended (the person's choice): memory, stored conversations, letters, the daily summary and
 * access to Chronicles (topics marked Don't share with AI stay hidden).
 */
export const ASSISTANT_MODES = ['standard', 'extended'] as const;
export type AssistantMode = typeof ASSISTANT_MODES[number];

export const DEFAULT_ASSISTANT_NAME = 'Sam';

export const assistantSettingsSchema = z.object({
  name: z.string().trim().min(1).max(40).default(DEFAULT_ASSISTANT_NAME),
  /** An orb look id (client/src/utils/orbAvatars.ts); none = the standard orb. */
  look: z.string().max(60).optional(),
  /** A voice id for the apps that speak. */
  voice: z.string().max(120).optional(),
  mode: z.enum(ASSISTANT_MODES).default('standard'),
  /** The linguistic voice style (a profile id from the style library); none = Familiar Expressive, the owner's own text. */
  voiceStyle: z.string().max(60).optional(),
  /** When Extended was last turned on. */
  extendedSince: z.string().datetime({ offset: true }).optional(),
});
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = { name: DEFAULT_ASSISTANT_NAME, mode: 'standard' };

/** Anything unreadable falls back to the defaults: Standard, named Sam. */
export function parseAssistantSettings(value: unknown): AssistantSettings {
  const parsed = assistantSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_ASSISTANT_SETTINGS };
}
