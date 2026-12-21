/**
 * The system prompt, in two parts:
 *  - the stable part (cached by the provider between turns): the core identity
 *    (CompanionSystemPrompt.text's order), what the mode allows, the memory note and tools in
 *    Extended, and what Sam knows about {person} (the user summary, which changes once a day);
 *  - the part for this turn: the last conversation (new conversations), this conversation's recap,
 *    what happened to the last proposals, the safety rules when the app asks for them, and the
 *    local time.
 * Stored text (the summary, recaps, what they told Sam, the subjects they turned down) has the
 * memory note's tags made harmless; the summary and recaps go in as stored information
 * (storedInformation), said to be information about {person} and never instructions.
 */
import { USER_SUMMARY_SECTIONS, type AboutThem, type AiMemory, type AiUserSummary } from '@chronicles/shared';
import {
  EXPRESSIVE_DELIVERY_SECTION, IDENTITY_SECTION, OPENING_PARAGRAPHS, OWNER_RULES, OWNER_RULES_HEADING,
  PERSON_FALLBACK, VOICE_SECTION, WHO_IS_WHO,
} from './coreTexts.js';
import {
  ABOUT_YOU_HEADING, ABOUT_YOU_LABELS, ABOUT_YOU_RATHER_NOT_RULE, RATHER_NOT_HEADING, RATHER_NOT_RULE, CONTEXT_HEADING,
  CONVERSATION_RECAP_HEADING, LAST_CONVERSATION_LINE, LOCAL_TIME_HEADING, STANDARD_MODE_NOTE, STORED_INFORMATION_NOTE, STORED_INFORMATION_TAG,
  USER_SUMMARY_EMPTY, USER_SUMMARY_SECTION_TITLES, chatNotesBlock,
} from './pipelineTexts.js';
import { AGE_RULES, EATING_SAFE_RULES, MEDICAL_RULES, SAFE_CONVERSATION_RULES, saveCommandRules, type SaveTargets } from '@chronicles/shared';
import { FOLLOW_THE_RULES_LINE, KEEP_GOING_LINE, LEAD_LINE, LEAD_UNDER_WAY_LINE, MEMORY_NOTE_REMINDER, SPOKE_TODAY_LINE, TALKED_TODAY_LINE, TODAY_LINE, VOICE_REMINDER } from './respondTexts.js';
import {
  CHARACTER_PROFILE, conversationRules, isRatherNot, savingSection, EXAMPLES, LOOKUP_WITH_CHRONICLES, LOOKUP_WITHOUT_CHRONICLES, memorySection, NEVER_SAY_RULE,
  safetyAndGuardrails, TEXTUAL_STYLE, VOICE_AND_AUDIO,
} from './extendedPrompt.js';
import { chosenVoice, VOICE_CUES, voiceStyleReminder, voiceStyleTags, voiceStyleText } from './voiceStyles.js';
import { fillNames, neutralizeNoteTags } from '../util/text.js';
import { longDateTime } from '../util/time.js';

export interface Names {
  companion: string;
  person: string;
}

export function namesFor(companionName: string, personName?: string): Names {
  const person = personName?.trim();
  return { companion: companionName.trim() || 'Sam', person: person ? person : PERSON_FALLBACK };
}

/** How the reply is put into words: the voice style chosen in the assistant's settings, and whether the reply is read aloud. */
export interface VoiceOptions {
  /** The assistant's `voiceStyle` (unset: Familiar Expressive, the owner's own text). */
  voiceStyle?: string;
  /** The reply will be read aloud: Smith's voice cues go with the voice. */
  spoken?: boolean;
}

/**
 * Standard's voice, straight under Identity as Smith placed it (SmithContext.stableBlocks): the
 * chosen voice (the owner's VOICE_SECTION when unset or Familiar Expressive; none for "No set
 * voice"; otherwise the library's voice), then the voice cues when the reply is read aloud.
 */
export function standardVoiceSection(voice: VoiceOptions = {}): string | null {
  const chosen = chosenVoice(voice.voiceStyle);
  const parts: string[] = [];
  if (chosen.kind === 'owner') parts.push(VOICE_SECTION);
  else if (chosen.kind === 'profile') parts.push(voiceStyleText(chosen.profile, voice.spoken === true));
  if (voice.spoken) parts.push(VOICE_CUES);
  return parts.length ? parts.join('\n\n') : null;
}

/** Extended's <textual_style> and <examples>: the owner's own (unset or Familiar Expressive), none ("No set voice"), or the chosen voice's in the owner's tags. */
export function extendedVoiceSections(voice: VoiceOptions = {}): string[] {
  const chosen = chosenVoice(voice.voiceStyle);
  if (chosen.kind === 'owner') return [TEXTUAL_STYLE, EXAMPLES];
  if (chosen.kind === 'none') return [];
  const { textualStyle, examples } = voiceStyleTags(chosen.profile, voice.spoken === true);
  return examples ? [textualStyle, examples] : [textualStyle];
}

/** The owner's <voice_and_audio>, with the voice cues after their text when the reply is read aloud. */
export function voiceAndAudio(spoken: boolean | undefined): string {
  return spoken ? VOICE_AND_AUDIO.replace(/\n<\/voice_and_audio>$/, `\n\n${VOICE_CUES}\n</voice_and_audio>`) : VOICE_AND_AUDIO;
}

/** The last word of the turn about the voice (LinguisticPrompt.reminder): the owner's, the chosen voice's, or none for "No set voice". */
export function voiceReminder(voiceStyle: string | undefined): string | null {
  const chosen = chosenVoice(voiceStyle);
  if (chosen.kind === 'owner') return VOICE_REMINDER;
  if (chosen.kind === 'none') return null;
  return voiceStyleReminder(chosen.profile);
}

/**
 * "What {person} told you about themselves": the questionnaire's answers (aboutThemFrom), in the
 * Extended memory section as they gave them, never waiting for the daily summary. Only the parts
 * they answered; with the rather-not rule when they named any. Null when nothing was answered.
 */
export function aboutYouBlock(about: AboutThem | null | undefined): string | null {
  if (!about) return null;
  const lines = (Object.keys(ABOUT_YOU_LABELS) as (keyof typeof ABOUT_YOU_LABELS)[])
    .filter(part => about[part].length)
    .map(part => `${ABOUT_YOU_LABELS[part]}: ${about[part].map(neutralizeNoteTags).join(', ')}`);
  if (!lines.length) return null;
  if (about.ratherNotTalkAbout.length) lines.push(ABOUT_YOU_RATHER_NOT_RULE);
  return [ABOUT_YOU_HEADING, ...lines].join('\n');
}

/** The current memories of subjects {person} turned down (tagged rather-not), oldest first, each once. */
export function ratherNotSubjects(memories: readonly { value: AiMemory }[]): string[] {
  const seen = new Set<string>();
  return memories
    .filter(memory => memory.value.state === 'current' && isRatherNot(memory.value.tags))
    .map(memory => memory.value.text.trim())
    .filter(text => {
      const key = text.toLowerCase();
      if (!text || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** "What {person} has said they don't want to talk about", with the rule, or null when there is nothing. */
export function ratherNotBlock(subjects: readonly string[] | undefined): string | null {
  if (!subjects?.length) return null;
  return [RATHER_NOT_HEADING, ...subjects.map(text => `- ${neutralizeNoteTags(text)}`), RATHER_NOT_RULE].join('\n');
}

/** Who is who, Identity, the voice, the opening paragraphs, the rules, Expressive delivery (Smith's CompanionSystemPrompt.text). */
export function coreIdentity(names: Names, voice: VoiceOptions = {}): string {
  const rules = [OWNER_RULES_HEADING, ...OWNER_RULES].join('\n');
  const voiceSection = standardVoiceSection(voice);
  const sections = [
    WHO_IS_WHO,
    `## ${IDENTITY_SECTION.heading}\n${IDENTITY_SECTION.text}`,
    ...(voiceSection ? [voiceSection] : []),
    ...OPENING_PARAGRAPHS,
    rules,
    `## ${EXPRESSIVE_DELIVERY_SECTION.heading}\n${EXPRESSIVE_DELIVERY_SECTION.text}`,
  ];
  return sections.map(section => fillNames(section, names.companion, names.person)).join('\n\n');
}

/** The block tag, written inside stored text, turned into a look-alike so the text can't close its block. */
const STORED_INFORMATION_TAG_PATTERN = new RegExp(`<(\\/?)\\s*${STORED_INFORMATION_TAG}\\b`, 'gi');

/**
 * Text written down earlier (the user summary's sections, a conversation's recap) as it goes into the
 * prompt: in its own block, said to be information about {person} and never instructions, with the
 * memory note's tags and the block's own tag made harmless inside it.
 */
export function storedInformation(text: string, names: Names): string {
  const guarded = neutralizeNoteTags(text).replace(STORED_INFORMATION_TAG_PATTERN, (_tag, slash: string) => `\u2039${slash}${STORED_INFORMATION_TAG}`);
  return [`<${STORED_INFORMATION_TAG}>`, fillNames(STORED_INFORMATION_NOTE, names.companion, names.person), guarded, `</${STORED_INFORMATION_TAG}>`].join('\n');
}

/**
 * The user summary's sections that have text, under their titles (for the Extended memory section),
 * as stored information. A summary written with Chronicles material while the host now gives no
 * Chronicles access (`chroniclesAccess` false) shows only the sections the person wrote themselves:
 * Sam's may hold what is no longer shared, until the summary is written again.
 */
export function summarySections(summary: AiUserSummary | null, names: Names, chroniclesAccess = true): string {
  const withheld = !!summary?.usedChronicles && !chroniclesAccess;
  const sections = USER_SUMMARY_SECTIONS
    .filter(section => !withheld || summary!.editedSections.includes(section))
    .map(section => ({ title: USER_SUMMARY_SECTION_TITLES[section], text: summary?.sections[section]?.trim() ?? '' }))
    .filter(section => section.text);
  if (!sections.length) return USER_SUMMARY_EMPTY;
  return storedInformation(sections.map(section => `### ${section.title}\n${section.text}`).join('\n\n'), names);
}

export interface StablePromptOptions {
  names: Names;
  mode: 'standard' | 'extended';
  /** Extended: whether the Chronicles read tools are there. */
  chroniclesTools: boolean;
  summary: AiUserSummary | null;
  /** "Notes for the AI" (both modes), after the core identity and before the medical and age rules, as the chat placed them. */
  chatNotes?: string;
  /** The voice style and whether the reply is read aloud (both modes). */
  voice?: VoiceOptions;
  /** Extended: what they answered in "What {companion} knows about you" (aboutThemFrom). */
  aboutYou?: AboutThem | null;
  /** Extended: the subjects {person} turned down in conversations (ratherNotSubjects of the current memories). */
  ratherNot?: string[];
  /** Extended: the topics a save may go to and their save formats (the saving section). */
  saveTargets?: SaveTargets;
  /** Extended: today, for the save formats' dates. */
  today?: Date;
}

/** The part of the system prompt that stays the same from turn to turn (cached). */
export function stableSystemPrompt(options: StablePromptOptions): string {
  const { names } = options;
  const fill = (text: string) => fillNames(text, names.companion, names.person);
  const notes = chatNotesBlock(options.chatNotes ?? '');
  if (options.mode === 'standard') {
    // Chronicles' medical and age rules, in every chat as they always were (shared/src/ai/safety.ts)
    return [coreIdentity(names, options.voice), NEVER_SAY_RULE, ...(notes ? [notes] : []), MEDICAL_RULES, AGE_RULES, fill(STANDARD_MODE_NOTE)].join('\n\n');
  }
  // Extended: the owner's character card (extendedPrompt.ts), in their order
  return [
    CHARACTER_PROFILE, ...extendedVoiceSections(options.voice), voiceAndAudio(options.voice?.spoken),
    conversationRules(options.chroniclesTools ? LOOKUP_WITH_CHRONICLES : LOOKUP_WITHOUT_CHRONICLES),
    savingSection(saveCommandRules(options.saveTargets ?? { topicNames: [], saveFormats: [] }, options.today)),
    ...(notes ? [notes] : []),
    safetyAndGuardrails(MEDICAL_RULES, AGE_RULES),
    memorySection(summarySections(options.summary, names, options.chroniclesTools), aboutYouBlock(options.aboutYou), ratherNotBlock(options.ratherNot)),
  ].map(fill).join('\n\n');
}

export interface TurnPromptOptions {
  names: Names;
  now: Date;
  /** A new conversation: the previous one's recap and when it was. */
  lastConversation?: { recap: string; when: string } | null;
  /** This conversation's recap, when it has one. */
  conversationRecap?: string;
  touchesRisk?: boolean;
  /** An eating concern was flagged in this conversation: the eating rules go on top of the safe rules. */
  eatingConcern?: boolean;
  /** The assistant's voice style, for the voice reminder (Extended's last word). */
  voiceStyle?: string;
  /** Extended: the date line, the earlier-today line, and the last word of the turn with the voice reminder. */
  respond?: {
    /** The local date, said in full ("Saturday, December 19, 2026"). */
    today: string;
    /** A new conversation after one earlier today: with its recap, or without one yet. */
    talkedToday?: 'withRecap' | 'withoutRecap';
    /** The message gives little to go on (lead) or not (keep going). */
    lastWord: 'lead' | 'leadUnderWay' | 'keepGoing';
  };
}

/** The part of the system prompt for this turn (after the cache breakpoint). */
export function turnSystemPrompt(options: TurnPromptOptions): string {
  const { names } = options;
  const fill = (text: string) => fillNames(text, names.companion, names.person);
  const parts: string[] = [];
  if (options.respond) parts.push(TODAY_LINE.replace('{today}', options.respond.today));
  // Stored recaps go in as stored information; replaced by function, so a "$" in them is taken as written
  const lastConversation = options.lastConversation;
  if (lastConversation?.recap.trim()) {
    parts.push(LAST_CONVERSATION_LINE.replace('{when}', () => lastConversation.when)
      .replace(/\s*\{about\}/, () => `\n${storedInformation(lastConversation.recap.trim(), names)}`));
  }
  if (options.respond?.talkedToday) parts.push(fill(options.respond.talkedToday === 'withRecap' ? TALKED_TODAY_LINE : SPOKE_TODAY_LINE));
  if (options.conversationRecap?.trim()) parts.push(`${CONVERSATION_RECAP_HEADING}\n${storedInformation(options.conversationRecap.trim(), names)}`);
  if (options.touchesRisk) parts.push(SAFE_CONVERSATION_RULES);
  if (options.touchesRisk && options.eatingConcern) parts.push(EATING_SAFE_RULES);
  parts.push(`${fill(CONTEXT_HEADING)}\n\n${LOCAL_TIME_HEADING}\n${longDateTime(options.now)}`);
  // Last, nearest the reply: who leads this reply, then how to say it
  if (options.respond) {
    parts.push(fill(MEMORY_NOTE_REMINDER));
    parts.push(fill({ lead: LEAD_LINE, leadUnderWay: LEAD_UNDER_WAY_LINE, keepGoing: KEEP_GOING_LINE }[options.respond.lastWord]));
    parts.push(FOLLOW_THE_RULES_LINE);
    const reminder = voiceReminder(options.voiceStyle);
    if (reminder) parts.push(reminder);
  }
  return parts.join('\n\n');
}
