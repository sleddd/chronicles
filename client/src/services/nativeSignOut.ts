import { forgetDeviceUnlock } from './deviceUnlock.js';
import { remindersAvailable, replaceAllReminders } from './nativeFeatures.js';

/**
 * Sign out inside Smith, the native app: what Smith keeps for the person goes
 * with them. The Face ID / Touch ID wrap and Smith's device secret are deleted,
 * and the scheduled reminders (titles from their journal) are taken off the
 * device. An idle timeout or a locked app keeps both: that is the same person
 * coming back. Never throws.
 */
export async function forgetThisDeviceInApp(): Promise<void> {
  await forgetDeviceUnlock().catch(() => {});
  if (remindersAvailable()) await replaceAllReminders([]).catch(() => { /* Smith clears them at its own sign-out too */ });
}
