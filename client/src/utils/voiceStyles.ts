import { FAMILIAR_EXPRESSIVE_ID, NO_VOICE_STYLE_ID, voiceStyles, type VoiceStyleOption } from '@chronicles/sam';

/*
 * The voice styles for "How {name} speaks" (Smith's SettingsVoiceStyleCard): Sam's library
 * (`voiceStyles()` from @chronicles/sam) — "No set voice" first, then each voice in its order, with
 * what it does and two sample replies. The chosen id is the assistant's `voiceStyle`; unset is
 * Familiar Expressive, the owner's own text.
 */

export type VoiceStyleChoice = VoiceStyleOption;
export const NO_VOICE_STYLE = NO_VOICE_STYLE_ID;
export const FAMILIAR_EXPRESSIVE = FAMILIAR_EXPRESSIVE_ID;

/** Every choice, "No set voice" first. */
export function voiceStyleChoices(assistantName: string): VoiceStyleChoice[] {
  return voiceStyles(assistantName);
}

/** The choice an assistant's `voiceStyle` stands for: unset (or one the library doesn't know) is the owner's own, Familiar Expressive. */
export function chosenVoiceStyle(voiceStyle: string | undefined, choices: VoiceStyleChoice[]): string {
  if (voiceStyle && choices.some(c => c.id === voiceStyle)) return voiceStyle;
  return choices.find(c => c.isDefault)?.id ?? FAMILIAR_EXPRESSIVE;
}
