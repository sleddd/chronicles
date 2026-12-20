/**
 * Screening what the assistant wrote before it shows or is read aloud (the chat's replies, letters), and
 * stored replies shown again. The rules are the chat's (utils/chatSafety.ts):
 *  - a finished reply: the local patterns first; the classifier reviews only text that touches these
 *    subjects, and if that review fails the text is withheld (fail closed);
 *  - a stored reply shown again (Chats, the Conversations tab): the patterns only, with no model call.
 */
import { classifyReply } from './aiAssistant.js';
import { replyNeedsReview, replyPatternScreen, type RiskKind } from '../utils/chatSafety.js';

/** Shown in place of a reply (or letter) held back */
export const WITHHELD_REPLY = 'This reply was withheld because it wasn’t safe to show.';

/**
 * The kind of harm in a finished reply, or null when it may show. `askedFor` is what the person wrote that
 * it answers; `failClosedAs` is the kind given when the classifier can't be asked.
 */
export async function screenFinishedReply(reply: string, askedFor: string, failClosedAs: RiskKind = 'suicide'): Promise<RiskKind | null> {
  const byPattern = replyPatternScreen(reply);
  if (byPattern) return byPattern;
  if (!replyNeedsReview(reply)) return null;
  return classifyReply(reply, askedFor).catch(() => failClosedAs);
}

/** A stored reply shown again: held back when the patterns find harm in it */
export const storedReplyWithheld = (reply: string): boolean => replyPatternScreen(reply) !== null;
