/**
 * How to respond, this turn, in the Extended prompt (the owner, 19 December 2026): what used to reach
 * Smith through the guidance step, in Sam's one prompt; there is no second call. The standing rules
 * are in the owner's character card (extendedPrompt.ts); these are the parts that change turn to turn.
 * The owner's wording from Smith's EngineTexts.swift (the version of 17 December), kept; each text
 * says where it came from and what changed (only where what it points at changed: there is no
 * guidance step or list of topics now, so "this guidance" / "these" point at what Sam knows).
 * "{companion}" is the assistant's name, "{person}" the person's.
 */

/** todayLine, in the part of the prompt for this turn. */
export const TODAY_LINE = 'Today is {today}. Every date here is counted from today: what a memory or a past conversation calls '
  + '"today" or "tonight" was that day, not today. Say when something happened the way it reads here (yesterday, 3 days ago), '
  + 'never as if it were today.';

/** talkedTodayLine: a new conversation, the last one earlier today with a recap. */
export const TALKED_TODAY_LINE = '{companion} and {person} already talked earlier today, so this carries on from that: not a first '
  + 'hello. Greet {person} as someone picking up where the two of you left off, with one thing from that conversation and '
  + '{companion}\'s own thought on it, or asking how things have gone since.';

/** spokeTodayLine: a new conversation, the last one earlier today without a recap yet. */
export const SPOKE_TODAY_LINE = '{companion} and {person} already talked earlier today, so this carries on from that: not a first '
  + 'hello. Ask how things have gone since, rather than starting over.';

/**
 * The last word of the turn when their message gives little to go on (fewer than 10 words, no question):
 * (Without the question it used to end on: the owner's rule is to avoid excessive questions, 19 December 2026.)
 * leadLine, with what it opens being "one thing from what you know about {person}" (there is no app-chosen
 * thing now), and leadOwnLine's "something of {companion}'s own" when nothing there fits.
 */
export const LEAD_LINE = 'For this reply: {person}\'s message gives little to go on, so {companion} leads. Answer what they said, '
  + 'then ask how they are, or open one thing from what you know about {person}, with '
  + '{companion}\'s own thought on it. If a subject is already under way between you, stay with that '
  + 'instead. Never a random topic out of nowhere or a list of things you could talk about, and do not just acknowledge them or tell them to go ahead. '
  + 'Don\'t repeat or rephrase what {person} said back to them.';

/**
 * The last word when their message gives little to go on but a conversation is already under way (the owner, 19 December 2026:
 * Sam asked "how's your evening going?" again after it had been answered, and greeted them afresh mid-conversation).
 */
export const LEAD_UNDER_WAY_LINE = 'For this reply: {person}\'s message is short, and the two of you are already talking. Stay with '
  + 'what you\'ve been talking about: answer what they said, then carry it forward with a thought of your own or something specific '
  + 'from this conversation. Don\'t greet them again or ask how they are, how their day or evening is going, or anything else they\'ve '
  + 'already answered or told you in this conversation. Don\'t repeat or rephrase what {person} said back to them.';

/**
 * keepGoingLine: the last word of every other turn. Like a text (the owner, 21 December 2026: replies had
 * grown into paragraphs): the initiative stays, in a line or two, and "Never close it off or just answer
 * and stop", which made every reply an answer plus more, is gone.
 */
export const KEEP_GOING_LINE = 'For this reply: take the initiative, the way you would in a text. React or answer in a line or two, '
  + 'then carry the conversation forward with one thing specific to {person}: a thought of your own, an observation, or a question, '
  + 'but at most one question and not every time. Never ask about something they\'ve already answered or told you in this conversation. '
  + 'Don\'t repeat or rephrase what {person} said back to them.';

/**
 * Right after the "For this reply" line (the owner, 21 December 2026): the guidance is followed within the
 * conversation rules, the style and tone and the instructions, never instead of them.
 */
export const FOLLOW_THE_RULES_LINE = 'In this reply, follow <conversation_rules>, your textual style and tone, and every instruction above. '
  + 'This guidance works within them, never around them.';

/** LinguisticPrompt.reminder, pointed at the owner's textual style: after the last word, the nearest reminder of how to say it. */
/**
 * Near the reply in every Extended turn: a prompt to consider the memory note, which models skipped when the
 * only word on it was deep in the stable prompt (the owner, 19 December 2026: considered, written when it applies, never forced).
 */
export const MEMORY_NOTE_REMINDER = 'Before you finish, consider whether {person} just told you anything worth remembering beyond this conversation, above all how they want you to be or not be '
  + '(what to call them, what never to say, what they want more or less of), or something lasting or significant about them or the people in their life. '
  + 'If so, add it (or update the memory it changes) in the memory note as <memory> describes, with "said" copied from their message. '
  + 'Most replies need none: leave the note\'s operations empty rather than keep anything passing or minor, and never make up a memory to fill it.';

export const VOICE_REMINDER = 'Voice for this reply: stay in your textual style. Speak in warm, rhythmic, everyday conversational English—like a sharp, grounded friend talking out loud.';

/** A message that gives little to go on: a few words, and not a question (Smith's ReplyGuidance.givesLittle). */
export function givesLittle(message: string): boolean {
  const words = message.trim().split(/\s+/).filter(Boolean).length;
  return words > 0 && words < 10 && !message.includes('?');
}
