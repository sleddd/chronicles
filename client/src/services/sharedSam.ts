/*
 * The one Sam a signed-in, unlocked tab shares (hooks/useSam.tsx makes it): the chat, the assistant's page and
 * the daily summary use the same instance, and so the same shield and its placeholder table. Kept here, apart
 * from the hook, so that ending the session (EncryptionContext's dropDecryptedState) can drop it without
 * pulling Sam into the app's first load. Type-only import: nothing of Sam is loaded by this file.
 */
import type { Sam } from '@chronicles/sam';

export interface SharedSamEntry {
  encryptBytes: unknown;
  decryptBytes: unknown;
  accountUserId: string | null;
  sam: Sam;
}

let shared: SharedSamEntry | null = null;
/** Counts sessions ended: a hook holding a Sam from before makes a new one once this moves on. */
let session = 0;

export const sharedSamEntry = (): SharedSamEntry | null => shared;
export const sharedSamSession = (): number => session;

export function keepSharedSam(entry: SharedSamEntry): void {
  shared = entry;
}

/** Lock or sign-out: the shared Sam and its placeholder table (names held in memory) are dropped. */
export function resetSharedSam(): void {
  shared = null;
  session++;
}
