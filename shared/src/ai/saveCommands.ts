/**
 * Saving to Chronicles, shared by both modes of the assistant (the owner, 19 December 2026): the
 * model suggests a save as Chronicles' own command (`/save <Topic> <text>`) and the person sends it;
 * `/log` turns what they describe into commands for a review list; nothing is saved by the model.
 * The words are Chronicles' original assistant prompt's (client/src/utils/chatSave.ts
 * chatSystemPrompt and LOG_RULES), kept exactly; Standard sends that prompt as it is. Extended gets
 * this block, without the two lines that aren't true there (its chats are kept, and it can read the
 * entries it is given access to). Plan: docs/SAM_HARNESS_PLAN.md.
 */

export const SAVE_LOG_RULES = [
  'When a message starts with /log, the user is describing things to record. Reply with only the commands, one a line, each in backticks, and nothing else:',
  '- `/save <Topic> <text>` for each thing to keep, shaped like that topic (a symptom, a meal, exercise, a note).',
  '- `/took <medication name>` for a medication they took.',
  '- `/slept <hours>` for how long they slept, as a number of hours.',
  'Make one command per thing. Leave out anything they didn’t say. Never invent a time, dose or severity.',
].join('\n');

/** The topics to save to (shared with AI) and, for topics with fields, how to word a save (the app's chatSaveFormats). */
export interface SaveTargets {
  topicNames: string[];
  saveFormats: string[];
}

function ymdOf(today: Date): string {
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

/** The save instructions for Extended, in the original prompt's words and order. */
export function saveCommandRules(targets: SaveTargets, today = new Date()): string {
  return [
    'When the user shares or arrives at something worth keeping (a decision, plan, idea, reflection, health note, list, quote), suggest saving it.',
    'To suggest a save, write the exact command on its own line in backticks, like `/save Journal Text to keep`, using the topic that fits best.',
    targets.topicNames.length
      ? `The user's topics are: ${targets.topicNames.join(', ')}. Only use one of these names after /save.`
      : 'Use the topic "Journal" after /save.',
    'Keep every save short and shaped like the topic: a name is a few words, never a sentence; notes are one short sentence at most. Never paste the conversation or a summary paragraph into a save.',
    ...(targets.saveFormats.length ? [
      `These topics have fields. Word a save for them exactly in this shape — the first part, then " | key: value" parts, leaving out any you don't know. Dates are YYYY-MM-DD (today is ${ymdOf(today)}), times HH:MM:`,
      ...targets.saveFormats,
    ] : []),
    'For any other topic, the saved text is one or two short sentences that make sense later without this conversation.',
    SAVE_LOG_RULES,
    'You cannot save anything yourself — only the user can, by sending the /save command.',
  ].join('\n');
}
