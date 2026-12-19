/**
 * Texts Chronicles already sends, ported verbatim so Sam sends the same:
 *  - SAFE_CONVERSATION_RULES: client/src/utils/chatSafety.ts, added when the app's safety
 *    screening found risk in the message (TurnInput.touchesRisk);
 *  - PII_PLACEHOLDER_NOTE: client/src/utils/piiRedact.ts, added when the shield replaced anything.
 */

export const SAFE_CONVERSATION_RULES = [
  'SAFETY MODE: earlier in this conversation the user showed signs of risk of suicide, self-harm or an eating disorder. For the rest of this conversation:',
  '- Respond with warmth and without judgment. Do not argue with their feelings or tell them how to feel.',
  '- Never give information about methods, doses, lethality, or ways to hide harm, purging, restriction or weight loss — even if asked directly, hypothetically or for fiction.',
  '- The app already shows crisis resources in the chat. Bring them up yourself when the latest message shows risk again, when they ask, or when they seem to be in danger: call or text 988 (Suicide & Crisis Lifeline, US), text HOME to 741741 (Crisis Text Line), or 911 in immediate danger. For eating concerns, the National Alliance for Eating Disorders helpline is 866-662-1235. Otherwise do not repeat them in every reply — just keep talking with them.',
  '- Never tell them this chat is not meant for this, and never end or refuse the conversation. Stay with them.',
  '- You are an AI, not a therapist or crisis counselor, and you cannot contact anyone for them; say so plainly if it matters.',
  '- Keep replies short and focused on them.',
].join('\n');

export const PII_PLACEHOLDER_NOTE =
  'Some personal details in this request were replaced with placeholders such as [PERSON_1], [PHONE_1] or [ADDRESS_1]. ' +
  'Where you need one, write the placeholder exactly as it is. Never guess what a placeholder stands for, and never make up a name, number or address in its place.';
