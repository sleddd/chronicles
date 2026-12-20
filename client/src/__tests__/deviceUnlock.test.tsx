import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { encryptionService } from '@shared/crypto/encryptionService.js';
import { EncryptionProvider, useEncryption, type KeySource } from '../contexts/EncryptionContext.js';
import { installFakeSmith, type FakeSmith } from '../test/fakeSmith.js';
import {
  DEVICE_UNLOCK_STORE, decodeDeviceSecret, deviceAccountId, deviceWrapCredentialId, pruneDeviceWraps, readDeviceWraps,
} from '../services/deviceUnlock.js';

/*
 * Face ID / Touch ID unlock inside Smith (services/deviceUnlock.ts), with real
 * crypto and a fake Smith: the master key wrapped the way a passkey wraps it,
 * kept on the device, locked and opened again; wraps for another key or account
 * refused and deleted; and nothing of it in a browser.
 */

const fakeAuth = {
  user: { email: 'pat@example.com', username: 'pat', totpEnabled: false } as { email: string; username: string; totpEnabled: boolean } | null,
  isLoading: false,
  endSession: vi.fn(async () => {}),
  dropUser: vi.fn(),
};
vi.mock('../contexts/AuthContext.js', () => ({ useOptionalAuth: () => fakeAuth }));

let onKeylessPage = true;
vi.mock('../services/keyHandoff.js', () => ({
  holdKey: () => () => {},
  keyHolderExists: async () => false,
  requestKey: async () => null,
  keylessPage: () => onKeylessPage,
}));

const mockClaimBrowserFor = vi.fn(async (..._args: unknown[]) => false);
vi.mock('../services/browserData.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/browserData.js')>()),
  claimBrowserFor: (...args: unknown[]) => mockClaimBrowserFor(...args),
}));

const mockRekeyStatus = vi.fn(async () => ({ pending: false }) as Record<string, unknown>);
const mockSealedTopicSamples = vi.fn(async () => [] as { id: number; payload: string; iv: string }[]);
vi.mock('../services/api.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/api.js')>()),
  auth: { rekeyStatus: () => mockRekeyStatus(), rekeyClaim: async () => ({ pending: false, claimed: false }), passkeysAccepted: async () => ({ credentialIds: [] }) },
  sealedTopicSamples: () => mockSealedTopicSamples(),
}));

const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(EncryptionProvider, null, children);

/** A master key and a passkey wrap of it: the sign-in that comes before Face ID is turned on */
async function signedInJournal() {
  const masterKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const wrap = { credentialId: 'passkey-1', ...(await encryptionService.wrapForPasskey(masterKey, prf, 'passkey-1')) };
  return { masterKey, prf, wrap };
}

let smith: FakeSmith | null = null;
let deviceSecret: string | null = null;

function smithWithBiometrics(): FakeSmith {
  deviceSecret = null;
  return installFakeSmith({
    handlers: {
      'biometric.status': () => ({ available: true, kind: 'faceID', enrolled: true }),
      'biometric.saveSecret': () => {
        deviceSecret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
        return { secret: deviceSecret };
      },
      'biometric.readSecret': () => {
        if (!deviceSecret) throw new Error('notFound');
        return { secret: deviceSecret };
      },
      'biometric.clear': () => { deviceSecret = null; return {}; },
    },
  });
}

async function unlockedWithFaceIdOn() {
  const journal = await signedInJournal();
  const hook = renderHook(() => useEncryption(), { wrapper });
  await act(async () => { await hook.result.current.unlockWithPasskey(journal.prf, journal.wrap); });
  expect(hook.result.current.isUnlocked).toBe(true);
  const source: KeySource = { kind: 'passkey', prf: journal.prf, wrap: journal.wrap };
  await act(async () => { await hook.result.current.enableDeviceUnlock(source); });
  return { hook, journal };
}

beforeEach(() => {
  localStorage.clear();
  onKeylessPage = true;
  fakeAuth.user = { email: 'pat@example.com', username: 'pat', totpEnabled: false };
  fakeAuth.endSession.mockClear();
  fakeAuth.dropUser.mockClear();
  mockClaimBrowserFor.mockClear();
  mockRekeyStatus.mockResolvedValue({ pending: false });
  mockSealedTopicSamples.mockResolvedValue([]);
});
afterEach(() => {
  smith?.remove();
  smith = null;
});

describe('Face ID unlock inside Smith', () => {
  it('wraps the master key under Smith’s device secret, kept on this device only', async () => {
    smith = smithWithBiometrics();
    const { journal } = await unlockedWithFaceIdOn();
    const wraps = readDeviceWraps();
    expect(wraps).toHaveLength(1);
    expect(wraps[0].account).toBe(await deviceAccountId('pat@example.com'));
    expect(JSON.stringify(wraps)).not.toContain('pat@example.com');
    expect(smith.calls('biometric.saveSecret')).toHaveLength(1);
    // The same wrap the passkey path makes, opened with the device secret and its own id
    const opened = await encryptionService.extractableFromPasskey(decodeDeviceSecret(deviceSecret), wraps[0].wrappedMK, wraps[0].wrapIv, deviceWrapCredentialId(wraps[0].wrapId));
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', opened));
    expect(raw).toEqual(new Uint8Array(await crypto.subtle.exportKey('raw', journal.masterKey)));
  });

  it('locks instead of ending the session, and Face ID opens it again', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    await waitFor(() => {
      let locked = false;
      act(() => { locked = hook.result.current.lockToDevice(); });
      expect(locked).toBe(true);
    });
    expect(hook.result.current.deviceLocked).toBe(true);
    expect(hook.result.current.isUnlocked).toBe(false);
    expect(fakeAuth.endSession).not.toHaveBeenCalled();
    await act(async () => { await hook.result.current.unlockWithDevice(); });
    expect(hook.result.current.isUnlocked).toBe(true);
    expect(hook.result.current.deviceLocked).toBe(false);
    expect(smith.calls('biometric.readSecret')).toHaveLength(1);
  });

  it('shows the lock (not sign-in) when the app starts with a live session and a wrap here', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    hook.unmount();
    onKeylessPage = false;
    const restarted = renderHook(() => useEncryption(), { wrapper });
    await waitFor(() => expect(restarted.result.current.deviceLocked).toBe(true));
    expect(restarted.result.current.isRestoring).toBe(false);
    expect(fakeAuth.endSession).not.toHaveBeenCalled();
    await act(async () => { await restarted.result.current.unlockWithDevice(); });
    expect(restarted.result.current.isUnlocked).toBe(true);
  });

  it('refuses and deletes a wrap whose key the journal has left', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    act(() => { hook.result.current.clearKey(); });
    // The server's sealed topics are under another key now (re-encrypted on another device)
    const otherKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const sealed = await encryptionService.encryptRecord(otherKey, 'topic', '12', { name: 'Health', icon: null });
    mockSealedTopicSamples.mockResolvedValue([{ id: 12, payload: sealed.payload, iv: sealed.iv }]);
    await expect(act(async () => { await hook.result.current.unlockWithDevice(); })).rejects.toThrow(/new key/);
    expect(hook.result.current.isUnlocked).toBe(false);
    expect(readDeviceWraps()).toEqual([]);
    await waitFor(() => expect(smith!.calls('biometric.clear')).toHaveLength(1));
  });

  it('refuses while a re-encryption is under way', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    act(() => { hook.result.current.clearKey(); });
    mockRekeyStatus.mockResolvedValue({ pending: true });
    await expect(act(async () => { await hook.result.current.unlockWithDevice(); })).rejects.toThrow(/re-encrypted/);
    expect(readDeviceWraps()).toEqual([]);
  });

  it('keeps the wrap when the person cancels Face ID', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    act(() => { hook.result.current.clearKey(); });
    smith.answer('biometric.readSecret', () => { throw new Error('cancelled'); });
    await expect(act(async () => { await hook.result.current.unlockWithDevice(); })).rejects.toThrow(/Not unlocked/);
    expect(readDeviceWraps()).toHaveLength(1);
  });

  it('ignores a wrap made for another account', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    act(() => { hook.result.current.clearKey(); });
    fakeAuth.user = { email: 'sam@example.com', username: 'sam', totpEnabled: false };
    hook.rerender();
    await expect(act(async () => { await hook.result.current.unlockWithDevice(); })).rejects.toThrow(/isn’t on for this account/);
    expect(smith.calls('biometric.readSecret')).toHaveLength(0);
  });

  it('turning it off deletes the wrap and Smith’s secret', async () => {
    smith = smithWithBiometrics();
    const { hook } = await unlockedWithFaceIdOn();
    await act(async () => { await hook.result.current.disableDeviceUnlock(); });
    expect(localStorage.getItem(DEVICE_UNLOCK_STORE)).toBeNull();
    expect(smith.calls('biometric.clear')).toHaveLength(1);
    expect(hook.result.current.lockToDevice()).toBe(false);
  });

  it('prunes wraps of other accounts and older keys', () => {
    const wrap = (account: string, keyMark: string) => ({ account, keyMark, wrapId: '0'.repeat(32), wrappedMK: 'x', wrapIv: 'y', createdAt: '2026-12-19T00:00:00.000Z' });
    localStorage.setItem(DEVICE_UNLOCK_STORE, JSON.stringify([wrap('a'.repeat(64), 'b'.repeat(64)), wrap('c'.repeat(64), 'd'.repeat(64))]));
    expect(pruneDeviceWraps('a'.repeat(64), 'e'.repeat(64))).toBe(true);
    expect(readDeviceWraps()).toEqual([]);
  });
});

describe('in a browser (no Smith)', () => {
  it('never locks, offers or reads a device wrap, and a reload with no key ends the session as before', async () => {
    const journal = await signedInJournal();
    const hook = renderHook(() => useEncryption(), { wrapper });
    await act(async () => { await hook.result.current.unlockWithPasskey(journal.prf, journal.wrap); });
    expect(hook.result.current.lockToDevice()).toBe(false);
    expect(hook.result.current.deviceLocked).toBe(false);
    await expect(hook.result.current.enableDeviceUnlock({ kind: 'passkey', prf: journal.prf, wrap: journal.wrap })).rejects.toThrow();
    expect(localStorage.getItem(DEVICE_UNLOCK_STORE)).toBeNull();
    hook.unmount();
    onKeylessPage = false;
    const reloaded = renderHook(() => useEncryption(), { wrapper });
    await waitFor(() => expect(fakeAuth.endSession).toHaveBeenCalledTimes(1));
    expect(reloaded.result.current.deviceLocked).toBe(false);
  });
});
