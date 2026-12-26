/**
 * The assistant's spoken voice in Chronicles (the Smith app's speech settings, carried over):
 * ElevenLabs with the person's own key, or the browser's built-in voices. A sealed setting.
 * Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';

export const VOICE_SETTING_KEY = 'aiVoice';

export const voiceSettingSchema = z.object({
  /** Replies are read aloud as they arrive. */
  voiceOn: z.boolean().default(false),
  /** ElevenLabs, with the person's own key; otherwise the browser's built-in voices. */
  elevenLabsKey: z.string().max(200).optional(),
  /** ElevenLabs voice ids: the assistant's, and the letters'. */
  assistantVoiceId: z.string().max(100).optional(),
  lettersVoiceId: z.string().max(100).optional(),
  /** ElevenLabs model id (Smith's choices). */
  model: z.string().max(100).optional(),
  /** Smith's "Expression" setting (how strongly voice cues are performed). */
  expression: z.string().max(40).optional(),
  /** A browser voice (by name) when ElevenLabs isn't used. */
  browserVoice: z.string().max(200).optional(),
  /** Replies to typed messages are read aloud too (unset = yes). Off: only a message that was spoken gets a spoken reply. */
  speakTyped: z.boolean().optional(),
  /** How fast the voice speaks, 1 = its own pace (unset = 1). */
  speed: z.number().min(0.7).max(1.2).optional(),
});

/** The slowest and fastest the voice is offered at (ElevenLabs takes 0.7 to 1.2). */
export const VOICE_SPEED_MIN = 0.7;
export const VOICE_SPEED_MAX = 1.2;
export type VoiceSetting = z.infer<typeof voiceSettingSchema>;

export function parseVoiceSetting(value: unknown): VoiceSetting {
  const parsed = voiceSettingSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { voiceOn: false };
}
