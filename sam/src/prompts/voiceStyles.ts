/**
 * Voice styles: the Smith app's linguistic voice library (thirteen voices that differ in how they
 * put things into words, never in what Sam judges, feels or values), ported from Smith:
 *  - the data, word for word: voiceLibrary.ts (generated from linguistic_personality_library.json);
 *  - the types: SmithCore/Linguistic/LinguisticLibrary.swift;
 *  - the renderer and the reminder: SmithCore/Linguistic/LinguisticPrompt.swift;
 *  - what a reply read aloud is told about the voice: SmithCore/Persona/VoiceLines.swift.
 *
 * Which voice, from the assistant's settings (`voiceStyle`, read on every call):
 *  - unset, or Familiar Expressive: the owner's own text, exactly as before (Extended: their
 *    <textual_style> and <examples> in extendedPrompt.ts; Standard: VOICE_SECTION in coreTexts.ts);
 *  - "none" (Smith's "No set voice"): no voice section at all;
 *  - any other voice: that voice, rendered as LinguisticPrompt renders it.
 * An id the library doesn't know is treated as unset (the owner's text).
 */
import { VOICE_LIBRARY } from './voiceLibrary.js';

// ---------------------------------------------------------------------------------------------
// The library (LinguisticLibrary.swift)
// ---------------------------------------------------------------------------------------------

export interface VoiceScenario {
  id: string;
  /** What the person says. */
  user: string;
  /** What the reply is doing (the conversational intent), so the example shows articulation, not a behaviour to copy. */
  intent: string;
}

export interface VoiceExample { scenarioId: string; response: string }

export interface VoiceProfile {
  id: string;
  name: string;
  order: number;
  /** The voice's primary linguistic mechanism, in a phrase. */
  mechanism: string;
  verbal: {
    /** One or two sentences on the voice's characteristic use of language. */
    anchor: string;
    /** What keeps the voice from turning into a caricature of itself. */
    constraints: string;
    examples: VoiceExample[];
  };
  vocal: { guidance: string };
  nonverbal: { guidance: string };
  /** The voice written out in full by the owner: sent as it is, in place of the block built from the parts above. */
  prompt?: string;
}

export interface VoiceLibrary {
  schemaVersion: number;
  libraryVersion: string;
  locale: string;
  /** The instruction shared by every voice: what the voice governs, and what it doesn't. */
  sharedInstruction: string;
  /** The situations every voice's examples answer, stored once. */
  sharedScenarios: VoiceScenario[];
  profiles: VoiceProfile[];
}

/** The owner's own voice: the default, and the one whose text is the owner's (never the library's). */
export const FAMILIAR_EXPRESSIVE_ID = 'familiar_expressive';
/** Smith's "No set voice": the assistant's own words, with no style applied. */
export const NO_VOICE_STYLE_ID = 'none';

/** The situations each voice's samples answer in the picker (SettingsVoiceStyleCard.sampleScenarioIDs). */
const SAMPLE_SCENARIO_IDS = ['frustration', 'amusement'];

/** One choice in the app's picker. */
export interface VoiceStyleOption {
  /** What goes in the assistant's settings (`voiceStyle`). */
  id: string;
  name: string;
  /** The voice's mechanism, in a phrase (Smith shows it under the name). */
  description: string;
  /** Two of its replies to the same situations, so the voices can be read side by side (none for "No set voice"). */
  samples: string[];
  /** Familiar Expressive: what an unset `voiceStyle` means. */
  isDefault: boolean;
}

/** "No set voice", as Smith worded it ("{companion}" is the assistant's name). */
export const NO_VOICE_STYLE_OPTION = { id: NO_VOICE_STYLE_ID, name: 'No set voice', description: "{companion}'s own words, with no style applied." } as const;

const orderedProfiles = (): VoiceProfile[] => [...VOICE_LIBRARY.profiles].sort((first, second) => first.order - second.order);

/**
 * The picker's choices: "No set voice" first, as in Smith, then the thirteen voices in the
 * library's order. `companionName` fills "No set voice"'s description.
 */
export function voiceStyles(companionName = 'Sam'): VoiceStyleOption[] {
  return [
    { ...NO_VOICE_STYLE_OPTION, description: NO_VOICE_STYLE_OPTION.description.replace('{companion}', companionName), samples: [], isDefault: false },
    ...orderedProfiles().map(profile => ({
      id: profile.id,
      name: profile.name,
      description: profile.mechanism,
      samples: SAMPLE_SCENARIO_IDS.flatMap(scenarioId => profile.verbal.examples.filter(example => example.scenarioId === scenarioId).map(example => example.response)),
      isDefault: profile.id === FAMILIAR_EXPRESSIVE_ID,
    })),
  ];
}

export function voiceProfile(id: string | null | undefined): VoiceProfile | undefined {
  return id ? VOICE_LIBRARY.profiles.find(profile => profile.id === id) : undefined;
}

/** What the setting means for the prompt. */
export type ChosenVoice =
  /** Unset, Familiar Expressive, or an id the library doesn't know: the owner's own text. */
  | { kind: 'owner' }
  | { kind: 'none' }
  | { kind: 'profile'; profile: VoiceProfile };

export function chosenVoice(voiceStyle: string | null | undefined): ChosenVoice {
  const id = voiceStyle?.trim();
  if (!id || id === FAMILIAR_EXPRESSIVE_ID) return { kind: 'owner' };
  if (id === NO_VOICE_STYLE_ID) return { kind: 'none' };
  const profile = voiceProfile(id);
  return profile ? { kind: 'profile', profile } : { kind: 'owner' };
}

// ---------------------------------------------------------------------------------------------
// The renderer (LinguisticPrompt.swift)
// ---------------------------------------------------------------------------------------------

const HEADING = '## Voice and style';
const EXAMPLES_HEADING = 'Examples:';

/** The shared instruction as points, and the sentences about the examples (its Structure); "The voice does not…" stays with the sentence before it. */
export function splitSharedInstruction(instruction: string): { points: string[]; structure: string[] } {
  const sentences = instruction.split('. ').map(sentence => (sentence.endsWith('.') ? sentence : `${sentence}.`));
  const points: string[] = [];
  const structure: string[] = [];
  for (const sentence of sentences) {
    if (sentence.toLowerCase().includes('the examples')) { structure.push(sentence); continue; }
    if (sentence.startsWith('The voice does not') && points.length) { points.push(`${points.pop()} ${sentence}`); continue; }
    points.push(sentence);
  }
  return { points, structure };
}

/** The voice's lines without its heading or examples: who to write like, the shared points, Voice, Tone, Structure, Avoid, and when spoken how it sounds. */
function styleLines(profile: VoiceProfile, spoken: boolean, library: VoiceLibrary = VOICE_LIBRARY): string[] {
  const { points, structure } = splitSharedInstruction(library.sharedInstruction);
  const lines = [`Write in the ${profile.name} voice.`, ...points.map(point => `- ${point}`)];
  lines.push(`Voice: ${profile.verbal.anchor}`);
  lines.push(`Tone: ${profile.mechanism}.`);
  if (structure.length) lines.push(`Structure: ${structure.join(' ')}`);
  lines.push(`Avoid: ${profile.verbal.constraints}`);
  if (spoken) {
    lines.push(`Spoken: ${profile.vocal.guidance}`);
    lines.push(`Non-verbal: ${profile.nonverbal.guidance}`);
  }
  return lines;
}

/** One example with its situation; an example whose situation isn't in the library is left out. */
function renderedExamples(profile: VoiceProfile, library: VoiceLibrary = VOICE_LIBRARY): string[] {
  return profile.verbal.examples.flatMap(example => {
    const scenario = library.sharedScenarios.find(candidate => candidate.id === example.scenarioId);
    return scenario ? [`Context: ${scenario.intent}\nUser: ${scenario.user}\nResponse: ${example.response}`] : [];
  });
}

/** LinguisticPrompt.text: the voice as one block (Standard's voice section). A voice the owner wrote out in full goes as written. */
export function voiceStyleText(profile: VoiceProfile, spoken: boolean): string {
  const written = profile.prompt?.trim();
  if (written) return written;
  const lines = [HEADING, ...styleLines(profile, spoken)];
  const examples = renderedExamples(profile);
  if (examples.length) lines.push(`${EXAMPLES_HEADING}\n${examples.join('\n\n')}`);
  return lines.join('\n');
}

/** The same voice in the owner's tags (Extended): its style in <textual_style>, its examples in <examples>, one <example> each. */
export function voiceStyleTags(profile: VoiceProfile, spoken: boolean): { textualStyle: string; examples: string | null } {
  const textualStyle = `<textual_style>\n${styleLines(profile, spoken).join('\n')}\n</textual_style>`;
  const examples = renderedExamples(profile);
  return {
    textualStyle,
    examples: examples.length ? `<examples>\n${examples.map(example => `<example>\n${example}\n</example>`).join('\n')}\n</examples>` : null,
  };
}

/** LinguisticPrompt.reminder: the voice in a line, last in the turn (the written voice's opening description, else its anchor's first sentence). */
export function voiceStyleReminder(profile: VoiceProfile): string {
  const written = profile.prompt?.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#'));
  const first = profile.verbal.anchor.split('. ')[0];
  const description = written ?? (first ? (first.endsWith('.') ? first : `${first}.`) : '');
  return `Voice for this reply: stay in the ${profile.name} voice. ${description}`;
}

// ---------------------------------------------------------------------------------------------
// Replies read aloud (VoiceLines.swift)
// ---------------------------------------------------------------------------------------------

/**
 * VoiceLines.cues, verbatim: for a reply read aloud by a voice that performs cues. Smith sent
 * VoiceLines.plainSpeech instead for a voice that performs none (Apple's voices, ElevenLabs' v2
 * models); a turn here says only that it is spoken, so it is always the cues.
 */
export const VOICE_CUES = 'Replies are shown and read aloud. For voice cues, put one asterisk on each side of a cue word such as laughs, warmly, or whispers. Ellipses pause and CAPITALS add emphasis. Emoji and markdown are silent.';
/** VoiceLines.plainSpeech, verbatim (not sent: see VOICE_CUES). */
export const VOICE_PLAIN_SPEECH = 'Replies appear on screen and are read aloud. Emoji, markdown, and asterisk cues are silent.';
