import { describe, expect, it } from 'vitest';
import { voiceStyles } from '../index.js';
import { VOICE_SECTION } from '../prompts/coreTexts.js';
import { EXAMPLES, TEXTUAL_STYLE, VOICE_AND_AUDIO } from '../prompts/extendedPrompt.js';
import { VOICE_REMINDER } from '../prompts/respondTexts.js';
import { VOICE_LIBRARY } from '../prompts/voiceLibrary.js';
import { splitSharedInstruction, VOICE_CUES } from '../prompts/voiceStyles.js';
import { namesFor, stableSystemPrompt } from '../prompts/systemPrompt.js';
import { systemTextOf } from '../testing/fakeHost.js';
import { fillNames } from '../util/text.js';
import { lastReply, scenario } from './helpers.js';

async function promptFor(mode: 'standard' | 'extended', voiceStyle: string | undefined, spoken = false): Promise<string> {
  // A Standard turn sends Chronicles' own prompt: Sam's Standard prompt is read from the prompt function itself
  if (mode === 'standard') return stableSystemPrompt({ names: namesFor('Sam'), mode, chroniclesTools: false, summary: null, voice: { voiceStyle, spoken } });
  const test = scenario({ mode });
  if (voiceStyle !== undefined) test.host.settings.voiceStyle = voiceStyle;
  await test.turn({ message: 'Tell me what you think about the plan for the week ahead of us.', spoken });
  return systemTextOf(lastReply(test));
}

/** The owner's texts as sent: names filled in. */
const filled = (text: string): string => fillNames(text, 'Sam', 'the person');

const REFINED_STYLE = [
  '<textual_style>',
  'Write in the Refined voice.',
  '- Use the selected voice to articulate responses in its characteristic language.',
  '- The conversational engine and user context govern the conversational intent, meaning, emotional stance and intensity. The voice does not determine these.',
  '- Respect user language and address preferences.',
  '- Do not add humor, assumptions or advice solely to exhibit the voice.',
  '- Use natural register variation.',
  'Voice: Speak in polished conversational English with exact word choice, balanced clauses and natural understatement. Favor clarity and elegance without affected formality.',
  'Tone: Precision, elegance and syntactic symmetry.',
  'Structure: The examples illustrate syntax, vocabulary, cadence and articulation in context; do not reuse their phrases mechanically.',
  'Avoid: Avoid archaic vocabulary, theatrical Britishisms, corporate prose, excessive ornamentation and recurring mannerisms.',
  '</textual_style>',
].join('\n');

const REFINED_FIRST_EXAMPLE = '<examples>\n<example>\nContext: Acknowledge frustration without advice or interpretation.\n'
  + 'User: I spent three hours debugging this, and it was just a missing environment variable.\n'
  + 'Response: Three hours lost to a single missing variable. A particularly frustrating discovery after all that work.\n</example>';

const REFINED_REMINDER = 'Voice for this reply: stay in the Refined voice. Speak in polished conversational English with exact word choice, balanced clauses and natural understatement.';

describe('Voice styles (Smith\'s voice library)', () => {
  it('unset or Familiar Expressive: the owner\'s own text, exactly as before, in both modes', async () => {
    for (const voiceStyle of [undefined, 'familiar_expressive']) {
      const extended = await promptFor('extended', voiceStyle);
      expect(extended).toContain(filled(`${TEXTUAL_STYLE}\n\n${EXAMPLES}\n\n${VOICE_AND_AUDIO}`));
      expect(extended.endsWith(VOICE_REMINDER)).toBe(true);
      expect(extended).not.toContain('Write in the');
      const standard = await promptFor('standard', voiceStyle);
      expect(standard).toContain(filled(VOICE_SECTION));
      expect(standard).not.toContain('## Voice and style');
    }
    // An id the library doesn't know is the owner's text too
    expect(await promptFor('extended', 'no_such_voice')).toContain(TEXTUAL_STYLE);
  });

  it('"none" (No set voice): no style and no examples in Extended, no voice section in Standard, no reminder', async () => {
    const extended = await promptFor('extended', 'none');
    expect(extended).not.toContain('<textual_style>');
    expect(extended).not.toContain('<examples>');
    expect(extended).toContain(filled(VOICE_AND_AUDIO));
    expect(extended).not.toContain('Voice for this reply');
    const standard = await promptFor('standard', 'none');
    expect(standard).not.toContain('## Voice & Persona');
    expect(standard).not.toContain('## Voice and style');
    expect(standard).toContain('## Identity');
  });

  it('another voice: its style and examples in the owner\'s tags (Extended), its voice section (Standard), its reminder', async () => {
    const extended = await promptFor('extended', 'refined');
    expect(extended).toContain(`${REFINED_STYLE}\n\n${REFINED_FIRST_EXAMPLE}`);
    expect(extended.match(/<example>/g)).toHaveLength(5);
    expect(extended).not.toContain('Ooh, girl');
    expect(extended).not.toContain('Spoken:');
    expect(extended.endsWith(REFINED_REMINDER)).toBe(true);
    expect(extended.indexOf('</examples>')).toBeLessThan(extended.indexOf('<voice_and_audio>'));

    const standard = await promptFor('standard', 'refined');
    expect(standard).toContain('## Identity');
    expect(standard).toContain('## Voice and style\nWrite in the Refined voice.\n- Use the selected voice');
    expect(standard).toContain('Examples:\nContext: Acknowledge frustration without advice or interpretation.\nUser: I spent three hours');
    expect(standard).not.toContain(filled(VOICE_SECTION));
    expect(standard.indexOf('## Voice and style')).toBeLessThan(standard.indexOf('always takes the conversational lead'));
  });

  it('voiceStyles(): "No set voice", then the thirteen voices in order, with two samples each', () => {
    const options = voiceStyles('Nova');
    expect(options).toHaveLength(14);
    expect(options[0]).toEqual({ id: 'none', name: 'No set voice', description: 'Nova\'s own words, with no style applied.', samples: [], isDefault: false });
    expect(options.slice(1).map(option => option.name)).toEqual([
      'Plainspoken', 'Contemporary', 'Colloquial', 'Familiar Expressive', 'Refined', 'Reflective', 'Traditional', 'Wry',
      'Literary', 'Analytical', 'Kinetic', 'Inventive', 'Theatrical',
    ]);
    expect(options.filter(option => option.isDefault).map(option => option.id)).toEqual(['familiar_expressive']);
    expect(options.find(option => option.id === 'wry')?.description).toBe('Understatement, irony and linguistic incongruity');
    for (const option of options.slice(1)) expect(option.samples).toHaveLength(2);
  });

  it('splits the shared instruction as LinguisticPrompt does', () => {
    const { points, structure } = splitSharedInstruction(VOICE_LIBRARY.sharedInstruction);
    expect(points).toHaveLength(5);
    expect(points[1].endsWith('intensity. The voice does not determine these.')).toBe(true);
    expect(structure).toEqual(['The examples illustrate syntax, vocabulary, cadence and articulation in context; do not reuse their phrases mechanically.']);
  });
});

describe('Spoken replies (Smith\'s VoiceLines.cues)', () => {
  it('Extended: the cues go inside the owner\'s <voice_and_audio>, after their text; not when not spoken', async () => {
    const spoken = await promptFor('extended', undefined, true);
    expect(spoken).toContain(`without forcing them into every interaction.\n\n${VOICE_CUES}\n</voice_and_audio>`);
    expect(spoken).toContain(TEXTUAL_STYLE);
    expect(await promptFor('extended', undefined, false)).not.toContain(VOICE_CUES);
  });

  it('Standard: the cues straight after the voice; with no set voice, alone; not when not spoken', async () => {
    const spoken = await promptFor('standard', undefined, true);
    expect(spoken).toContain(`${filled(VOICE_SECTION)}\n\n${VOICE_CUES}`);
    const none = await promptFor('standard', 'none', true);
    expect(none).toContain(`## Identity`);
    expect(none).toContain(VOICE_CUES);
    expect(await promptFor('standard', undefined, false)).not.toContain(VOICE_CUES);
  });

  it('a library voice read aloud also says how it sounds (Spoken, Non-verbal), in both modes', async () => {
    for (const mode of ['standard', 'extended'] as const) {
      const prompt = await promptFor(mode, 'refined', true);
      expect(prompt).toContain('Spoken: Use measured, fluid cadence and selective clause-level emphasis.');
      expect(prompt).toContain('Non-verbal: When appropriate, use a restrained chuckle');
      expect(prompt).toContain(VOICE_CUES);
    }
  });

  it('the cues are Smith\'s, word for word', () => {
    expect(VOICE_CUES).toBe('Replies are shown and read aloud. For voice cues, put one asterisk on each side of a cue word such as laughs, warmly, or whispers. Ellipses pause and CAPITALS add emphasis. Emoji and markdown are silent.');
  });
});
