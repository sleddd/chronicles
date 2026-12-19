/**
 * Texts Chronicles already sends, ported verbatim so Sam sends the same:
 *  - SAFE_CONVERSATION_RULES: client/src/utils/chatSafety.ts, added when the app's safety
 *    screening found risk in the message (TurnInput.touchesRisk);
 *  - PII_PLACEHOLDER_NOTE: client/src/utils/piiRedact.ts, added when the shield replaced anything.
 */

// The safety rules now live in shared/src/ai/safety.ts (one text for the chat and Sam)
export { SAFE_CONVERSATION_RULES } from '@chronicles/shared';

export const PII_PLACEHOLDER_NOTE =
  'Some personal details in this request were replaced with placeholders such as [PERSON_1], [PHONE_1] or [ADDRESS_1]. ' +
  'Where you need one, write the placeholder exactly as it is. Never guess what a placeholder stands for, and never make up a name, number or address in its place.';
