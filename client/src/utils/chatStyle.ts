/**
 * House style for the AI chat (banned words/phrases, the emoji cap, the one-time rewrite): kept in
 * shared/src/ai/chatStyle.ts, unchanged, so the assistant's Standard mode uses exactly the same rules.
 */
export { BANNED_PHRASES, MAX_EMOJIS, findBanned, scrubBanned, limitEmojis, rewriteInstruction } from '@shared/ai/chatStyle.js';
