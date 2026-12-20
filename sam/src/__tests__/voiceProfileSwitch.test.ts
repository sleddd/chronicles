import { describe, expect, it } from 'vitest';
import { namesFor, stableSystemPrompt, voiceReminder } from '../prompts/systemPrompt.js';
import { VOICE_REMINDER } from '../prompts/respondTexts.js';
import { EXAMPLES, TEXTUAL_STYLE } from '../prompts/extendedPrompt.js';
import { VOICE_LIBRARY } from '../prompts/voiceLibrary.js';
import { FAMILIAR_EXPRESSIVE_ID, NO_VOICE_STYLE_ID } from '../prompts/voiceStyles.js';

/** The whole Extended prompt with the person's chosen voice profile. */
function extendedPromptWith(voiceStyle: string | undefined): string {
  return stableSystemPrompt({ names: namesFor('Sam'), mode: 'extended', chroniclesTools: true, summary: null, voice: { voiceStyle } });
}

/** What only the owner's Familiar Expressive style and examples say. */
const FAMILIAR_ONLY = ['Familiar Address', 'girl', 'SNEAKIEST bugs', 'bookshelf that hasn\'t been bought', 'two different animals'];

const otherProfiles = VOICE_LIBRARY.profiles.filter(profile => profile.id !== FAMILIAR_EXPRESSIVE_ID);

describe('the textual style and examples follow the voice profile the person chose', () => {
  it('Familiar Expressive (and no choice yet) sends the owner\'s own style and examples', () => {
    for (const voiceStyle of [undefined, FAMILIAR_EXPRESSIVE_ID]) {
      const prompt = extendedPromptWith(voiceStyle);
      expect(prompt).toContain(TEXTUAL_STYLE);
      expect(prompt).toContain(EXAMPLES);
      expect(voiceReminder(voiceStyle)).toBe(VOICE_REMINDER);
    }
  });

  it.each(otherProfiles.map(profile => [profile.name, profile.id]))('%s sends its own style and examples, and none of Familiar Expressive\'s', (_name, profileId) => {
    const prompt = extendedPromptWith(profileId);
    expect(prompt).not.toContain(TEXTUAL_STYLE);
    expect(prompt).not.toContain(EXAMPLES);
    for (const phrase of FAMILIAR_ONLY) expect(prompt).not.toContain(phrase);
    expect(prompt).toContain('<textual_style>');
    // The reminder at the end of each reply is the chosen voice's too
    expect(voiceReminder(profileId)).not.toBe(VOICE_REMINDER);
    expect(voiceReminder(profileId)).not.toContain('sharp, grounded friend');
  });

  it('"No set voice" sends no style and no examples', () => {
    const prompt = extendedPromptWith(NO_VOICE_STYLE_ID);
    expect(prompt).not.toContain('<textual_style>');
    expect(prompt).not.toContain('<examples>');
    for (const phrase of FAMILIAR_ONLY) expect(prompt).not.toContain(phrase);
    expect(voiceReminder(NO_VOICE_STYLE_ID)).toBeNull();
  });
});
