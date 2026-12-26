import { showFlash } from './flashNotice.js';

/**
 * Waits for a save and says so when it didn't work, whichever way it failed: a rejection, or the
 * `false` / `null` that useSaveFields and useCreateEntry answer. True once saved, so the caller
 * can put typed text back when it isn't.
 */
export async function trySave(saving: unknown, message = 'That didn’t save. Try again.'): Promise<boolean> {
  try {
    const result = await saving;
    if (result !== false && result !== null) return true;
  } catch (err) {
    console.error('Save failed:', err instanceof Error ? err.message : 'unknown error');
  }
  showFlash(message);
  return false;
}
