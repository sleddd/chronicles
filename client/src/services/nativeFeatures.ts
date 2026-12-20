/*
 * Typed calls to Smith's native features, built on the bridge (nativeBridge.ts).
 * The methods, parameters and events are the contract in docs/SMITH_REBUILD_PLAN.md
 * ("The bridge"). Apple Health (`health.*`) has its own module.
 *
 * Every call checks that Smith offers the feature first. In a browser nothing here
 * reaches the bridge: the `…Available()` checks are false, the calls that only tell
 * Smith something do nothing, and the ones that need an answer reject.
 */
import { callNative, isNativeApp, nativeHas, nativeInfo, NativeBridgeError, onNativeEvent } from './nativeBridge.js';

/** The feature names Smith lists in `smithNative.features`. */
export const NATIVE_FEATURE = {
  biometric: 'biometric',
  reminders: 'reminders',
  speech: 'speech',
  haptics: 'haptics',
  share: 'share',
  tabs: 'tabs',
  audio: 'audio',
} as const;

const notOffered = (feature: string) => Promise.reject(new NativeBridgeError(`Smith doesn't offer ${feature} here`));

// ── Face ID / Touch ID ───────────────────────────────────────────────────────

export type BiometricKind = 'faceID' | 'touchID' | 'none';

export interface BiometricStatus {
  available: boolean;
  kind: BiometricKind;
  enrolled: boolean;
}

/** The device secret Smith keeps behind biometrics: 32 random bytes, base64. */
export interface BiometricSecret {
  secret: string;
}

export const biometricAvailable = (): boolean => nativeHas(NATIVE_FEATURE.biometric);

export function biometricStatus(): Promise<BiometricStatus> {
  if (!biometricAvailable()) return notOffered('Face ID or Touch ID');
  return callNative<BiometricStatus>('biometric.status');
}

/** Smith makes a new device secret, keeps it behind biometrics, and returns it. */
export function biometricSaveSecret(): Promise<BiometricSecret> {
  if (!biometricAvailable()) return notOffered('Face ID or Touch ID');
  return callNative<BiometricSecret>('biometric.saveSecret');
}

/** Smith asks for Face ID / Touch ID and returns the device secret. */
export function biometricReadSecret(): Promise<BiometricSecret> {
  if (!biometricAvailable()) return notOffered('Face ID or Touch ID');
  return callNative<BiometricSecret>('biometric.readSecret');
}

/** Smith deletes the device secret. */
export function biometricClear(): Promise<void> {
  if (!biometricAvailable()) return Promise.resolve();
  return callNative('biometric.clear').then(() => undefined);
}

/** "Face ID" or "Touch ID", for labels. */
export function biometricName(kind: BiometricKind | null | undefined): string {
  if (kind === 'touchID') return 'Touch ID';
  if (kind === 'faceID') return 'Face ID';
  // Not known yet: the Mac has Touch ID, iPhone and iPad have Face ID (or Touch ID on older ones)
  return nativeInfo()?.platform === 'macos' ? 'Touch ID' : 'Face ID';
}

// ── Local notifications for reminders ────────────────────────────────────────

export interface NativeReminder {
  id: string;
  title: string;
  body?: string;
  /** ISO 8601 */
  fireAt: string;
}

export type NotificationPermission = 'granted' | 'denied' | 'notDetermined';

export const remindersAvailable = (): boolean => nativeHas(NATIVE_FEATURE.reminders);

/** Replaces every reminder Smith has scheduled with these. */
export function replaceAllReminders(items: NativeReminder[]): Promise<{ scheduled: number; permission: NotificationPermission }> {
  if (!remindersAvailable()) return notOffered('reminders');
  return callNative('reminders.replaceAll', { items });
}

export function reminderPermission(): Promise<NotificationPermission> {
  if (!remindersAvailable()) return notOffered('reminders');
  return callNative<NotificationPermission>('reminders.permission');
}

/** Fired on window once notifications are allowed, so the schedule is sent again at once. */
export const REMINDER_PERMISSION_EVENT = 'chronicles:reminder-permission';

/**
 * Asks iOS for notification permission: only ever from the person's own tap (Settings), never
 * on its own. A system prompt appearing by itself mid-touch crashed the iPad's web view
 * (19 Dec 2026), and asking unprompted is poor manners anyway.
 */
export async function requestReminderPermission(): Promise<NotificationPermission> {
  if (!remindersAvailable()) return notOffered('reminders');
  const permission = await callNative<NotificationPermission>('reminders.requestPermission');
  if (permission === 'granted' && typeof window !== 'undefined') window.dispatchEvent(new Event(REMINDER_PERMISSION_EVENT));
  return permission;
}

// ── Spoken replies, played by Smith ─────────────────────────────────────────

export const nativeAudioAvailable = (): boolean => nativeHas(NATIVE_FEATURE.audio);

/** Bytes as base64, in chunks (a spread of a whole clip would overflow the call stack). */
function base64Of(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/** Plays a clip (MP3) through Smith; resolves when it ends, or is stopped. */
export function playNativeAudio(audio: ArrayBuffer): Promise<void> {
  if (!nativeAudioAvailable()) return notOffered('audio playback');
  return callNative('audio.play', { data: base64Of(new Uint8Array(audio)) }).then(() => undefined);
}

export function stopNativeAudio(): void {
  if (!nativeAudioAvailable()) return;
  void callNative('audio.stop').catch(() => { /* nothing was playing */ });
}

// ── Speech to text ───────────────────────────────────────────────────────────

export const nativeSpeechAvailable = (): boolean => nativeHas(NATIVE_FEATURE.speech);

export function startNativeSpeech(): Promise<void> {
  if (!nativeSpeechAvailable()) return notOffered('speech recognition');
  return callNative('speech.start').then(() => undefined);
}

export function stopNativeSpeech(): Promise<void> {
  if (!nativeSpeechAvailable()) return Promise.resolve();
  return callNative('speech.stop').then(() => undefined);
}

export interface SpeechText { text: string }
export interface SpeechError { message?: string; code?: string }

/** Listens for Smith's speech events; returns the function that stops listening. */
export function onNativeSpeech(handlers: {
  partial?: (text: string) => void;
  final?: (text: string) => void;
  error?: (error: SpeechError) => void;
}): () => void {
  if (!nativeSpeechAvailable()) return () => {};
  const textOf = (payload: SpeechText | null | undefined) => (typeof payload?.text === 'string' ? payload.text : '');
  const stops = [
    handlers.partial ? onNativeEvent<SpeechText>('speech.partial', payload => handlers.partial!(textOf(payload))) : null,
    handlers.final ? onNativeEvent<SpeechText>('speech.final', payload => handlers.final!(textOf(payload))) : null,
    handlers.error ? onNativeEvent<SpeechError | string>('speech.error', payload => handlers.error!(typeof payload === 'string' ? { message: payload } : (payload ?? {}))) : null,
  ];
  return () => { for (const stop of stops) stop?.(); };
}

// ── Haptics ──────────────────────────────────────────────────────────────────

export type HapticStyle = 'light' | 'medium' | 'success' | 'warning';

/** A haptic tap inside Smith; nothing in a browser. Never throws. */
export function playHaptic(style: HapticStyle = 'light'): void {
  if (!nativeHas(NATIVE_FEATURE.haptics)) return;
  void callNative('haptics.play', { style }).catch(() => { /* a missed tap is not worth an error */ });
}

// ── Share sheet ──────────────────────────────────────────────────────────────

export const nativeShareAvailable = (): boolean => nativeHas(NATIVE_FEATURE.share);

export function openShareSheet(content: { text?: string; url?: string }): Promise<void> {
  if (!nativeShareAvailable()) return notOffered('sharing');
  const params: Record<string, unknown> = {};
  if (content.text) params.text = content.text;
  if (content.url) params.url = content.url;
  return callNative('share.open', params).then(() => undefined);
}

// ── Outside links ────────────────────────────────────────────────────────────

/** Opens a link in the system browser (Safari) or the app that handles it (mail, phone). */
export function openExternalLink(url: string): Promise<void> {
  if (!isNativeApp()) return notOffered('outside links');
  return callNative('links.open', { url }).then(() => undefined);
}

// ── Navigation and the native tab bar ────────────────────────────────────────

/** Tells Smith which page shows, so its tab bar marks the right tab. Nothing in a browser. */
export function reportRoute(route: string): void {
  if (!isNativeApp()) return;
  void callNative('nav.setRoute', { route }).catch(() => { /* the tab bar just keeps its last tab */ });
}

/**
 * The assistant's name and avatar, for Smith's Sam tab (`nav.setAssistant`). `art` is the
 * avatar picture's path inside the app (its look's picture, e.g. /assets/orb_wry_sphere-….webp),
 * or null for the standard drawn orb, which Smith draws itself. `state` is what it is doing
 * (the tab's avatar shows its rings while it listens), and `listeningOn` whether listening is
 * switched on (also while a reply is on its way).
 */
export function reportAssistant(assistant: {
  name: string; look: string; art: string | null;
  state: 'idle' | 'listening' | 'thinking'; listeningOn: boolean;
}): void {
  if (!isNativeApp()) return;
  void callNative('nav.setAssistant', assistant).catch(() => { /* the tab keeps its last look */ });
}

/** Whether the journal is open (signed in and unlocked): Smith shows its tab bar only then (`nav.setSignedIn`). */
export function reportSignedIn(signedIn: boolean): void {
  if (!isNativeApp()) return;
  void callNative('nav.setSignedIn', { signedIn }).catch(() => { /* the tab bar keeps its last state */ });
}

/** The assistant's tab was tapped in Smith (`assistant.tap`): the chat opens and listens. Returns the function that stops listening. */
export function onNativeAssistantTap(tapped: () => void): () => void {
  return onNativeEvent('assistant.tap', () => tapped());
}

/** The tab bar's plus was tapped in Smith (`entry.new`): a new entry starts. Returns the function that stops listening. */
export function onNativeNewEntry(start: () => void): () => void {
  return onNativeEvent('entry.new', () => start());
}

/** A tab was tapped in Smith: go to its route. Returns the function that stops listening. */
export function onNativeNavigate(navigate: (route: string) => void): () => void {
  return onNativeEvent<{ route?: unknown }>('nav.go', payload => {
    const route = payload?.route;
    // Only a path inside the app: never a full address or a protocol-relative one
    if (typeof route === 'string' && route.startsWith('/') && !route.startsWith('//')) navigate(route);
  });
}

/** Smith came back to the front (`app.foreground`) or went behind (`app.background`). */
export function onAppForeground(listener: () => void): () => void {
  return onNativeEvent('app.foreground', () => listener());
}

export function onAppBackground(listener: () => void): () => void {
  return onNativeEvent('app.background', () => listener());
}
