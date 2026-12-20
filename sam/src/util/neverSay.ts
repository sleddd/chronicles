/**
 * Phrases the assistant must never say (the owner, 19 December 2026: "Hey back, friend" — it will
 * never say that, ever). The prompt forbids them; this takes them out of the reply as it streams, so
 * they can't reach the screen, the voice or the stored conversation even when a model ignores the rule.
 */
import { FriendAddressFilter, withoutFriendAddress } from '@chronicles/shared';
import { capitalisedStart } from './text.js';

/** The banned phrases, as they may be written: "Hey back", "Hey back, friend", with any punctuation after. */
const BANNED = /\bhey,?\s+back\b(?:[\s,]*(?:my\s+)?friend\b)?[\s,.!?—–-]*/gi;
/** What a match can start with, to hold back a chunk that ends partway into one. */
const BANNED_FORMS = ['hey back, friend', 'hey back friend', 'hey, back, friend', 'hey back, my friend'];
const LONGEST = Math.max(...BANNED_FORMS.map(form => form.length));

/** The text without "Hey back" and without "friend" used to address anyone ("Hey friend!", "…, my friend."). */
export function withoutBanned(text: string): string {
  return withoutFriendAddress(text.replace(BANNED, ''));
}

function withoutHeyBack(text: string): string {
  return text.replace(BANNED, '');
}

/** The length of the end of `text` that could be the start of a banned phrase (held until the next chunk). */
function partialLength(text: string): number {
  const lower = text.toLowerCase();
  for (let start = Math.max(0, lower.length - LONGEST); start < lower.length; start++) {
    if (start > 0 && /\w/.test(lower[start - 1])) continue;
    const tail = lower.slice(start);
    if (BANNED_FORMS.some(form => form.startsWith(tail))) return lower.length - start;
  }
  return 0;
}

/** A banned phrase at the very start of the text (after any spaces). */
const BANNED_AT_START = new RegExp(`^\\s*${BANNED.source}`, 'i');

/**
 * One model call's text, with the phrase taken out. `atReplyStart`: this call's text opens the
 * reply (no earlier text in the turn), so when the phrase is taken out of its very start, what
 * follows is capitalised; a call that continues the reply after a tool round is never capitalised.
 */
export class NeverSayFilter {
  private held = '';
  private started = false;
  /** "Friend" as an address, taken out last (the owner, 19 December 2026). */
  private readonly friend = new FriendAddressFilter();

  constructor(private readonly atReplyStart = true) {}

  /** The text that may be shown now. */
  push(chunk: string): string {
    const raw = this.held + chunk;
    // A match running to the end of what has come so far may still grow ("Hey back," + " friend"): held whole
    let growing = -1;
    for (const match of raw.matchAll(BANNED)) {
      const rest = raw.slice(match.index + match[0].length).toLowerCase();
      if (rest === '' || 'friend'.startsWith(rest) || 'my friend'.startsWith(rest)) growing = match.index;
    }
    const settled = growing >= 0 ? raw.slice(0, growing) : raw;
    const removedAtStart = BANNED_AT_START.test(settled);
    const text = withoutHeyBack(settled);
    const hold = growing >= 0 ? 0 : partialLength(text);
    this.held = (growing >= 0 ? raw.slice(growing) : '') + text.slice(text.length - hold);
    return this.friend.push(this.lead(text.slice(0, text.length - hold), removedAtStart));
  }

  /** The stream ended: what is left, with any banned phrase taken out. */
  finish(): string {
    const removedAtStart = BANNED_AT_START.test(this.held);
    const text = withoutHeyBack(this.held);
    this.held = '';
    return this.friend.push(this.lead(text, removedAtStart)) + this.friend.finish();
  }

  /**
   * The first text shown starts without leading space; it is capitalised only when the phrase
   * was taken out of the very start of the reply ("Hey back, friend! so…" → "So…"), so a reply
   * that opens with "iPhone" or continues after a tool round keeps its own case.
   */
  private lead(text: string, removedAtStart: boolean): string {
    if (this.started || !text) return text;
    const trimmed = text.replace(/^\s+/, '');
    if (!trimmed) return '';
    this.started = true;
    return removedAtStart && this.atReplyStart ? capitalisedStart(trimmed) : trimmed;
  }
}
