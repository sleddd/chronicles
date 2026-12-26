import {
  LETTER_KIND_LABELS, LETTER_KIND_PRESETS, letterWriterSchema,
  type LetterKind, type LetterLength, type LetterWriter, type LetterWritersSetting,
} from '@chronicles/shared';

/*
 * The letter writers ("characters") as the Letters tab shows and changes them: pure helpers over
 * shared/src/ai/letters.ts, after Smith's HenryPersona / LetterKind (Persona/Henry.swift) and its
 * Letters screen. Kept in the sealed setting `aiLetterWriters` (hooks/useLetterWriters.ts).
 */

/** Each kind's built-in rules (Smith's LetterKind.builtInRules), shown while a writer's `rules` is null. */
const NO_TRIVIA_RULE = 'No fun facts, trivia, history or stories about other people. Never open with a date, a year, an event or what someone else once did or said.';
export const BUILT_IN_LETTER_RULES: Record<LetterKind, readonly string[]> = {
  love: [
    'Make it a love letter: romantic and tender, with longing in it: missing them, wanting to be near them, thinking of them while you\'re apart.',
    'Write about the two of you and how you feel about them. Never a summary of their day, their plans or their tasks; at most a passing line.',
    NO_TRIVIA_RULE,
  ],
  friend: [
    'Make it a letter from a close friend: warm, easy and affectionate, the way good friends write to each other. Never romantic: no longing, no love-letter words, nothing a partner would say.',
    'Write about your friendship and what you\'d want to share with them: something that made you think of them, a thought you\'ve been turning over, a small moment you\'d tell a friend. Never a summary of their day, their plans or their tasks; at most a passing line.',
    NO_TRIVIA_RULE,
  ],
  mentor: [
    'Make it a letter from a mentor: steady, warm and clear-eyed, someone further along who believes in them. Never romantic, never a lecture, never a list of what to do.',
    'Write about where they\'re headed and how they\'re going about it: a perspective, a question worth sitting with, something you\'ve learned that bears on where they are. Never a summary of their day, their plans or their tasks; at most a passing line.',
    NO_TRIVIA_RULE,
  ],
};

/** As many rules as the setting keeps, and each one's length (Smith's LetterRulesEditor) */
export const MAX_RULES = 30;
export const MAX_RULE_LENGTH = 300;
/** Every sample goes with each letter request: room for a few, not many (Smith's SettingsLettersCard) */
export const MAX_SAMPLES = 8;
export const MAX_SAMPLE_LENGTH = 6_000;
export const MAX_WRITERS = 30;

export const LENGTH_LABELS: Record<LetterLength, string> = { note: 'A note', letter: 'A letter', longLetter: 'A long letter' };

/** The rules a writer's letters follow: their own, or the kind's built-in ones. */
export const rulesOf = (writer: Pick<LetterWriter, 'rules' | 'kind'>): string[] => [...(writer.rules ?? BUILT_IN_LETTER_RULES[writer.kind])];

/** A new writer: Smith's new character, a romantic one until they choose otherwise. */
export function newWriter(id: string = crypto.randomUUID()): LetterWriter {
  return letterWriterSchema.parse({ id, name: 'New correspondent' });
}

/** The assistant itself as a writer would be (the contract's "no writer: the default kind"), for showing its tone. */
export const ASSISTANT_AS_WRITER: LetterWriter = letterWriterSchema.parse({ id: '00000000-0000-4000-8000-000000000000' });

/** Choosing a kind takes its ready-made setup: its tone and style, and its built-in rules (Smith's choose()). */
export function chooseKind(writer: LetterWriter, kind: LetterKind): LetterWriter {
  const preset = LETTER_KIND_PRESETS[kind];
  return { ...writer, kind, romance: preset.romance, poetry: preset.poetry, rules: null };
}

/** The first change to the rules turns the built-in ones into their own list. */
export function editRules(writer: LetterWriter, change: (rules: string[]) => string[]): LetterWriter {
  const rules = change(rulesOf(writer))
    .map(rule => rule.replace(/\s*\n\s*/g, ' ').trim().slice(0, MAX_RULE_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_RULES);
  return { ...writer, rules };
}

/** The name the letters are signed with: theirs, or the assistant's when left blank. */
export const writerName = (writer: Pick<LetterWriter, 'name'> | undefined, assistantName: string): string =>
  writer?.name.trim() || assistantName;

/** The high end of the tone slider: only a love letter grows romantic (Smith's warmestTone). */
export const warmestTone = (kind: LetterKind): string => (kind === 'love' ? 'Romantic' : 'Heartfelt');

/** "Romantic and poetic", "Playful and plain": the tone in words, from the two sliders (Smith's LetterPrompts.tone). */
export function toneWords(writer: Pick<LetterWriter, 'romance' | 'poetry' | 'kind'>): string {
  const warmth = writer.romance < 0.34 ? 'Playful' : writer.romance > 0.66 ? warmestTone(writer.kind) : 'Warm';
  const voice = writer.poetry < 0.34 ? 'plain' : writer.poetry > 0.66 ? 'poetic' : 'lyrical';
  return `${warmth} and ${voice}`;
}

export const kindLabel = (kind: LetterKind): string => LETTER_KIND_LABELS[kind];

/** Prompts to start a note from (Smith's LetterPrompts.all). */
export const LETTER_PROMPTS = [
  'Something I’m proud of lately is…',
  'I could use some encouragement about…',
  'Remind me what matters when…',
  'This week felt like…',
  'I’ve been thinking about…',
  'Tell me what you see in me when…',
  'Something small that made me smile was…',
  'I keep coming back to…',
] as const;

/** The note with a prompt: an empty note becomes one, a prompt becomes the next, and words already
 *  written are kept, the prompt going after them (Smith's LetterPrompts.next). */
export function nextPrompt(current: string, random: () => number = Math.random): string {
  const written = current.trim();
  const at = LETTER_PROMPTS.indexOf(written as typeof LETTER_PROMPTS[number]);
  if (at >= 0) return LETTER_PROMPTS[(at + 1) % LETTER_PROMPTS.length];
  const prompt = LETTER_PROMPTS[Math.floor(random() * LETTER_PROMPTS.length) % LETTER_PROMPTS.length];
  return written ? `${written}\n\n${prompt}` : prompt;
}

/** One writer changed, the others left as they are. */
export function replaceWriter(setting: LetterWritersSetting, id: string, change: (writer: LetterWriter) => LetterWriter): LetterWritersSetting {
  return { ...setting, writers: setting.writers.map(writer => (writer.id === id ? change(writer) : writer)) };
}
