/**
 * Sam, the assistant: stateless turn-in/turn-out. `createSam(host)` returns the assistant for
 * one app; every call reads what it needs through the host. Plan: docs/SAM_HARNESS_PLAN.md.
 */
export * from './contract.js';
export { createSam } from './sam.js';
/** The move to the AI data key on its own, over just the store's part of a host (a re-encryption runs it with the app shut). */
export { moveToAiKey, type MoveToAiKeyOptions } from './store/moveToAiKey.js';
/** The voice styles for the app's picker ("How {name} speaks"): "No set voice", then the library's voices; the id goes in the assistant's `voiceStyle`. */
export { FAMILIAR_EXPRESSIVE_ID, NO_VOICE_STYLE_ID, voiceStyles, type VoiceStyleOption } from './prompts/voiceStyles.js';
