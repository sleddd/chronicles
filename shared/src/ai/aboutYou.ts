/**
 * "What {assistant} knows about you": the Smith app's getting-set-up questionnaire, carried into
 * Chronicles (Smith's Identity/Questionnaire.swift, ported word for word): what interests them, what
 * they'd rather not talk about, what they like, what they dislike. Any question can be skipped. Kept
 * in a sealed setting; read by the assistant (Extended) as part of what it knows about them, and by
 * the daily summary for the background. Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';

/** The sealed setting key. */
export const ABOUT_YOU_SETTING_KEY = 'aiAboutYou';

export const QUESTION_IDS = ['subjects', 'avoidedSubjects', 'likes', 'dislikes'] as const;
export type QuestionId = typeof QUESTION_IDS[number];

export interface QuestionOption { id: string; label: string }
export interface Question {
  id: QuestionId;
  number: number;
  prompt: string;
  note: string;
  kind: 'multipleWithOwnWords' | 'freeText';
  placeholder: string;
  options: readonly QuestionOption[];
}

/** The subjects offered for both their interests and what they'd rather not talk about. */
export const SUBJECT_OPTIONS: readonly QuestionOption[] = [
  { id: 'science', label: 'Science' }, { id: 'technology', label: 'Technology' }, { id: 'history', label: 'History' },
  { id: 'philosophy', label: 'Philosophy' }, { id: 'literature', label: 'Literature' }, { id: 'music', label: 'Music' },
  { id: 'art_design', label: 'Art and design' }, { id: 'nature', label: 'Nature' }, { id: 'travel', label: 'Travel' },
  { id: 'psychology', label: 'Psychology' }, { id: 'politics_society', label: 'Politics and society' },
  { id: 'film_tv', label: 'Film and television' }, { id: 'sports', label: 'Sports' },
  { id: 'food_culture', label: 'Food and culture' }, { id: 'gaming', label: 'Gaming' }, { id: 'mathematics', label: 'Mathematics' },
  { id: 'business', label: 'Business' }, { id: 'spirituality', label: 'Spirituality' },
  { id: 'crafts_making', label: 'Crafts and making' }, { id: 'relationships', label: 'Personal relationships' },
];

export const QUESTIONS: readonly Question[] = [
  { id: 'subjects', number: 1, prompt: 'What are you interested in?', note: 'Select as many as you like, and add your own.',
    kind: 'multipleWithOwnWords', placeholder: 'Anything else, in your own words', options: SUBJECT_OPTIONS },
  { id: 'avoidedSubjects', number: 2, prompt: 'What would you rather not talk about?', note: 'Select any, and add your own.',
    kind: 'multipleWithOwnWords', placeholder: 'Anything else, in your own words', options: SUBJECT_OPTIONS },
  { id: 'likes', number: 3, prompt: 'What do you like?', note: 'Anything at all: foods, music, places, small things.',
    kind: 'freeText', placeholder: 'A few things you like', options: [] },
  { id: 'dislikes', number: 4, prompt: 'What do you dislike?', note: 'Anything at all.',
    kind: 'freeText', placeholder: 'A few things you dislike', options: [] },
];

/** What they answered: chosen option ids per question, and their own words. */
export const aboutYouAnswersSchema = z.object({
  selections: z.partialRecord(z.enum(QUESTION_IDS), z.array(z.string().max(60)).max(40)).default({}),
  freeText: z.partialRecord(z.enum(QUESTION_IDS), z.string().max(4_000)).default({}),
  updatedAt: z.string().datetime({ offset: true }).optional(),
});
export type AboutYouAnswers = z.infer<typeof aboutYouAnswersSchema>;

export function parseAboutYou(value: unknown): AboutYouAnswers {
  const parsed = aboutYouAnswersSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { selections: {}, freeText: {} };
}

/** What the assistant knows about them from it, as names and their own words (Smith's AboutThem). */
export interface AboutThem {
  interests: string[];
  ratherNotTalkAbout: string[];
  likes: string[];
  dislikes: string[];
}

export function isAboutThemEmpty(about: AboutThem): boolean {
  return !about.interests.length && !about.ratherNotTalkAbout.length && !about.likes.length && !about.dislikes.length;
}

// Smith's FreeTextItems: a list or sentences, each its own item; capped; repeats (ignoring case) dropped
const MAXIMUM_INTERESTS = 16;
const MAXIMUM_INTEREST_LENGTH = 80;
const TRIMMABLE = /^[\s.,;:!\-–—]+|[\s.,;:!\-–—]+$/g;

function cleaned(pieces: string[], maximumCount: number, maximumLength: number): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const piece of pieces) {
    let item = piece.replace(TRIMMABLE, '');
    if (item.toLowerCase().startsWith('and ')) item = item.slice(4).replace(TRIMMABLE, '');
    if (!item) continue;
    if (item.length > maximumLength) item = item.slice(0, maximumLength).replace(TRIMMABLE, '');
    if (seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    items.push(item);
    if (items.length >= maximumCount) break;
  }
  return items;
}

/** "Neuroscience. Star Trek, and building software." → each its own item; a subject's own "and" ("Art and design") stays whole. */
export function freeTextItems(text: string): string[] {
  const known = new Set(SUBJECT_OPTIONS.map(option => option.label.toLowerCase()));
  const pieces = text.split(/[,;\n.!?]/).flatMap(piece =>
    known.has(piece.trim().toLowerCase()) ? [piece] : piece.split(/&| and /i));
  return cleaned(pieces, MAXIMUM_INTERESTS, MAXIMUM_INTEREST_LENGTH);
}

function unique(items: string[]): string[] {
  const seen = new Set<string>();
  return items.filter(item => !seen.has(item.toLowerCase()) && (seen.add(item.toLowerCase()), true));
}

/** From their answers: the subjects picked (by name) and their own words; one also named as rather-not is left out of interests. */
export function aboutThemFrom(answers: AboutYouAnswers): AboutThem {
  const label = (id: string) => (SUBJECT_OPTIONS.find(option => option.id === id)?.label ?? id).toLowerCase();
  const subjects = (question: 'subjects' | 'avoidedSubjects') =>
    [...(answers.selections[question] ?? []).map(label), ...freeTextItems(answers.freeText[question] ?? '')];
  const ratherNot = unique(subjects('avoidedSubjects'));
  const interests = unique(subjects('subjects')).filter(interest => !ratherNot.some(avoided => avoided.toLowerCase() === interest.toLowerCase()));
  return {
    interests,
    ratherNotTalkAbout: ratherNot,
    likes: unique(freeTextItems(answers.freeText.likes ?? '')),
    dislikes: unique(freeTextItems(answers.freeText.dislikes ?? '')),
  };
}
