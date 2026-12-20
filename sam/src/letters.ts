/**
 * Letters (Extended) from the person's writers (characters), written as the Smith app writes them
 * (smith/Smith/Services/Companion/HenryWriter.swift; the texts in prompts/letterTexts.ts):
 *  - the request: the writer's standing instructions (HenryPrompt.system: their name, or the
 *    assistant's; who they are; tone, style and length; their rules, or the kind's built-in ones;
 *    samples) and the message (HenryPrompt.userMessage: the time where they are, what they're
 *    allergic to, what is known about them, their day when the writer draws on it, what they wrote);
 *  - never the same thing twice: this writer's recent letters (the last 50) are read here (LetterMemory.review):
 *    what is known about them that a letter already used is left out of the request, the details
 *    used are named as off limits, and how the recent letters began and ended goes with it;
 *  - every draft is checked (their name, a greeting, endearments, flattery, platitudes, more than
 *    one question, anything they're allergic to, a trivia opening, a broken rule of theirs, an
 *    off-limits detail) and written again, twice at most, with what went wrong named; the draft
 *    with least wrong with it is kept. Their name, a greeting and emoji are then taken out whatever else;
 *  - its short title, last (LetterTitles), unless the person gave one.
 * Smith's inputs here: "about them" is the user summary; "their day" is Chronicles' today, only when
 * the writer draws on it and the host gives Chronicles access; what they're allergic to is read from
 * the memories and the summary. The subjects they would rather not talk about (Settings, and those
 * they turned down in conversation) go with the request, never to be raised, and a summary sentence
 * naming one from Settings is left out. The rules check and the title are the light model's. Every
 * call is recorded with purpose "letter".
 */
import {
  AI_STORE_NOT_ENABLED, LETTER_KIND_PRESETS, USER_SUMMARY_SECTIONS, aboutThemFrom, aiLetterSchema, letterWriterSchema,
  type AiLetter, type AiLetterRow, type AiMemory, type AiUserSummary, type LetterWriter, type UserSummarySection,
} from '@chronicles/shared';
import type { ProviderInfo, SamHost, Stored } from './contract.js';
import {
  allergenWords, allergensIn, brokenRules, cleanTitle, letterFaults, mentionsAllergy, repeats, reviewLetters,
  triviaOpening, withoutEmoji, withoutGreeting, withoutName,
} from './letters/letterMemory.js';
import {
  LETTER_FALLBACK_TITLE, LETTER_RULES_CHECKER, LETTER_RULES_FORMAT, LETTER_RULES_SCHEMA, LETTER_TITLE_INSTRUCTIONS, NO_TRIVIA_RULE,
  TRIVIA_OPENING_REASON, letterRules, letterSystemPrompt, letterTitleMessage, letterUserMessage, offLimitsLine, ratherNotLetterLine,
  recentOpeningsLine, rewriteLine, rulesCheckMessage, signatureOf, LETTER_SAFE_RULES, LETTER_SAFE_RULES_HEADING,
} from './prompts/letterTexts.js';
import { USER_SUMMARY_SECTION_TITLES } from './prompts/pipelineTexts.js';
import { namesFor, ratherNotSubjects } from './prompts/systemPrompt.js';
import { AiHeldError, completeJson, completeText, RefusalError } from './providers/index.js';
import { AiStore } from './store/aiStore.js';
import { AI_ROUTES } from './store/routes.js';
import { alreadyNamed } from './summary/daily.js';
import { newId } from './util/ids.js';
import { cleanString } from './util/text.js';

/** Smith asks for 4,000 with medium effort; more here, since thinking shares the budget. */
const LETTER_MAX_TOKENS = 8_000;
const RULES_CHECK_MAX_TOKENS = 2_000;
/** Smith's 30, raised: thinking shares the budget. The answer is still cut to a few words. */
const TITLE_MAX_TOKENS = 1_000;
/** Rewrites after the first draft (HenryWriter). */
const MAX_REWRITES = 2;
/** This writer's most recent letters read for what was already said (the rest are older than any repetition that matters). */
const EARLIER_LETTERS_READ = 50;
/** Earlier letters whose opening and closing lines are named (HenryWriter's prefix(5)). */
const RECENT_LETTERS_NAMED = 5;
/** Something they're allergic to counts most when ranking drafts. */
const ALLERGEN_WEIGHT = 100;

/** The assistant itself, when no writer is given: Smith's first writer, a love letter with the kind's preset tone, signed with the assistant's name. */
export function assistantWriter(): LetterWriter {
  return {
    id: '00000000-0000-4000-8000-00000000f157',
    name: '', description: '', kind: 'love', ...LETTER_KIND_PRESETS.love,
    length: 'letter', samples: [], drawOnMyDay: false, rules: null,
  };
}

interface SummaryFact { section: UserSummarySection; text: string }

/** The user summary's sentences, by section, for the review (each sentence one "fact"). */
function summaryFacts(summary: AiUserSummary | null): SummaryFact[] {
  if (!summary) return [];
  return USER_SUMMARY_SECTIONS.flatMap(section => (summary.sections[section] ?? '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 0)
    .map(text => ({ section, text })));
}

/** What is known about them, without the sentences earlier letters already wrote about (null when nothing is left). */
function aboutThemText(facts: SummaryFact[], leftOut: Set<number>): string | null {
  const sections = USER_SUMMARY_SECTIONS.flatMap(section => {
    const kept = facts.flatMap((fact, index) => (fact.section === section && !leftOut.has(index) ? [fact.text] : []));
    return kept.length ? [`### ${USER_SUMMARY_SECTION_TITLES[section]}\n${kept.join(' ')}`] : [];
  });
  return sections.length ? sections.join('\n\n') : null;
}

/** "began \"…\", ended \"…\"" for one earlier letter. */
function openingAndClosing(body: string): string {
  const lines = body.split('\n').map(line => line.trim()).filter(line => line.length > 0);
  return `began "${(lines[0] ?? '').slice(0, 80)}", ended "${lines.slice(-2).join(' ').slice(0, 80)}"`;
}

/** Its first words after the greeting, for a letter without a title (LetterLibrary.title). */
export function fallbackTitle(body: string): string {
  const lines = body.split('\n').map(line => line.trim()).filter(line => line.length > 0);
  const first = lines[0];
  const isGreeting = first !== undefined && first.length <= 40 && (first.endsWith(',') || first.endsWith('—'));
  const words = (isGreeting ? lines.slice(1) : lines).join(' ').split(/\s+/).filter(Boolean).slice(0, 5).join(' ');
  return words ? `${words}…` : LETTER_FALLBACK_TITLE;
}

const letterTime = (letter: Stored<AiLetter>): string => letter.value.writtenAt ?? letter.createdAt;

/**
 * This writer's most recent letters (at most EARLIER_LETTERS_READ), newest first. The writer is
 * inside each sealed letter, so rows are opened newest first until that many are found: the
 * others are never opened. A letter that doesn't open is passed over.
 */
async function writersRecentLetters(store: AiStore, writerId: string | null): Promise<Stored<AiLetter>[]> {
  const rows = (await store.listAll<AiLetterRow>(AI_ROUTES.letters))
    .filter(row => !row.deletedAt && row.ciphertext)
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  const found: Stored<AiLetter>[] = [];
  for (const row of rows) {
    if (found.length >= EARLIER_LETTERS_READ) break;
    try {
      const value = aiLetterSchema.parse(await store.open('letters', row.id, row.version, row));
      if ((value.writerId ?? null) !== writerId) continue;
      found.push({ id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, value });
    } catch { /* a letter that doesn't open isn't read */ }
  }
  return found.sort((first, second) => letterTime(second).localeCompare(letterTime(first)));
}

/** The subjects they would rather not talk about: what they said in Settings, then what they turned down in conversation. */
async function ratherNotForLetters(host: SamHost, memories: Stored<AiMemory>[]): Promise<{ fromSettings: string[]; all: string[] }> {
  const answers = await host.aboutYou().catch(() => null);
  const fromSettings = answers ? aboutThemFrom(answers).ratherNotTalkAbout : [];
  const seen = new Set<string>();
  const all = [...fromSettings, ...ratherNotSubjects(memories)].filter(subject => {
    const key = subject.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { fromSettings, all };
}

export async function writeLetter(host: SamHost, request: { writer?: LetterWriter; prompt: string; title?: string; touchesRisk?: boolean }): Promise<Stored<AiLetter>> {
  const settings = await host.assistant();
  if (settings.mode !== 'extended') throw new Error(AI_STORE_NOT_ENABLED);
  const store = new AiStore(host);
  const info = await host.provider();
  const given = request.writer ? letterWriterSchema.parse(request.writer) : null;
  const writer = given ?? assistantWriter();
  const assistantName = namesFor(settings.name).companion;
  const theirs = request.prompt.trim();
  const theirName = await host.personName();

  // What is known about them, what they're allergic to and what they'd rather not talk about (a part that can't be read is left out)
  const summary = await store.userSummary().catch(() => null);
  const memories = await store.memories().then(read => read.memories, () => []);
  const ratherNot = await ratherNotForLetters(host, memories);
  const day = writer.drawOnMyDay && host.chronicles
    ? await host.chronicles.today().then(text => text.trim() || null, () => null)
    : null;

  // This writer's earlier letters, newest first
  const earlier = await writersRecentLetters(store, given ? given.id : null);
  // A sentence of the summary that names a subject they'd rather not talk about is left out
  const facts = summaryFacts(summary?.value ?? null)
    .filter(fact => !ratherNot.fromSettings.some(subject => alreadyNamed(fact.text, subject)));
  const review = reviewLetters({ letters: earlier.map(letter => letter.value.body), facts: facts.map(fact => fact.text), context: day, theirMessage: theirs });
  const seenAllergies = new Set<string>();
  const allergies = [
    ...memories.filter(memory => memory.value.state === 'current' && mentionsAllergy(memory.value.text)).map(memory => memory.value.text.trim()),
    ...facts.filter(fact => mentionsAllergy(fact.text)).map(fact => fact.text),
  ].filter(text => !seenAllergies.has(text.toLowerCase()) && (seenAllergies.add(text.toLowerCase()), true));
  // What they're allergic to is always sent, never left out as "already said"
  const leftOut = new Set([...review.usedFacts].filter(index => !mentionsAllergy(facts[index].text)));
  const aboutThem = aboutThemText(facts, leftOut);

  // A sign of risk in what they asked for (the app's screening, as Smith's letters): Smith's letter safe rules go last, headed as the safety rules
  const system = letterSystemPrompt(writer, assistantName) + (request.touchesRisk ? `\n\n${LETTER_SAFE_RULES_HEADING}\n${LETTER_SAFE_RULES}` : '');
  // Earlier letters are never shown whole: only how the recent ones opened and closed, so those vary
  const recent = earlier.slice(0, RECENT_LETTERS_NAMED).map(letter => openingAndClosing(letter.value.body));
  let ask = letterUserMessage({ theirMessage: theirs, dayContext: day, aboutThem, allergies, now: host.now() });
  if (review.offLimits.length) ask += offLimitsLine(review.offLimits);
  if (ratherNot.all.length) ask += ratherNotLetterLine(ratherNot.all);
  if (recent.length) ask += recentOpeningsLine(recent);

  const draft = async (extra: string): Promise<string> => {
    try {
      const { text } = await completeText(host, info, {
        model: info.model, system: [{ text: system }],
        messages: [{ role: 'user', content: [{ type: 'text', text: ask + extra }] }],
        tools: [], maxTokens: LETTER_MAX_TOKENS, effort: 'medium', aiUserId: info.aiUserId,
      }, { purpose: 'letter' });
      return text.trim();
    } catch (error) {
      // Asked for by the person: a declined letter counts, as a declined reply does
      if (error instanceof RefusalError) await host.reportRefusal();
      throw error;
    }
  };

  const rules = letterRules(writer);
  const allergens = allergenWords(allergies);
  const problems = async (text: string): Promise<{ why: string[]; weight: number }> => {
    const faults = letterFaults(text, theirName);
    // Never anything they're allergic to, not even in passing
    const allergic = allergensIn(text, allergens);
    if (allergic.length) faults.push(`mentioned ${allergic.join(', ')}, which they are allergic to`);
    if (rules.includes(NO_TRIVIA_RULE) && triviaOpening(text)) faults.push(TRIVIA_OPENING_REASON);
    faults.push(...await rulesBroken(host, info, text, rules));
    const slipped = repeats(text, review);
    if (slipped.length) faults.push(`mentioned ${slipped.join(', ')}, which earlier letters already covered`);
    return { why: faults, weight: faults.length + (allergic.length ? ALLERGEN_WEIGHT : 0) };
  };

  // Every draft is read, the last one too. If none comes out clean after two rewrites, the one with the least wrong with it is the letter.
  let text = await draft('');
  let found = await problems(text);
  let best = { text, weight: found.weight };
  for (let rewrites = 0; found.why.length > 0 && rewrites < MAX_REWRITES; rewrites++) {
    text = await draft(rewriteLine(found.why));
    found = await problems(text);
    if (found.weight < best.weight) best = { text, weight: found.weight };
  }
  // Whatever happened above: their name is never in it, it has no greeting, and no emoji
  const body = withoutEmoji(withoutGreeting(withoutName(best.text, theirName))).trim();
  if (!body) throw new Error('The letter came back empty.');

  const title = cleanString(request.title, 200) ?? await letterTitle(host, info, body) ?? fallbackTitle(body);
  const letter: AiLetter = {
    title,
    body,
    character: signatureOf(writer, assistantName).slice(0, 120),
    ...(given ? { writerId: given.id } : {}),
    ...(given?.wallpaper ? { wallpaper: given.wallpaper.slice(0, 500) } : {}),
    editedByPerson: false,
    writtenAt: host.now().toISOString(),
    ...(theirs ? { yourMessage: theirs.slice(0, 20_000) } : {}),
  };
  return store.putLetter(newId(), 1, letter);
}

/** Their rules, read against a draft by a second call (LetterRules) on the light model. A failed or unreadable check counts as nothing broken. */
async function rulesBroken(host: SamHost, info: ProviderInfo, letter: string, rules: string[]): Promise<string[]> {
  if (rules.length === 0) return [];
  try {
    const { json } = await completeJson(host, info, {
      model: info.lightModel, system: [{ text: `${LETTER_RULES_CHECKER}\n\n${LETTER_RULES_FORMAT}` }],
      messages: [{ role: 'user', content: [{ type: 'text', text: rulesCheckMessage(letter, rules) }] }],
      tools: [], maxTokens: RULES_CHECK_MAX_TOKENS, effort: 'low', jsonSchema: LETTER_RULES_SCHEMA, aiUserId: info.aiUserId,
    }, { purpose: 'letter' });
    return brokenRules(json, rules);
  } catch (error) {
    if (error instanceof AiHeldError) throw error;
    // A check Sam runs for itself: a declined one is never counted against them
    return [];
  }
}

/** Its short title, last (LetterTitles), on the light model; null when the answer is unusable or the call fails. */
async function letterTitle(host: SamHost, info: ProviderInfo, letter: string): Promise<string | null> {
  try {
    const { text } = await completeText(host, info, {
      model: info.lightModel, system: [{ text: LETTER_TITLE_INSTRUCTIONS }],
      messages: [{ role: 'user', content: [{ type: 'text', text: letterTitleMessage(letter) }] }],
      tools: [], maxTokens: TITLE_MAX_TOKENS, effort: 'low', aiUserId: info.aiUserId,
    }, { purpose: 'letter' });
    return cleanTitle(text);
  } catch (error) {
    if (error instanceof AiHeldError) throw error;
    return null;
  }
}
