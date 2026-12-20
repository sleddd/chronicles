/**
 * What earlier letters have already said, so a new letter never says it again, and what a letter
 * must never have, checked on the device before a draft is kept. Ported from Smith:
 *  - LetterMemory (details, review, repeats): smith/Packages/SmithCore/Sources/SmithCore/Persona/LetterMemory.swift
 *  - Faults, the closing, their name, the greeting, emoji: Persona/LetterFaults.swift
 *  - triviaOpening and the rules check's answer: Persona/LetterRules.swift
 *  - Allergens: Persona/LetterAllergens.swift
 *  - The title's clean-up: Persona/LetterLibrary.swift (LetterTitles.clean)
 *
 * Letters tend to circle the same few details when every request carries the same list of facts
 * and earlier letters are shown only in part. This works out which specific details the letters
 * have already used, so that facts already written about are left out of the next request, those
 * details are named to the model as off limits, and a new letter that brings one back anyway is
 * caught and written again.
 */
import { firstJsonObject } from '../util/text.js';
import { LETTER_TITLE_MAX_LENGTH } from '../prompts/letterTexts.js';

// ---------------------------------------------------------------------------------------------
// Details and the review of earlier letters
// ---------------------------------------------------------------------------------------------

/** Curly apostrophes made straight, so one pattern reads both. */
export function straightApostrophes(text: string): string {
  return text.replace(/[’‘]/g, '\'');
}

const CONTRACTION_ENDINGS = ['n\'t', '\'re', '\'ve', '\'ll', '\'d', '\'s', '\'m'];

/** "didn't" → "did", "they're" → "they", "garden's" → "garden": the word a contraction or possessive is built on. */
export function withoutContraction(raw: string): string {
  let word = raw.replace(/^'+|'+$/g, '');
  for (const ending of CONTRACTION_ENDINGS) {
    if (word.endsWith(ending)) {
      word = word.slice(0, word.length - ending.length);
      break;
    }
  }
  return word.split('\'').join('');
}

export function stem(word: string): string {
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('sses')) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is') && word.length > 4) return word.slice(0, -1);
  return word;
}

/** The specific words of a text ("chocolate", "glass", "garden"), keyed by a simple stem to the first form seen. */
export function details(text: string): Map<string, string> {
  const detailsByStem = new Map<string, string>();
  const lower = straightApostrophes(text.toLowerCase());
  for (const raw of lower.split(/[^\p{L}']+/u)) {
    if (!raw) continue;
    const word = withoutContraction(raw);
    if (word.length < 4 || GENERIC.has(word)) continue;
    const wordStem = stem(word);
    if (wordStem.length < 3 || GENERIC.has(wordStem)) continue;
    if (!detailsByStem.has(wordStem)) detailsByStem.set(wordStem, word);
  }
  return detailsByStem;
}

export interface LetterReview {
  /** Facts (by index in the list given) that earlier letters have already written about. */
  usedFacts: Set<number>;
  /** Details never to bring up again, as they were written (most telling first). */
  offLimits: string[];
  /** The same, as stems, for checking a new letter. */
  offLimitStems: Set<string>;
}

/** Kept to a size that reads as a list, not a wall. */
const MAX_OFF_LIMITS = 40;

/**
 * Reads every earlier letter.
 * - A fact counts as written about when a letter used one of its longer words or two of its words.
 * - Off limits: every detail of what is known about them (facts, the day) that a letter has used,
 *   and any other detail that has come up in two letters or more.
 * - What they wrote today is never off limits: a reply should answer it.
 */
export function reviewLetters(options: { letters: string[]; facts: string[]; context?: string | null; theirMessage?: string | null }): LetterReview {
  // The closing ("Yours," and the name signed) is on every letter: never a detail
  const perLetter = options.letters.map(letter => details(splitClosing(letter).body));
  const seen = new Map<string, number>();
  const surface = new Map<string, string>();
  for (const letterDetails of perLetter) {
    for (const [wordStem, written] of letterDetails) {
      seen.set(wordStem, (seen.get(wordStem) ?? 0) + 1);
      if (!surface.has(wordStem)) surface.set(wordStem, written);
    }
  }
  const allowed = new Set(details(options.theirMessage ?? '').keys());
  const usedFacts = new Set<number>();
  const fromContext = new Set<string>();
  options.facts.forEach((fact, factIndex) => {
    const words = [...details(fact).keys()];
    for (const word of words) fromContext.add(word);
    const hits = words.filter(word => seen.has(word));
    if (hits.some(hit => hit.length >= 5) || hits.length >= 2) usedFacts.add(factIndex);
  });
  for (const word of details(options.context ?? '').keys()) fromContext.add(word);

  const contextRank = (wordStem: string) => (fromContext.has(wordStem) ? 1 : 0);
  const ranked = [...seen.keys()]
    .filter(wordStem => fromContext.has(wordStem) || (seen.get(wordStem) ?? 0) >= 2)
    .filter(wordStem => !allowed.has(wordStem))
    .sort((first, second) => contextRank(second) - contextRank(first)
      || (seen.get(second) ?? 0) - (seen.get(first) ?? 0)
      || (first < second ? -1 : first > second ? 1 : 0))
    .slice(0, MAX_OFF_LIMITS);
  return { usedFacts, offLimitStems: new Set(ranked), offLimits: ranked.map(wordStem => surface.get(wordStem) ?? wordStem) };
}

/** Off-limits details a new letter brought back anyway, as written in it. */
export function repeats(letter: string, review: LetterReview): string[] {
  return [...details(splitClosing(letter).body)]
    .filter(([wordStem]) => review.offLimitStems.has(wordStem))
    .map(([, written]) => written)
    .sort();
}

// ---------------------------------------------------------------------------------------------
// Faults (LetterFaults)
// ---------------------------------------------------------------------------------------------

/**
 * Each fault with the reason given to the model when a draft has it. A word that is also an
 * ordinary word ("love", "heart", "beautiful") counts only where it is said to them, set off by a
 * comma or opening a sentence.
 */
const FAULTS: { reason: string; pattern: RegExp }[] = [
  { reason: 'used the word dear, or opened with a greeting', pattern: /\bdear(est|ly)?\b/im },
  // "my love," / ", my heart." said to them
  { reason: 'used a term of endearment', pattern: /(?:^|(?<=[,.!?;:—–]\s)|(?<=\n))my (love|heart|sweet|angel|baby|honey|girl|boy|queen|king|treasure|sunshine|one and only)\s*(?:[,.!?;:—–]|$)/im },
  // ", love." / ", beautiful!" closing a sentence, and "Honey, …" opening one
  { reason: 'used a term of endearment', pattern: /(?<=,\s)(baby|honey|sugar|angel|gorgeous|beautiful|handsome|love|sweet pea)\s*(?:[.!?]|$)|(?:^|(?<=[.!?]\s)|(?<=\n))(baby|honey|sugar|angel|love|sweet pea),/im },
  // The ones that can't mean anything else, wherever they are
  { reason: 'used a term of endearment', pattern: /\b(darling|sweetheart|sweetie|babe|beloved)\b|\bmy (dear|dearest)\b/im },
  { reason: 'flattered them', pattern: /\byou('re| are)( (so|such|truly|simply|just|really|absolutely))? (an? )?(amazing|incredible|beautiful|gorgeous|stunning|perfect|wonderful|extraordinary|remarkable|brilliant|special|magnificent|radiant|enough|everything)\b/im },
  { reason: 'flattered them', pattern: /\byou deserve (the world|everything|the best|all the|so much)\b|\b(smartest|kindest|most beautiful|most amazing|most incredible|most wonderful) (person|woman|man|soul)\b/im },
  { reason: 'used a platitude', pattern: /\b(everything happens for a reason|this too shall pass|brighter days|better days|one day at a time|light at the end of the tunnel|silver lining|it('ll| will) all (work out|be okay|be fine|be alright)|everything will (be|work out)( okay| fine| alright)?|stronger than you know|meant to be|you('ve)? got this|(something|good things?|great things?|the best) (is|are) (coming|ahead|yet to come)|when one door closes)\b/im },
];

/**
 * The letter split into its body and its closing: the short lines at the very end ("All my
 * love," and the name). The checks for terms of endearment read only the body.
 */
export function splitClosing(letter: string): { body: string; closing: string } {
  const lines = letter.split('\n');
  const tail: string[] = [];
  let kept = 0;
  while (lines.length > 0) {
    const trimmedLine = lines[lines.length - 1].replace(/^[ \t]+|[ \t]+$/g, '');
    if (!trimmedLine) { tail.unshift(lines.pop()!); continue; }
    // A closing line is short and isn't a sentence of the letter
    const words = trimmedLine.split(/\s+/).filter(Boolean).length;
    if (!(kept < 3 && words <= 6 && !trimmedLine.endsWith('?'))) break;
    if (words > 1 && trimmedLine.endsWith('.') && !trimmedLine.endsWith('..')) break;
    tail.unshift(lines.pop()!);
    kept++;
  }
  // A one-line letter has no closing to set aside
  if (kept === 0 || !lines.some(line => line.trim())) return { body: letter, closing: '' };
  return { body: lines.join('\n'), closing: tail.join('\n') };
}

/** The faults in a draft, plus their name if it appears. Each reason once. */
export function letterFaults(full: string, theirName: string | null | undefined): string[] {
  const letter = straightApostrophes(splitClosing(full).body);
  const reasons: string[] = [];
  for (const { reason, pattern } of FAULTS) {
    if (pattern.test(letter) && !reasons.includes(reason)) reasons.push(reason);
  }
  // A letter, not an interview
  if ((letter.match(/\?/g) ?? []).length > 1) reasons.push('asked more than one question');
  if (greeting(letter) !== null && !reasons.includes('used the word dear, or opened with a greeting')) reasons.push('opened with a greeting');
  // Their name is never anywhere, the closing included
  if (nameParts(theirName).some(part => nameUses(part, full).length > 0)) reasons.push('used their name');
  return reasons;
}

// ---- their name ----

export function nameParts(name: string | null | undefined): string[] {
  return (name ?? '').split(/\s+/).filter(part => part.length >= 2);
}

/** Names that are also ordinary words: opening a sentence, or naming a month or season, they are the word. */
const NAMES_THAT_ARE_WORDS = new Set([
  'will', 'hope', 'may', 'grace', 'joy', 'rose', 'mark', 'summer', 'autumn', 'winter', 'april', 'june', 'august',
  'faith', 'dawn', 'sunny', 'bill', 'frank', 'pat', 'sue', 'rob', 'art', 'jack', 'ray', 'drew', 'chase', 'hunter',
  'lily', 'ivy', 'violet', 'daisy', 'iris', 'pearl', 'ruby', 'amber', 'olive', 'robin', 'river', 'sky', 'skye',
  'rain', 'storm', 'heather', 'holly', 'jasmine', 'penny', 'patience', 'charity', 'destiny', 'harmony', 'melody',
  'star', 'crystal', 'angel', 'christian', 'sage', 'reed', 'lance', 'miles', 'wade', 'cliff', 'dale', 'glen',
  'brook', 'lane', 'page', 'carol', 'bob', 'don', 'gene', 'guy', 'harry', 'josh', 'nick', 'dean', 'earl', 'duke',
  'king', 'prince', 'major', 'rich', 'victor', 'norm', 'chuck', 'skip', 'buck', 'ward', 'wren', 'lark', 'bell',
  'belle', 'eve', 'mae', 'honey', 'candy', 'ginger', 'pepper', 'basil', 'rusty', 'sandy', 'misty', 'stormy',
  'sterling', 'forest', 'forrest', 'heaven', 'trinity', 'justice', 'blue', 'gray', 'grey', 'brown', 'green',
  'white', 'black', 'young', 'long', 'love', 'bliss', 'merry', 'happy', 'precious', 'serenity', 'liberty',
]);
const BEFORE_A_MONTH_OR_SEASON = /\b(in|of|last|next|this|since|until|till|by|every|early|late|mid|during|before|after|from|through)\s+$/i;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** At the very start, at the start of a line, or straight after a sentence's end. */
function opensSentence(text: string, location: number): boolean {
  if (location <= 0) return true;
  const previousCharacter = text[location - 1];
  if (previousCharacter === '\n') return true;
  if (location <= 1 || (previousCharacter !== ' ' && previousCharacter !== '\t')) return false;
  return '.!?'.includes(text[location - 2]);
}

/** Where their name is used in a letter, read as a name: with its capital, as they write it. */
function nameUses(part: string, letter: string): { start: number; end: number }[] {
  const written = part.charAt(0).toUpperCase() + part.slice(1);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(written)}(?![\\p{L}\\p{N}_])`, 'gu');
  const all = [...letter.matchAll(pattern)].map(match => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
  if (!NAMES_THAT_ARE_WORDS.has(part.toLowerCase())) return all;
  return all.filter(({ start, end }) => {
    const after = letter.charAt(end);
    // Opening a sentence, it is their name only when called out ("Will, …")
    if (opensSentence(letter, start)) return after === ',';
    return !BEFORE_A_MONTH_OR_SEASON.test(letter.slice(0, start));
  });
}

/** Their name taken out, whatever else: dropped where it is an aside ("…, Name." or "Name, …"), otherwise "you". */
export function withoutName(letter: string, theirName: string | null | undefined): string {
  let edited = letter;
  for (const part of nameParts(theirName)) {
    // From the end, so the places found earlier in the text stay where they were
    for (const { start, end } of nameUses(part, edited).reverse()) {
      const before = edited.slice(0, start);
      const after = edited.slice(end);
      const comma = /,[ \t]*$/.exec(before);
      const commaAfter = /^,[ \t]*/.exec(after);
      if (comma && /^(?=[,.!?;:]|\s*$)/.test(after)) {
        edited = edited.slice(0, comma.index) + edited.slice(end);
      } else if (opensSentence(edited, start) && commaAfter) {
        edited = edited.slice(0, start) + edited.slice(end + commaAfter[0].length);
      } else {
        edited = `${edited.slice(0, start)}you${edited.slice(end)}`;
      }
    }
  }
  return edited;
}

// ---- the greeting ----

/** A short opening line of its own ending in a comma, colon or dash ("My love,", "Darling —"), or "Dear …," run into the first sentence. */
const GREETING_LINE = /^\s*(?:[^\s.!?,:;—–-]+[ \t]+){0,5}[^\s.!?,:;—–-]+[ \t]*[,:—–-]+[ \t]*\n\s*/;
const GREETING_INLINE = /^\s*(?:my[ \t]+)?(?:dear(?:est)?|darling|beloved|sweetheart)\b[^,.!?\n]{0,40},[ \t]*/i;

function greeting(letter: string): { start: number; end: number } | null {
  for (const pattern of [GREETING_LINE, GREETING_INLINE]) {
    const match = pattern.exec(letter);
    if (match) return { start: match.index, end: match.index + match[0].length };
  }
  return null;
}

/** The greeting taken off, whatever else: the letter starts with its first sentence. */
export function withoutGreeting(letter: string): string {
  const found = greeting(letter);
  if (!found) return letter;
  const rest = letter.slice(found.end);
  if (!rest.trim()) return letter;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

// ---- emoji ----

/** A picture (not a digit or mark that only can be drawn as one), with its modifiers and joined parts. */
const EMOJI = /(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\p{Emoji}\u20E3)(?:\p{Emoji_Modifier}|\uFE0F|\u20E3|\u200D(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F?))*/gu;

/** Every emoji taken out, whatever else: a letter is words only. The space an emoji left behind goes with it. */
export function withoutEmoji(letter: string): string {
  if (!new RegExp(EMOJI.source, 'u').test(letter)) return letter;
  return letter.replace(EMOJI, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?;:])/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]+/gm, '');
}

// ---------------------------------------------------------------------------------------------
// The trivia opening (LetterRules.swift)
// ---------------------------------------------------------------------------------------------

const OWN_OPENERS = 'I|You|We|He|She|They|My|Your|Our|This|That|These|Those|There|It|When|Some|Every|Today|Tonight|Last|Since|After|Before|If|All|Yesterday|Tomorrow|What|Who|Why|How|Where|Nobody|Everybody|Everyone|Someone|Somebody|No|Nothing|Something|Everything|Once|Then|Now|Here|Earlier|Later|And|But|So|Still|Maybe|Sometimes|Always|Never';

const TRIVIA_OPENINGS: RegExp[] = [
  // A year, a century, a date in history
  /^(?:in|by|back in|around)\s+(?:the\s+(?:year\s+)?)?\d{3,4}s?\b/i,
  /^(?:in|during)\s+the\s+(?:\w+\s+)?(?:century|centuries|middle ages|1\d{3}s|victorian|renaissance)\b/i,
  /^(?:on this day|centuries ago|long ago|once upon a time|years ago,? (?:a|an|the|some)\b|throughout history|historically)\b/i,
  // A fact handed over
  /^(?:did you know|fun fact|here'?s a (?:fun )?fact|apparently|scientists|researchers|studies|according to|legend has it|they say that)\b/i,
  /^there(?:'s| is| was)\s+an?\s+(?:\w+\s+)?(?:word|story|legend|myth|theory|saying|study|fact|tradition|custom)\b/i,
  // Someone else's story: capitalised names doing something ("Rilke once wrote", "The Romans believed"). Case matters here.
  new RegExp(`^(?:(?!(?:${OWN_OPENERS})\\b)[A-Z][\\w'’.-]*\\s+){1,3}(?:once\\s+|famously\\s+)?(?:wrote|said|believed|kept|spent|built|painted|discovered|carried|invented|claimed|sailed|used to|described|called|insisted)\\b`),
];

/** A letter that opens with a fact or someone else's story instead of with the two of you ("In 1923…", "Did you know…", "Rilke once wrote…"). */
export function triviaOpening(letter: string): boolean {
  const start = letter.trim().slice(0, 160);
  return TRIVIA_OPENINGS.some(pattern => pattern.test(start));
}

// ---------------------------------------------------------------------------------------------
// Their rules, read by a second call (LetterRules.broken)
// ---------------------------------------------------------------------------------------------

/**
 * The broken rules as reasons for a rewrite. Only rules that are on the list; anything unreadable counts as nothing broken.
 * `answer`: the checker's answer as text, or already parsed (completeJson).
 */
export function brokenRules(answer: string | Record<string, unknown> | null, rules: string[]): string[] {
  const parsed = typeof answer === 'string' ? firstJsonObject(answer) : answer;
  const list = parsed && Array.isArray(parsed.broken) ? parsed.broken : [];
  const seen = new Set<number>();
  const reasons: string[] = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const ruleNumber = raw.rule;
    if (typeof ruleNumber !== 'number' || !Number.isInteger(ruleNumber) || ruleNumber < 1 || ruleNumber > rules.length || seen.has(ruleNumber)) continue;
    seen.add(ruleNumber);
    const whereBroken = (typeof raw.where === 'string' ? raw.where : '').trim().slice(0, 160);
    reasons.push(`broke the rule "${rules[ruleNumber - 1]}"${whereBroken ? ` (${whereBroken})` : ''}`);
  }
  return reasons;
}

// ---------------------------------------------------------------------------------------------
// Allergens (LetterAllergens)
// ---------------------------------------------------------------------------------------------

const ALLERGY_MARKERS = ['allerg', 'intoleran', 'sensitiv', 'anaphyla', 'react'];
const ALLERGY_NOUNS = new Set(['allergy', 'allergies', 'intolerance', 'intolerances', 'sensitivity', 'sensitivities']);
/** The words "to" or "of" must follow for what comes next to be the allergen ("allergic to", "intolerant of"). */
const ALLERGY_LEAD_INS = new Set([
  'allergic', 'intolerant', 'sensitive', 'allergy', 'allergies', 'intolerance', 'sensitivity', 'reaction',
  'reactions', 'react', 'reacts', 'reacted',
]);
/** Where the list after "to" or "of" ends. */
const CLAUSE_ENDERS = new Set([
  'since', 'because', 'but', 'so', 'when', 'while', 'which', 'that', 'who', 'if', 'though', 'although', 'for',
  'from', 'in', 'on', 'at', 'as', 'after', 'before', 'until', 'unless', 'is', 'are', 'was', 'were', 'makes',
  'gives', 'causes', 'runs',
]);
const ALLERGY_FILLER = new Set([
  'allergic', 'allergy', 'allergies', 'allergen', 'intolerant', 'intolerance', 'sensitive', 'sensitivity', 'to', 'and',
  'or', 'is', 'am', 'im', 'i', 'i\'m', 'she', 'he', 'they', 'are', 'severe', 'severely', 'mild', 'mildly', 'very', 'has',
  'have', 'an', 'a', 'the', 'of', 'can', 'cant', 'can\'t', 'eat', 'drink', 'no', 'any', 'all', 'with', 'reaction',
  'reactions', 'anaphylaxis', 'anaphylactic', 'especially', 'particularly', 'mainly', 'mostly', 'also', 'including',
  'like', 'such', 'some', 'most', 'certain', 'kinds', 'kind', 'types', 'type', 'things', 'foods', 'food', 'products',
  'anything', 'everything', 'containing', 'contains', 'raw', 'cooked', 'fresh', 'tree', 'my', 'their', 'his', 'her',
  'both', 'even', 'small', 'amounts', 'traces', 'trace',
]);
const ALLERGEN_ALIAS: Record<string, string> = {
  dairy: 'milk', lactose: 'milk', milk: 'milk', egg: 'egg', gluten: 'wheat', wheat: 'wheat',
  peanut: 'peanut', nut: 'tree nut', shellfish: 'shellfish', seafood: 'shellfish', crustacean: 'shellfish',
  fish: 'fish', soy: 'soy', soya: 'soy', sesame: 'sesame',
};
const ALLERGEN_FOODS: Record<string, string[]> = {
  milk: ['milk', 'dairy', 'cheese', 'butter', 'cream', 'yogurt', 'yoghurt', 'latte', 'cappuccino', 'ice cream', 'custard', 'whey'],
  egg: ['egg', 'mayonnaise', 'mayo', 'meringue', 'aioli', 'omelette', 'omelet', 'frittata', 'quiche', 'custard', 'hollandaise', 'souffle', 'soufflé'],
  wheat: ['bread', 'pasta', 'flour', 'toast', 'croissant', 'bagel', 'pancake', 'waffle', 'pastry', 'noodle', 'cake'],
  peanut: ['peanut', 'groundnut'],
  'tree nut': ['almond', 'cashew', 'walnut', 'pecan', 'pistachio', 'hazelnut', 'macadamia', 'praline', 'marzipan', 'nutella'],
  shellfish: ['shrimp', 'prawn', 'crab', 'lobster', 'scallop', 'clam', 'mussel', 'oyster', 'squid', 'calamari'],
  fish: ['salmon', 'tuna', 'cod', 'anchovy', 'trout', 'sardine', 'mackerel', 'halibut'],
  soy: ['soy', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'],
  sesame: ['sesame', 'tahini', 'hummus'],
};
const KNOWN_FOODS = new Set(Object.values(ALLERGEN_FOODS).flat());
const aliasOf = (word: string): string | undefined => (Object.prototype.hasOwnProperty.call(ALLERGEN_ALIAS, word) ? ALLERGEN_ALIAS[word] : undefined);

/** Whether a line is about an allergy (Smith's "allerg" / "intoleran" test for facts). */
export function mentionsAllergy(text: string): boolean {
  const lowered = text.toLowerCase();
  return lowered.includes('allerg') || lowered.includes('intoleran');
}

/**
 * Allergens from what they wrote ("Allergic to eggs and coffee" → egg, coffee), with the foods made
 * from them. Only the allergen is taken from a sentence, never its other words.
 */
export function allergenWords(written: string[]): string[] {
  const found: string[] = [];
  const add = (word: string) => {
    const singular = word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') ? word.slice(0, -1) : word;
    found.push(singular);
    const key = aliasOf(singular) ?? aliasOf(word);
    if (key) found.push(...(ALLERGEN_FOODS[key] ?? []));
  };
  for (const line of written) {
    const lower = straightApostrophes(line.toLowerCase());
    const isSentence = ALLERGY_MARKERS.some(marker => lower.includes(marker));
    // One clause at a time: what follows "to" stops where the clause does
    for (const clause of lower.split(/[.;:!?()]/)) {
      const words = clause.split(/[^\p{L}-]+/u).filter(Boolean);
      if (!isSentence) { words.filter(word => !ALLERGY_FILLER.has(word)).forEach(add); continue; }
      words.forEach((word, wordIndex) => {
        const single = word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
        if (aliasOf(single) || aliasOf(word) || KNOWN_FOODS.has(single) || KNOWN_FOODS.has(word)) {
          add(word);
        } else if ((word === 'to' || word === 'of') && wordIndex > 0 && ALLERGY_LEAD_INS.has(words[wordIndex - 1])) {
          // The list that follows: "to eggs, coffee and latex"
          for (const next of words.slice(wordIndex + 1)) {
            if (CLAUSE_ENDERS.has(next)) break;
            if (!ALLERGY_FILLER.has(next)) add(next);
          }
        } else if (ALLERGY_NOUNS.has(word) && wordIndex > 0 && !ALLERGY_FILLER.has(words[wordIndex - 1]) && !CLAUSE_ENDERS.has(words[wordIndex - 1])) {
          // "a latex allergy"
          add(words[wordIndex - 1]);
        }
      });
    }
  }
  const seen = new Set<string>();
  return found.filter(word => word.length >= 3 && !seen.has(word) && (seen.add(word), true));
}

/** Foods from the list in a letter, as written. */
export function allergensIn(letter: string, words: string[]): string[] {
  return words.filter(allergen => new RegExp(`\\b${escapeRegExp(allergen)}(s|es)?\\b`, 'i').test(letter));
}

// ---------------------------------------------------------------------------------------------
// The title (LetterTitles.clean)
// ---------------------------------------------------------------------------------------------

/** The answer made a title: one line, no quotes or "Title:", at most `maxWords` words; null when nothing usable came back. */
export function cleanTitle(answer: string, maxWords = 6, maxLength = LETTER_TITLE_MAX_LENGTH): string | null {
  // (No emoji in a letter, its title included)
  let line = withoutEmoji(answer).split(/[\n\r\u2028\u2029]+/).find(part => part.length > 0) ?? '';
  line = line.replace(/^\s*title\s*:\s*/i, '');
  line = line.replace(/^[\s"'“”‘’*#.]+|[\s"'“”‘’*#.]+$/g, '');
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > maxWords) return null;
  return words.join(' ').slice(0, maxLength);
}

// ---------------------------------------------------------------------------------------------
// Words every letter is made of (LetterMemory.genericWords)
// ---------------------------------------------------------------------------------------------

const GENERIC = new Set<string>([
  // function words
  'that', 'this', 'these', 'those', 'with', 'from', 'into', 'onto', 'upon', 'about', 'above', 'after', 'again',
  'against', 'along', 'among', 'around', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'could',
  'does', 'doing', 'down', 'during', 'each', 'even', 'ever', 'every', 'have', 'having', 'here', 'how', 'just',
  'like', 'more', 'most', 'much', 'must', 'never', 'only', 'other', 'ours', 'over', 'same', 'should', 'since',
  'some', 'such', 'than', 'their', 'theirs', 'them', 'then', 'there', 'they', 'thing', 'things', 'though',
  'through', 'till', 'today', 'tonight', 'tomorrow', 'until', 'very', 'want', 'wanted', 'were', 'what', 'when',
  'where', 'which', 'while', 'will', 'with', 'within', 'without', 'would', 'your', 'yours', 'yourself',
  'mine', 'myself', 'still', 'also', 'already', 'almost', 'always', 'anything', 'everything', 'nothing',
  'something', 'someone', 'anyone', 'everyone', 'somehow', 'somewhere', 'maybe', 'perhaps', 'really', 'quite',
  'rather', 'enough', 'another', 'whatever', 'whenever', 'wherever', 'once', 'twice', 'well', 'away', 'back',
  'else', 'less', 'least', 'many', 'next', 'last', 'first', 'long', 'little', 'small', 'big', 'great', 'good',
  'best', 'better', 'kind', 'sort', 'part', 'whole', 'half', 'way', 'ways', 'time', 'times', 'moment', 'moments',
  'make', 'makes', 'made', 'making', 'take', 'takes', 'took', 'taken', 'give', 'gives', 'gave', 'given', 'keep',
  'keeps', 'kept', 'come', 'comes', 'came', 'coming', 'goes', 'going', 'gone', 'went', 'know', 'knows', 'knew',
  'known', 'think', 'thinks', 'thought', 'thoughts', 'thinking', 'feel', 'feels', 'felt', 'feeling', 'feelings',
  'find', 'found', 'look', 'looks', 'looked', 'looking', 'seem', 'seems', 'seemed', 'tell', 'tells', 'told',
  'said', 'says', 'saying', 'hear', 'heard', 'hope', 'hoped', 'hopes', 'wish', 'wished', 'wishes', 'need',
  'needs', 'needed', 'mean', 'means', 'meant', 'let\'s', 'lets', 'can\'t', 'don\'t', 'won\'t', 'isn\'t', 'it\'s',
  'i\'m', 'i\'ve', 'i\'d', 'i\'ll', 'you\'re', 'you\'ve', 'you\'d', 'you\'ll', 'that\'s', 'there\'s', 'here\'s', 'what\'s',
  'dont', 'cant', 'wont', 'isnt', 'youre', 'youve', 'youd', 'youll', 'thats', 'theres', 'heres', 'whats',
  'ive', 'ill', 'id', 'im',
  // what any letter is made of
  'love', 'loved', 'loves', 'loving', 'lovely', 'dear', 'dearest', 'darling', 'sweet', 'sweetheart', 'honey',
  'heart', 'hearts', 'soul', 'yours', 'always', 'forever', 'truly', 'deeply', 'letter', 'letters', 'write',
  'writing', 'wrote', 'written', 'words', 'word', 'smile', 'smiles', 'smiling', 'laugh', 'laughs', 'laughter',
  'eyes', 'hand', 'hands', 'voice', 'face', 'arms', 'life', 'lives', 'world', 'days', 'night', 'nights',
  'morning', 'mornings', 'evening', 'evenings', 'afternoon', 'week', 'weeks', 'year', 'years', 'home',
  'light', 'together', 'remember', 'wonder', 'wondering', 'beautiful', 'warm', 'warmth', 'quiet', 'gentle',
  'soft', 'close', 'near', 'nearer', 'miss', 'missing', 'missed', 'glad', 'happy', 'happiness', 'joy', 'sure',
  'real', 'simple', 'ordinary', 'small', 'tiny', 'endless', 'everyday', 'favourite', 'favorite', 'special',
  'precious', 'wonderful', 'perfect', 'lucky', 'grateful', 'thank', 'thanks', 'adore', 'cherish', 'treasure',
  'together', 'with', 'always', 'yours', 'thing', 'person', 'people', 'kiss', 'kisses', 'hold', 'holding',
  // ordinary words any writing uses, which are nobody's particular detail
  'able', 'across', 'actually', 'ahead', 'alone', 'although', 'anyway', 'anywhere', 'apart', 'aside', 'asked',
  'asking', 'became', 'become', 'becomes', 'began', 'begin', 'begins', 'behind', 'believe', 'believed', 'beside',
  'besides', 'beyond', 'bring', 'brings', 'brought', 'call', 'called', 'calls', 'cannot', 'care', 'cared',
  'cares', 'carry', 'carried', 'catch', 'caught', 'certain', 'certainly', 'change', 'changed', 'changes',
  'clear', 'clearly', 'completely', 'course', 'different', 'done', 'doubt', 'early', 'easy', 'either', 'entire',
  'entirely', 'especially', 'exactly', 'except', 'fact', 'fall', 'fell', 'fast', 'fine', 'finally', 'follow',
  'forget', 'forgot', 'forgotten', 'forward', 'full', 'further', 'gets', 'getting', 'gotten', 'happen',
  'happened', 'happens', 'hard', 'hardly', 'held', 'help', 'helped', 'helps', 'high', 'however', 'idea',
  'important', 'indeed', 'inside', 'instead', 'itself', 'large', 'late', 'later', 'lately', 'leave', 'leaves',
  'left', 'likely', 'live', 'lived', 'living', 'longer', 'lost', 'mind', 'minute', 'minutes', 'mostly', 'move',
  'moved', 'name', 'nearly', 'neither', 'notice', 'noticed', 'often', 'okay', 'open', 'others', 'otherwise',
  'ourselves', 'outside', 'past', 'place', 'places', 'please', 'point', 'possible', 'probably', 'question',
  'quick', 'quickly', 'reason', 'reasons', 'rest', 'right', 'round', 'second', 'seen', 'sense', 'several',
  'shall', 'short', 'show', 'showed', 'shown', 'side', 'simply', 'slow', 'slowly', 'sometimes', 'soon', 'sorry',
  'sound', 'sounds', 'stand', 'start', 'started', 'stay', 'stayed', 'stop', 'stopped', 'stuff', 'suddenly',
  'suppose', 'talk', 'talked', 'talking', 'themselves', 'therefore', 'thus', 'toward', 'towards', 'tried',
  'tries', 'true', 'truth', 'trying', 'turn', 'turned', 'turns', 'under', 'understand', 'understood', 'unless',
  'usual', 'usually', 'wait', 'waited', 'waiting', 'whether', 'whom', 'whose', 'wide', 'wrong', 'yesterday',
  'young', 'hour', 'hours', 'month', 'months', 'matter', 'matters', 'three', 'four', 'five', 'seven', 'eight',
  'nine', 'hundred', 'thousand', 'bring', 'sent', 'send', 'sending', 'read', 'reading', 'work', 'worked',
  'working', 'works', 'used', 'using', 'tend', 'kind', 'kinds', 'lots', 'plenty', 'couple', 'none', 'nobody',
  'everybody', 'somebody', 'anybody', 'nowhere', 'everywhere', 'about', 'above', 'happens', 'ready', 'busy',
  'whole', 'sure', 'surely', 'exactly', 'simply', 'barely', 'merely', 'mostly', 'partly', 'fully', 'truly',
]);
