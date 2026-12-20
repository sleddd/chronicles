import { describe, it, expect, afterEach, vi } from 'vitest';
import { installFakeSmith, type FakeSmith } from '../../test/fakeSmith.js';
import { isNativeApp, nativeHas, onNativeEvent, startNativeBridge } from '../../services/nativeBridge.js';
import {
  biometricStatus, biometricSaveSecret, biometricReadSecret, biometricClear, biometricName,
  replaceAllReminders, reminderPermission, startNativeSpeech, stopNativeSpeech, onNativeSpeech,
  playHaptic, openShareSheet, openExternalLink, reportRoute, onNativeNavigate, onAppForeground,
} from '../../services/nativeFeatures.js';
import { applyNativePlatformAttributes } from '../../services/nativePlatform.js';
import { passkeysAvailable } from '../../services/passkeys.js';

let smith: FakeSmith | null = null;
afterEach(() => {
  smith?.remove();
  smith = null;
  delete document.documentElement.dataset.native;
  delete document.documentElement.dataset.nativeTabs;
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the typed bridge calls, inside Smith', () => {
  it('sends each method with the contract’s parameters and resolves with Smith’s answer', async () => {
    smith = installFakeSmith({
      handlers: {
        'biometric.status': () => ({ available: true, kind: 'faceID', enrolled: true }),
        'biometric.saveSecret': () => ({ secret: 'c2VjcmV0' }),
        'biometric.readSecret': () => ({ secret: 'c2VjcmV0' }),
        'reminders.replaceAll': params => ({ scheduled: (params.items as unknown[]).length, permission: 'granted' }),
        'reminders.permission': () => 'granted',
      },
    });
    expect(isNativeApp()).toBe(true);
    await expect(biometricStatus()).resolves.toEqual({ available: true, kind: 'faceID', enrolled: true });
    await expect(biometricSaveSecret()).resolves.toEqual({ secret: 'c2VjcmV0' });
    await expect(biometricReadSecret()).resolves.toEqual({ secret: 'c2VjcmV0' });
    await biometricClear();
    const items = [{ id: 'a', title: 'Vitamin D', fireAt: '2026-12-20T08:00:00.000Z' }];
    await expect(replaceAllReminders(items)).resolves.toEqual({ scheduled: 1, permission: 'granted' });
    await expect(reminderPermission()).resolves.toBe('granted');
    await startNativeSpeech();
    await stopNativeSpeech();
    await openShareSheet({ url: 'https://mydailychronicles.com/share/abc' });
    await openExternalLink('https://example.com/');
    playHaptic();
    reportRoute('/journal');
    await flush();
    expect(smith.posted.map(call => [call.method, call.params])).toEqual([
      ['biometric.status', {}],
      ['biometric.saveSecret', {}],
      ['biometric.readSecret', {}],
      ['biometric.clear', {}],
      ['reminders.replaceAll', { items }],
      ['reminders.permission', {}],
      ['speech.start', {}],
      ['speech.stop', {}],
      ['share.open', { url: 'https://mydailychronicles.com/share/abc' }],
      ['links.open', { url: 'https://example.com/' }],
      ['haptics.play', { style: 'light' }],
      ['nav.setRoute', { route: '/journal' }],
    ]);
  });

  it('rejects with Smith’s error', async () => {
    smith = installFakeSmith({ handlers: { 'biometric.readSecret': () => { throw new Error('cancelled'); } } });
    await expect(biometricReadSecret()).rejects.toThrow('cancelled');
  });

  it('does not call a feature this build of Smith does not offer', async () => {
    smith = installFakeSmith({ features: ['tabs'] });
    expect(nativeHas('haptics')).toBe(false);
    playHaptic('success');
    await expect(biometricStatus()).rejects.toThrow();
    await expect(replaceAllReminders([])).rejects.toThrow();
    await flush();
    expect(smith.posted).toEqual([]);
  });

  it('hands speech events to their handlers', () => {
    smith = installFakeSmith();
    const heard: string[] = [];
    const stop = onNativeSpeech({ partial: text => heard.push(`partial:${text}`), final: text => heard.push(`final:${text}`), error: error => heard.push(`error:${error.message}`) });
    smith.emit('speech.partial', { text: 'add a' });
    smith.emit('speech.final', { text: 'add a task' });
    smith.emit('speech.error', { message: 'Microphone denied' });
    stop();
    smith.emit('speech.final', { text: 'after stopping' });
    expect(heard).toEqual(['partial:add a', 'final:add a task', 'error:Microphone denied']);
  });

  it('navigates on nav.go to an app path only', () => {
    smith = installFakeSmith();
    const navigate = vi.fn();
    const stop = onNativeNavigate(navigate);
    smith.emit('nav.go', { route: '/assistant' });
    smith.emit('nav.go', { route: 'https://elsewhere.example/' });
    smith.emit('nav.go', { route: '//elsewhere.example/' });
    stop();
    expect(navigate.mock.calls).toEqual([['/assistant']]);
  });

  it('keeps a nav.go that arrives before anything listens, once the receivers are started', () => {
    smith = installFakeSmith();
    startNativeBridge();
    smith.emit('nav.go', { route: '/journal' });
    smith.emit('nav.go', { route: '/menu' });
    const navigate = vi.fn();
    onNativeNavigate(navigate);
    expect(navigate.mock.calls).toEqual([['/menu']]);
    // Handed over once
    onNativeNavigate(navigate);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('tells listeners when Smith comes to the front', () => {
    smith = installFakeSmith();
    const listener = vi.fn();
    onAppForeground(listener);
    smith.emit('app.foreground');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('marks the platform and the native tab bar on <html>', () => {
    smith = installFakeSmith({ platform: 'ipados', features: ['tabs'] });
    applyNativePlatformAttributes();
    expect(document.documentElement.dataset.native).toBe('ipados');
    expect(document.documentElement.dataset.nativeTabs).toBe('');
  });

  it('offers no passkeys inside Smith (its scheme can’t be a passkey’s site), as a browser still does', async () => {
    const globals = globalThis as unknown as { PublicKeyCredential?: unknown };
    const hadCredentials = 'credentials' in navigator;
    globals.PublicKeyCredential = class {};
    if (!hadCredentials) Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
    try {
      await expect(passkeysAvailable()).resolves.toBe(true);
      smith = installFakeSmith();
      await expect(passkeysAvailable()).resolves.toBe(false);
    } finally {
      delete globals.PublicKeyCredential;
      if (!hadCredentials) delete (navigator as unknown as { credentials?: unknown }).credentials;
    }
  });

  it('names Touch ID on the Mac', () => {
    smith = installFakeSmith({ platform: 'macos' });
    expect(biometricName(null)).toBe('Touch ID');
    expect(biometricName('faceID')).toBe('Face ID');
  });
});

describe('in a browser (no Smith)', () => {
  it('none of the native paths run', async () => {
    const postMessage = vi.fn();
    // A webkit handler alone (another WebKit host) is not Smith
    (window as unknown as { webkit?: unknown }).webkit = { messageHandlers: { smith: { postMessage } } };
    try {
      expect(isNativeApp()).toBe(false);
      startNativeBridge();
      expect((window as unknown as { __smithReply?: unknown }).__smithReply).toBeUndefined();
      expect((window as unknown as { __smithEvent?: unknown }).__smithEvent).toBeUndefined();
      playHaptic();
      reportRoute('/dashboard');
      await expect(biometricStatus()).rejects.toThrow();
      await expect(replaceAllReminders([])).rejects.toThrow();
      await expect(openExternalLink('https://example.com/')).rejects.toThrow();
      await expect(openShareSheet({ url: 'https://example.com/' })).rejects.toThrow();
      await expect(startNativeSpeech()).rejects.toThrow();
      await biometricClear();
      await stopNativeSpeech();
      const navigate = vi.fn();
      onNativeNavigate(navigate)();
      onNativeEvent('app.foreground', navigate)();
      applyNativePlatformAttributes();
      expect(document.documentElement.dataset.native).toBeUndefined();
      expect(document.documentElement.dataset.nativeTabs).toBeUndefined();
      await flush();
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { webkit?: unknown }).webkit;
    }
  });
});
