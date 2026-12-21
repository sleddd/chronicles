/**
 * Every message in what the model reads is headed by when it was sent ("[Monday, December 21, 1:47 PM] ",
 * util/time.ts sentAt), its replies too, so a model may start its own reply with one. This takes such a
 * heading off the very start of the reply as it streams; anything else starting with "[" goes through.
 */

/** A sent-at heading, whole (util/time.ts sentAt, without its trailing space) */
const SENT_AT = /^\[[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{1,2}:\d{2} [AP]M\]$/;
/** Longer than any heading: past this with no "]", it isn't one */
const LONGEST = 48;

export class SentAtFilter {
  private held = '';
  private done: boolean;

  /** `atReplyStart`: this call's text opens the reply (a call after a tool round never does). */
  constructor(atReplyStart = true) {
    this.done = !atReplyStart;
  }

  push(chunk: string): string {
    if (this.done) return chunk;
    this.held += chunk;
    const text = this.held.trimStart();
    if (!text) return '';
    if (!text.startsWith('[')) return this.release(this.held);
    const close = text.indexOf(']');
    if (close < 0) return text.length > LONGEST ? this.release(this.held) : '';
    const heading = text.slice(0, close + 1);
    return this.release(SENT_AT.test(heading) ? text.slice(close + 1).trimStart() : this.held);
  }

  /** The call ended: whatever is still held. */
  finish(): string {
    return this.release(this.held);
  }

  private release(text: string): string {
    this.done = true;
    this.held = '';
    return text;
  }
}
