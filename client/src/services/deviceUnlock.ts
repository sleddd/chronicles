import { biometricAvailable, biometricClear, biometricStatus } from './nativeFeatures.js';
import { isNativeApp } from './nativeBridge.js';

/*
 * Face ID / Touch ID unlock inside Smith, the native app.
 *
 * It works the way a passkey's wrap does (services/passkeys.ts), with Smith in the
 * authenticator's place. Smith makes a device secret (32 random bytes) and keeps it
 * in the Keychain behind biometrics (`biometric.saveSecret` / `readSecret`). The
 * master key is wrapped under a key derived from that secret by the passkey path's
 * own code (encryptionService.wrapForPasskey: HKDF, then AES-GCM with the wrap's id
 * in the AAD), under an id of its own ("smith-device:<random>"). The wrap is kept
 * here, on this device only, and is never sent to the server. Like the passkey
 * secret, the device secret is zeroed as soon as the key is open.
 *
 * Each wrap is tagged with the account (a hash of its email) and the key it holds
 * (the key's owner mark, services/browserData.ts). A wrap for another account or an
 * older key is never used: it is deleted (EncryptionContext). Re-encrypting the
 * journal and signing out delete the wraps (and Smith's secret), as they remove
 * passkeys; a wipe of what this device stores (browserData.wipeBrowserData) takes
 * them too.
 *
 * Signed in and unlocked are one state in a browser. Inside Smith, with a wrap for
 * the account, the session can instead be locked: the key and everything decrypted
 * leave memory, the session stays, and Face ID / Touch ID opens it again (the idle
 * timeout and an app restart lock rather than end the session there). Once the
 * server has ended the session (two hours without a request), the password is
 * needed again.
 */

export const DEVICE_UNLOCK_STORE = 'chronicles.device-unlock-v1';
const ID_PREFIX = 'smith-device:';
const HEX_SHAPE = /^[0-9a-f]{64}$/;

export interface DeviceWrap {
  /** Whose: a hash of the account's email (deviceAccountId) */
  account: string;
  /** Which key it holds: that key's owner mark (browserData.ownerMark of its account tag) */
  keyMark: string;
  /** Random; in the wrap's AAD (deviceWrapCredentialId) */
  wrapId: string;
  wrappedMK: string;
  wrapIv: string;
  createdAt: string;
}

const isDeviceWrap = (value: unknown): value is DeviceWrap => {
  const record = value as Record<string, unknown> | null;
  return !!record && typeof record === 'object'
    && typeof record.account === 'string' && HEX_SHAPE.test(record.account)
    && typeof record.keyMark === 'string' && HEX_SHAPE.test(record.keyMark)
    && typeof record.wrapId === 'string' && /^[0-9a-f]{32}$/.test(record.wrapId)
    && typeof record.wrappedMK === 'string' && record.wrappedMK.length > 0
    && typeof record.wrapIv === 'string' && record.wrapIv.length > 0
    && typeof record.createdAt === 'string';
};

/** An account's id for its wraps: never the email itself. */
export async function deviceAccountId(email: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`chronicles:device-unlock:v1:${email.trim().toLowerCase()}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The id the wrap is bound to, in the place of a passkey's credential id. */
export const deviceWrapCredentialId = (wrapId: string): string => `${ID_PREFIX}${wrapId}`;

export function newWrapId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function readDeviceWraps(): DeviceWrap[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DEVICE_UNLOCK_STORE) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isDeviceWrap) : [];
  } catch {
    return [];
  }
}

function writeDeviceWraps(wraps: DeviceWrap[]): void {
  try {
    if (wraps.length) localStorage.setItem(DEVICE_UNLOCK_STORE, JSON.stringify(wraps));
    else localStorage.removeItem(DEVICE_UNLOCK_STORE);
  } catch { /* storage unavailable: no Face ID unlock, the password still works */ }
}

export function deviceWrapFor(account: string): DeviceWrap | null {
  return readDeviceWraps().find(wrap => wrap.account === account) ?? null;
}

/** Keeps one wrap: an account has one at a time here, and any other account's goes (one person's device). */
export function saveDeviceWrap(wrap: DeviceWrap): void {
  writeDeviceWraps([wrap]);
}

/**
 * The key `keyMark` just opened for `account`: every wrap that isn't that key's
 * for that account is deleted (another account's, or a key the journal has left).
 * True when one was deleted.
 */
export function pruneDeviceWraps(account: string, keyMark: string): boolean {
  const wraps = readDeviceWraps();
  const kept = wraps.filter(wrap => wrap.account === account && wrap.keyMark === keyMark);
  if (kept.length === wraps.length) return false;
  writeDeviceWraps(kept);
  return true;
}

/** Deletes the wraps on this device, and Smith's device secret. */
export async function forgetDeviceUnlock(): Promise<void> {
  writeDeviceWraps([]);
  await biometricClear().catch(() => { /* Smith's secret opens nothing without a wrap */ });
}

/** The device secret from Smith, as bytes. Throws unless it is exactly 32 bytes. */
export function decodeDeviceSecret(secret: unknown): Uint8Array {
  if (typeof secret !== 'string') throw new DeviceUnlockError('Smith gave no device secret.');
  let binary: string;
  try { binary = atob(secret); } catch { throw new DeviceUnlockError('Smith gave a device secret that isn’t base64.'); }
  if (binary.length !== 32) throw new DeviceUnlockError('Smith gave a device secret of the wrong length.');
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export class DeviceUnlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceUnlockError';
  }
}

/** Smith answered that it holds no device secret (deleted, or biometrics were changed). */
export function secretIsGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /notFound|not found|no secret|invalidated/i.test(message);
}

/** Inside Smith, on a device whose Face ID / Touch ID is set up: can the unlock be offered? */
export async function deviceUnlockSupported(): Promise<boolean> {
  if (!isNativeApp() || !biometricAvailable()) return false;
  try {
    const status = await biometricStatus();
    return status.available === true && status.enrolled === true && status.kind !== 'none';
  } catch {
    return false;
  }
}

/** Is there a wrap for this account here (inside Smith, with biometrics offered)? */
export async function deviceUnlockReadyFor(email: string | null | undefined): Promise<boolean> {
  if (!email || !isNativeApp() || !biometricAvailable()) return false;
  return deviceWrapFor(await deviceAccountId(email)) !== null;
}
