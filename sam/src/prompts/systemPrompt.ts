/**
 * The system prompt, in two parts:
 *  - the stable part (cached by the provider between turns): the core identity
 *    (CompanionSystemPrompt.text's order), what the mode allows, the memory note and tools in
 *    Extended, and "What you know about {person}" (the user summary, which changes once a day);
 *  - the part for this turn: the last conversation (new conversations), this conversation's recap,
 *    what happened to the last proposals, the safety rules when the app asks for them, and the
 *    local time.
 */
import { USER_SUMMARY_SECTIONS, type AiUserSummary } from '@chronicles/shared';
import {
  EXPRESSIVE_DELIVERY_SECTION, IDENTITY_SECTION, OPENING_PARAGRAPHS, OWNER_RULES, OWNER_RULES_HEADING,
  PERSON_FALLBACK, VOICE_PROFILE_NAME, VOICE_SECTION, WHO_IS_WHO,
} from './coreTexts.js';
import {
  APPROVALS_HEADING, CONTEXT_HEADING, CONVERSATION_RECAP_HEADING, EXTENDED_NO_CHRONICLES_NOTE, LAST_CONVERSATION_LINE,
  LOCAL_TIME_HEADING, MEMORY_NOTE_INSTRUCTIONS, STANDARD_MODE_NOTE, TOOLS_DATA_NOTE, TOOLS_NOTE_CHRONICLES,
  TOOLS_NOTE_STORE, USER_SUMMARY_EMPTY, USER_SUMMARY_HEADING, USER_SUMMARY_SECTION_TITLES, chatNotesBlock,
} from './pipelineTexts.js';
import { AGE_RULES, EATING_SAFE_RULES, MEDICAL_RULES, SAFE_CONVERSATION_RULES } from '@chronicles/shared';
import { KEEP_GOING_LINE, LEAD_LINE, SPOKE_TODAY_LINE, TALKED_TODAY_LINE, TODAY_LINE, VOICE_REMINDER } from './respondTexts.js';
import {
  BACKSTORY, CHARACTER_PROFILE, conversationRules, EXAMPLES, LOOKUP_WITH_CHRONICLES, LOOKUP_WITHOUT_CHRONICLES, memorySection, NEVER_SAY_RULE,
  safetyAndGuardrails, TEXTUAL_STYLE, VOICE_AND_AUDIO,
} from './extendedPrompt.js';
import { fillNames } from '../util/text.js';
import { longDateTime } from '../util/time.js';

export interface Names {
  companion: string;
  person: string;
}

export function namesFor(companionName: string, personName?: string): Names {
  const person = personName?.trim();
  return { companion: companionName.trim() || 'Sam', person: person ? person : PERSON_FALLBACK };
}

/** Who is who, Identity, the voice, the opening paragraphs, the rules, Expressive delivery (Smith's CompanionSystemPrompt.text). */
export function coreIdentity(names: Names): string {
  const rules = [OWNER_RULES_HEADING, ...OWNER_RULES].join('\n');
  const sections = [
    WHO_IS_WHO,
    `## ${IDENTITY_SECTION.heading}\n${IDENTITY_SECTION.text}`,
    VOICE_SECTION,
    ...OPENING_PARAGRAPHS,
    rules,
    `## ${EXPRESSIVE_DELIVERY_SECTION.heading}\n${EXPRESSIVE_DELIVERY_SECTION.text}`,
  ];
  return sections.map(section => fillNames(section, names.companion, names.person)).join('\n\n');
}

/** The user summary's sections that have text, under their titles (for the Extended memory section). */
export function summarySections(summary: AiUserSummary | null): string {
  const sections = USER_SUMMARY_SECTIONS
    .map(section => ({ title: USER_SUMMARY_SECTION_TITLES[section], text: summary?.sections[section]?.trim() ?? '' }))
    .filter(section => section.text);
  return sections.length ? sections.map(section => `### ${section.title}\n${section.text}`).join('\n\n') : USER_SUMMARY_EMPTY;
}

/** "## What you know about {person}" with each section of the user summary that has text. */
export function userSummaryBlock(summary: AiUserSummary | null, names: Names): string {
  const heading = fillNames(USER_SUMMARY_HEADING, names.companion, names.person);
  const sections = USER_SUMMARY_SECTIONS
    .map(section => ({ title: USER_SUMMARY_SECTION_TITLES[section], text: summary?.sections[section]?.trim() ?? '' }))
    .filter(section => section.text);
  if (sections.length === 0) return `${heading}\n${USER_SUMMARY_EMPTY}`;
  return [heading, ...sections.map(section => `### ${section.title}\n${section.text}`)].join('\n\n');
}

export interface StablePromptOptions {
  names: Names;
  mode: 'standard' | 'extended';
  /** Extended: whether the Chronicles read tools are there. */
  chroniclesTools: boolean;
  summary: AiUserSummary | null;
  /** "Notes for the AI" (both modes), after the core identity and before the medical and age rules, as the chat placed them. */
  chatNotes?: string;
}

/** The part of the system prompt that stays the same from turn to turn (cached). */
export function stableSystemPrompt(options: StablePromptOptions): string {
  const { names } = options;
  const fill = (text: string) => fillNames(text, names.companion, names.person);
  const notes = chatNotesBlock(options.chatNotes ?? '');
  if (options.mode === 'standard') {
    // Chronicles' medical and age rules, in every chat as they always were (shared/src/ai/safety.ts)
    return [coreIdentity(names), NEVER_SAY_RULE, ...(notes ? [notes] : []), MEDICAL_RULES, AGE_RULES, fill(STANDARD_MODE_NOTE)].join('\n\n');
  }
  // Extended: the owner's character card (extendedPrompt.ts), in their order
  return [
    CHARACTER_PROFILE, BACKSTORY, TEXTUAL_STYLE, EXAMPLES, VOICE_AND_AUDIO,
    conversationRules(options.chroniclesTools ? LOOKUP_WITH_CHRONICLES : LOOKUP_WITHOUT_CHRONICLES),
    ...(notes ? [notes] : []),
    safetyAndGuardrails(MEDICAL_RULES, AGE_RULES),
    memorySection(summarySections(options.summary)),
  ].map(fill).join('\n\n');
}

export interface TurnPromptOptions {
  names: Names;
  now: Date;
  /** A new conversation: the previous one's recap and when it was. */
  lastConversation?: { recap: string; when: string } | null;
  /** This conversation's recap, when it has one. */
  conversationRecap?: string;
  /** What the person did with the last reply's proposals, one line each. */
  approvals?: string[];
  touchesRisk?: boolean;
  /** An eating concern was flagged in this conversation: the eating rules go on top of the safe rules. */
  eatingConcern?: boolean;
  /** Extended: the date line, the earlier-today line, and the last word of the turn with the voice reminder. */
  respond?: {
    /** The local date, said in full ("Saturday, December 19, 2026"). */
    today: string;
    /** A new conversation after one earlier today: with its recap, or without one yet. */
    talkedToday?: 'withRecap' | 'withoutRecap';
    /** The message gives little to go on (lead) or not (keep going). */
    lastWord: 'lead' | 'keepGoing';
  };
}

/** The part of the system prompt for this turn (after the cache breakpoint). */
export function turnSystemPrompt(options: TurnPromptOptions): string {
  const { names } = options;
  const fill = (text: string) => fillNames(text, names.companion, names.person);
  const parts: string[] = [];
  if (options.respond) parts.push(TODAY_LINE.replace('{today}', options.respond.today));
  if (options.lastConversation?.recap.trim()) {
    parts.push(LAST_CONVERSATION_LINE.replace('{when}', options.lastConversation.when).replace('{about}', options.lastConversation.recap.trim()));
  }
  if (options.respond?.talkedToday) parts.push(fill(options.respond.talkedToday === 'withRecap' ? TALKED_TODAY_LINE : SPOKE_TODAY_LINE));
  if (options.conversationRecap?.trim()) parts.push(`${CONVERSATION_RECAP_HEADING}\n${options.conversationRecap.trim()}`);
  if (options.approvals?.length) parts.push([fill(APPROVALS_HEADING), ...options.approvals.map(line => `- ${line}`)].join('\n'));
  if (options.touchesRisk) parts.push(SAFE_CONVERSATION_RULES);
  if (options.touchesRisk && options.eatingConcern) parts.push(EATING_SAFE_RULES);
  parts.push(`${fill(CONTEXT_HEADING)}\n\n${LOCAL_TIME_HEADING}\n${longDateTime(options.now)}`);
  // Last, nearest the reply: who leads this reply, then how to say it
  if (options.respond) {
    parts.push(fill(options.respond.lastWord === 'lead' ? LEAD_LINE : KEEP_GOING_LINE));
    parts.push(VOICE_REMINDER);
  }
  return parts.join('\n\n');
}

/** The voice's opening description, for the reminder (LinguisticPrompt.reminder: the written voice's first line that isn't a heading). */
export function voiceDescription(): string {
  return VOICE_SECTION.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? '';
}
