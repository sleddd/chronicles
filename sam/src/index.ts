/**
 * Sam, the assistant: stateless turn-in/turn-out. `createSam(host)` returns the assistant for
 * one app; every call reads what it needs through the host. Plan: docs/SAM_HARNESS_PLAN.md.
 */
export * from './contract.js';
export { createSam } from './sam.js';
