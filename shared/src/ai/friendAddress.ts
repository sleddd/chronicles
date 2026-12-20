/**
 * "Friend" as a way of addressing someone is never said (the owner, 19 December 2026): not "Hey friend",
 * "Hi there, friend", "You did it, my friend!", "Friend, listen", "Thanks, friends" or "As your friend, …".
 * The prompts forbid it; this takes it out of a reply when a model says it anyway. "Friend" as an
 * ordinary word ("your friend Sarah", "a friend of mine", "friendly") is left alone.
 */

/** The address itself: "friend", "my friend", "my dear friend", "old friend", "friends", "friendo". */
const ADDRESS = String.raw`(?:my\s+)?(?:(?:dear|dearest|good|old|sweet|lovely|best|new|little|true)\s+)?friend(?:s|o|os|ie|ies)?`;
/** Words a greeting or aside opens with, so "Hey friend!" goes even with no comma. */
const OPENER = String.raw`hey|hi|hiya|hello|howdy|yo|oh|ah|aw+|ooh|oof|well|welcome(?:\s+back)?|morning|evening|night|good\s+(?:morning|afternoon|evening|night)|thanks|thank\s+you|okay|ok|alright|all\s+right|listen|look|see|now|bye|goodbye|cheers|congrats|congratulations|sorry|there\s+you\s+go`;
/** What may follow an address: punctuation, a line end or the end of the text. */
const FOLLOW_STREAM = String.raw`(?=[ \t]*(?:[.!?,;:…—–)\]"'”’\n]))`;
const FOLLOW_FINAL = String.raw`(?=[ \t]*(?:[.!?,;:…—–)\]"'”’\n]|$))`;
/** Where a sentence starts. */
const SENTENCE_START = String.raw`(?<=^|[.!?…]["'”’)]?[ \t]+|\n[ \t]*)`;

function patterns(final: boolean): { inline: RegExp; leading: RegExp } {
  const follow = final ? FOLLOW_FINAL : FOLLOW_STREAM;
  return {
    // "Hey friend!", "Hi there, friend.", "That's great, friend!", "You did it, my friend."
    inline: new RegExp(String.raw`(?:(?<=\b(?:${OPENER})(?:\s+there)?)(?:[ \t]*,[ \t]*|[ \t]+)|[ \t]*,[ \t]*)${ADDRESS}\b${follow}`, 'gi'),
    // "Friend, listen." / "My friend! You did it." / "As your friend, I'd say…" at a sentence's start
    leading: new RegExp(String.raw`${SENTENCE_START}(?:as\s+(?:a|your)\s+friend|${ADDRESS})\b[ \t]*[,!—–-]+[ \t]*(\S${final ? '|$' : ''})`, 'gi'),
  };
}

const STREAM = patterns(false);
const FINAL = patterns(true);

function cleaned(text: string, final: boolean, from = 0): string {
  const { inline, leading } = final ? FINAL : STREAM;
  return text
    .replace(leading, (match: string, next: string, offset: number) => (offset < from ? match : next.toUpperCase()))
    .replace(inline, (match: string, offset: number) => (offset < from ? match : ''));
}

/** The text with every "friend" used as an address taken out. */
export function withoutFriendAddress(text: string): string {
  return cleaned(text, true);
}

/** Whether the text addresses anyone as "friend". */
export function hasFriendAddress(text: string): boolean {
  return withoutFriendAddress(text) !== text;
}

/** Longest address the patterns can take out, plus what must follow it: held back while streaming. */
const HOLD = 40;
/** Text already shown, kept so a greeting or sentence end before the held text is still seen. */
const CONTEXT = 48;

/** The same, for a reply that arrives a piece at a time: the last few characters wait for what follows. */
export class FriendAddressFilter {
  private shown = '';
  private held = '';

  /** The text that may be shown now. */
  push(chunk: string): string {
    if (!chunk) return '';
    const context = this.shown.slice(-CONTEXT);
    const text = cleaned(context + this.held + chunk, false, context.length).slice(context.length);
    let cut = Math.max(0, text.length - HOLD);
    // Never between the two halves of a surrogate pair
    if (cut > 0 && /[\uDC00-\uDFFF]/.test(text[cut])) cut--;
    this.held = text.slice(cut);
    return this.show(text.slice(0, cut));
  }

  /** The stream ended: what is left. */
  finish(): string {
    const context = this.shown.slice(-CONTEXT);
    const text = cleaned(context + this.held, true, context.length).slice(context.length);
    this.held = '';
    return this.show(text);
  }

  private show(text: string): string {
    this.shown = (this.shown + text).slice(-CONTEXT);
    return text;
  }
}
