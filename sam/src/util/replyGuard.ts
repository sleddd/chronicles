/**
 * Extended's guard on the reply as it streams (the owner, 19 December 2026), sentence by sentence:
 *  - a sentence announcing the assistant's presence ("I'm right here", "Sam's right here in the
 *    conversation", "I'm not going anywhere", "I'll be here") is dropped: the owner's rule is that
 *    responding is being present, and the prompt alone didn't hold it. A sentence that also carries
 *    a way to get help (a crisis or emergency line, a phone number, a link) is never dropped: only
 *    its presence clause comes out, or, when that clause can't be told apart, the sentence stays whole;
 *  - Chronicles' banned words (shared/src/ai/chatStyle.ts, the list in the owner's card) come out
 *    only where they stand as their own sentence ("Fair." "Understood.") or lead one ("Fair enough,
 *    …", "Got it, …"); in the middle of a sentence ("the county fair") they are words like any other;
 *  - the reply keeps at most one emoji (limitEmojis).
 * A sentence is held until it ends (or the reply does), so the reply still streams sentence by
 * sentence. Text is capitalised only where something was taken out of a sentence's start.
 */
import { BANNED_PHRASES, limitEmojis, MAX_EMOJIS } from '@chronicles/shared';
import { capitalisedStart } from './text.js';

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What announces presence, in the assistant's own voice or by its name. */
function presencePatterns(assistantName: string): RegExp[] {
  const name = escapeRe(assistantName.trim() || 'Sam');
  return [
    new RegExp(`\\b(?:i['’]?m|i am|i['’]?ll be|i will be|i['’]?m still|i am still|${name}['’]?s|${name} is|${name}['’]?ll be)\\s+(?:right\\s+|still\\s+|always\\s+)?here\\b`, 'i'),
    /\bright here (?:with you|for you|in (?:the|this) (?:conversation|chat))\b/i,
    /\bhere (?:with|for) you\b/i,
    /\bnot going anywhere\b/i,
    /\b(?:stay|staying|be|being|remain|remaining) present\b/i,
    /\bsit with (?:it|this|that|you)\b/i,
  ];
}

export function announcesPresence(sentence: string, assistantName: string): boolean {
  return presencePatterns(assistantName).some(pattern => pattern.test(sentence));
}

/** Crisis and emergency lines, help lines and the words that name them. */
const HELP_TERMS = /\b(?:988|911|999|112|000|741741|116\s?123|crisis|hotline|helpline|help\s?line|emergency|emergencies|samaritans|lifeline|text\s+home)\b/i;
/** A phone number: seven or more digits, with the usual separators. */
const PHONE_NUMBER = /\+?\d[\d\s().-]{5,}\d/;
const LINK = /\bhttps?:\/\/|\bwww\.|\b[\w-]+\.(?:org|com|net|gov|nhs\.uk|org\.uk|co\.uk|ca|au|ie|nz)\b/i;

/** Whether a sentence carries a way to get help, which is never dropped. */
export function carriesHelp(sentence: string): boolean {
  return HELP_TERMS.test(sentence) || PHONE_NUMBER.test(sentence) || LINK.test(sentence);
}

/** The sentence's closing punctuation and the space after it. */
const SENTENCE_CLOSE = /[.!?…]+["'”’)\]]*\s*$/;
/** What separates clauses: a comma, semicolon or colon, or a dash with space around it. */
const CLAUSE_SEPARATOR = /(\s*[,;:]\s+|\s+[—–-]\s+)/;
const LEADING_CONJUNCTION = /^(?:and|but|so|or)\s+/i;

/**
 * The sentence without its presence clauses, or null when no clause on its own announces
 * presence (then it can't be taken out cleanly) or nothing else would be left.
 */
function withoutPresenceClauses(sentence: string, assistantName: string): { text: string; removedAtStart: boolean } | null {
  const leading = /^\s*/.exec(sentence)![0];
  const close = SENTENCE_CLOSE.exec(sentence)?.[0] ?? (/\s*$/.exec(sentence)![0]);
  const body = sentence.slice(leading.length, sentence.length - close.length);
  const pieces = body.split(CLAUSE_SEPARATOR);
  // Even positions are clauses, odd ones the separators between them
  const clauses = pieces.filter((_piece, index) => index % 2 === 0);
  const separators = pieces.filter((_piece, index) => index % 2 === 1);
  const presence = clauses.map(clause => announcesPresence(clause, assistantName));
  if (!presence.some(Boolean) || presence.every(Boolean)) return null;
  let rebuilt = '';
  let removedAtStart = false;
  clauses.forEach((clause, index) => {
    if (presence[index]) {
      if (rebuilt === '') removedAtStart = true;
      return;
    }
    if (rebuilt === '') {
      rebuilt = removedAtStart ? clause.replace(LEADING_CONJUNCTION, '') : clause;
    } else {
      rebuilt += separators[index - 1] + clause;
    }
  });
  return { text: leading + rebuilt + close, removedAtStart };
}

/** Longest first so "fair enough" wins over "fair", "hahaha" over "ha". */
const LEADING_BANNED_PHRASES = [...BANNED_PHRASES].sort((first, second) => second.length - first.length).map(phrase =>
  escapeRe(phrase).replace(/'/g, "['’]").replace(/\s+/g, '\\s+').replace(/,/g, ',\\s*'));
/** A banned phrase leading the sentence, closed by punctuation (or the sentence's end), with the space after it. */
const LEADING_BANNED = new RegExp(`^(?:${LEADING_BANNED_PHRASES.join('|')})(?![\\w'’])[ \\t]*(?:[,.!?;:…—–-]+[ \\t]*|(?=\\s*$))`, 'i');

/**
 * The sentence without the banned phrases that lead it or make it up ("Got it, the shed is done."
 * → "the shed is done."; "Fair." → ""). One in the middle of a sentence is left alone.
 */
function withoutLeadingBanned(sentence: string): { text: string; removed: boolean } {
  const leading = /^\s*/.exec(sentence)![0];
  let rest = sentence.slice(leading.length);
  let removed = false;
  for (let match = LEADING_BANNED.exec(rest); match && match[0].length > 0; match = LEADING_BANNED.exec(rest)) {
    rest = rest.slice(match[0].length);
    removed = true;
  }
  return { text: removed ? leading + rest : sentence, removed };
}

/** Where the next sentence ends in `text` (after its closing punctuation and any space), or -1. */
function sentenceEnd(text: string): number {
  const match = /[.!?…]+["'”’)\]]*(?:\s+|$)|\n+/.exec(text);
  if (!match) return -1;
  const end = match.index + match[0].length;
  // A sentence ending right at the end of what has come may still grow ("…" then more): only certain with space or a newline after
  return end === text.length && !/\s$/.test(match[0]) ? -1 : end;
}

export class ReplyGuard {
  private held = '';
  private emojis = 0;
  private started = false;

  constructor(private readonly assistantName: string) {}

  /** The text that may be shown now. */
  push(chunk: string): string {
    this.held += chunk;
    let shown = '';
    for (let end = sentenceEnd(this.held); end > 0; end = sentenceEnd(this.held)) {
      shown += this.guard(this.held.slice(0, end));
      this.held = this.held.slice(end);
    }
    return shown;
  }

  /** The reply (or this model call's part of it) ended: the last of it, guarded. */
  finish(): string {
    const last = this.guard(this.held);
    this.held = '';
    return last;
  }

  /** A sentence taken out: the line break it ended with stays, so paragraphs stay apart. */
  private dropped(sentence: string): string {
    return /\n/.test(sentence) && this.started ? '\n' : '';
  }

  private guard(sentence: string): string {
    if (!sentence.trim()) return this.started ? sentence : '';
    let text = sentence;
    let removedAtStart = false;
    if (announcesPresence(text, this.assistantName)) {
      if (!carriesHelp(text)) return this.dropped(sentence);
      const without = withoutPresenceClauses(text, this.assistantName);
      if (without) {
        text = without.text;
        removedAtStart = without.removedAtStart;
      }
    }
    const banned = withoutLeadingBanned(text);
    if (banned.removed) {
      if (!banned.text.trim() || /^\s*[.!?…]*\s*$/.test(banned.text)) return this.dropped(sentence);
      text = banned.text;
      removedAtStart = true;
    }
    // At most MAX_EMOJIS across the whole reply
    text = limitEmojis(text, Math.max(0, MAX_EMOJIS - this.emojis));
    this.emojis += countEmojis(text);
    if (!text.trim()) return this.dropped(sentence);
    if (removedAtStart) text = capitalisedStart(text);
    if (!this.started) {
      this.started = true;
      text = text.replace(/^\s+/, '');
    }
    return text;
  }
}

const EMOJI = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;
function countEmojis(text: string): number {
  return (text.match(EMOJI) ?? []).length;
}
