/**
 * Extended's guard on the reply as it streams (the owner, 19 December 2026), sentence by sentence:
 *  - a sentence announcing the assistant's presence ("I'm right here", "Sam's right here in the
 *    conversation", "I'm not going anywhere", "I'll be here") is dropped: the owner's rule is that
 *    responding is being present, and the prompt alone didn't hold it;
 *  - Chronicles' banned words (shared/src/ai/chatStyle.ts, the list in the owner's card) are taken
 *    out of each sentence (scrubBanned), and the reply keeps at most one emoji (limitEmojis).
 * A sentence is held until it ends (or the reply does), so the reply still streams sentence by sentence.
 */
import { findBanned, limitEmojis, MAX_EMOJIS, scrubBanned } from '@chronicles/shared';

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
  /** What it took out, for the developer panel. */
  removed: string[] = [];

  constructor(private readonly assistantName: string) {}

  /** The text that may be shown now. */
  push(chunk: string): string {
    this.held += chunk;
    let out = '';
    for (let end = sentenceEnd(this.held); end > 0; end = sentenceEnd(this.held)) {
      out += this.guard(this.held.slice(0, end));
      this.held = this.held.slice(end);
    }
    return out;
  }

  /** The reply ended: the last of it, guarded. */
  finish(): string {
    const last = this.guard(this.held);
    this.held = '';
    return last;
  }

  private guard(sentence: string): string {
    if (!sentence.trim()) return this.started ? sentence : '';
    if (announcesPresence(sentence, this.assistantName)) {
      this.removed.push(sentence.trim());
      // Keep the line break a dropped sentence ended with, so paragraphs stay apart
      return /\n/.test(sentence) && this.started ? '\n' : '';
    }
    let text = sentence;
    const banned = findBanned(text);
    if (banned.length) {
      this.removed.push(...banned);
      const trailing = /\s*$/.exec(text)?.[0] ?? '';
      const leading = /^\s*/.exec(text)?.[0] ?? '';
      const startedCapital = /^\s*[A-Z]/.test(text);
      let scrubbed = scrubBanned(text);
      // A sentence that began with a capital still does once its first words are gone
      if (startedCapital && scrubbed) scrubbed = scrubbed[0].toUpperCase() + scrubbed.slice(1);
      text = scrubbed ? leading + scrubbed + trailing : '';
    }
    // At most MAX_EMOJIS across the whole reply
    const allowed = Math.max(0, MAX_EMOJIS - this.emojis);
    const limited = limitEmojis(text, allowed);
    this.emojis += countEmojis(text) - countEmojis(limited) === 0 ? countEmojis(limited) : allowed;
    text = limited;
    if (!text.trim()) return '';
    if (!this.started) {
      this.started = true;
      text = text.replace(/^\s+/, '');
      return text[0].toUpperCase() + text.slice(1);
    }
    return text;
  }
}

const EMOJI = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;
function countEmojis(text: string): number {
  return (text.match(EMOJI) ?? []).length;
}
