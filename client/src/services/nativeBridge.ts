/*
 * The bridge to Smith, the native app (iPhone, iPad and Mac) that runs this client
 * inside a WKWebView. The contract is in docs/SMITH_REBUILD_PLAN.md ("The bridge").
 *
 * Smith injects `window.smithNative` at document start; without it (any browser) every
 * call here is refused and `isNativeApp()` is false, so the web app behaves as it
 * always has. Calls go out through `window.webkit.messageHandlers.smith.postMessage`;
 * Smith answers with `window.__smithReply(id, { result } | { error })` and sends events
 * with `window.__smithEvent(name, payload)`.
 */

export type NativePlatform = 'ios' | 'ipados' | 'macos';

export interface NativeInfo {
  platform: NativePlatform;
  version: string;
  /** What this build of Smith offers, e.g. 'biometric', 'health', 'reminders', 'speech', 'haptics', 'share', 'tabs'. */
  features: string[];
}

interface NativeReply { result?: unknown; error?: string }

interface SmithWindow {
  smithNative?: NativeInfo;
  webkit?: { messageHandlers?: { smith?: { postMessage(message: unknown): void } } };
  __smithReply?: (id: string, reply: NativeReply) => void;
  __smithEvent?: (name: string, payload: unknown) => void;
}

const smithWindow = (): SmithWindow => (typeof window === 'undefined' ? {} : (window as unknown as SmithWindow));

/** Smith's description of itself, or null in a browser. */
export function nativeInfo(): NativeInfo | null {
  return smithWindow().smithNative ?? null;
}

/** Whether this client runs inside Smith. */
export function isNativeApp(): boolean {
  return nativeInfo() !== null;
}

/** Whether Smith offers a feature (always false in a browser). */
export function nativeHas(feature: string): boolean {
  return nativeInfo()?.features.includes(feature) ?? false;
}

export class NativeBridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NativeBridgeError';
  }
}

const pendingCalls = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const eventListeners = new Map<string, Set<(payload: unknown) => void>>();
let callCounter = 0;
let installed = false;

/**
 * Events kept when they arrive before anything listens, and handed to the first
 * listener: a tab tapped while the page is still starting (`nav.go`) still opens
 * its page. Only the latest of each is kept.
 */
const HELD_EVENTS = new Set(['nav.go']);
const heldEvents = new Map<string, unknown>();

/**
 * Installs the reply and event receivers Smith calls. Called at start (main.tsx),
 * so no event sent before the first listener is lost; calls and listeners install
 * them too. Once, and only inside Smith: in a browser it does nothing.
 */
export function startNativeBridge(): void {
  installReceivers();
}

function installReceivers(): void {
  if (installed || !isNativeApp()) return;
  installed = true;
  const target = smithWindow();
  target.__smithReply = (id, reply) => {
    const pending = pendingCalls.get(id);
    if (!pending) return;
    pendingCalls.delete(id);
    if (reply?.error !== undefined) pending.reject(new NativeBridgeError(reply.error));
    else pending.resolve(reply?.result);
  };
  target.__smithEvent = (name, payload) => {
    const listeners = eventListeners.get(name);
    if (!listeners?.size) {
      if (HELD_EVENTS.has(name)) heldEvents.set(name, payload);
      return;
    }
    for (const listener of listeners) {
      try { listener(payload); } catch { /* one listener's failure doesn't stop the others */ }
    }
  };
}

/** Calls a native method. Rejects in a browser, or when Smith answers with an error. */
export function callNative<Result = unknown>(method: string, params: Record<string, unknown> = {}): Promise<Result> {
  const handler = smithWindow().webkit?.messageHandlers?.smith;
  if (!isNativeApp() || !handler) return Promise.reject(new NativeBridgeError('Not running inside Smith'));
  installReceivers();
  callCounter += 1;
  const id = `call-${Date.now().toString(36)}-${callCounter}`;
  return new Promise<Result>((resolve, reject) => {
    pendingCalls.set(id, { resolve: value => resolve(value as Result), reject });
    try {
      handler.postMessage({ id, method, params });
    } catch (error) {
      pendingCalls.delete(id);
      reject(error instanceof Error ? error : new NativeBridgeError(String(error)));
    }
  });
}

/** Listens for a native event; returns the function that stops listening. Does nothing in a browser. */
export function onNativeEvent<Payload = unknown>(name: string, listener: (payload: Payload) => void): () => void {
  if (!isNativeApp()) return () => {};
  installReceivers();
  const listeners = eventListeners.get(name) ?? new Set();
  const wrapped = listener as (payload: unknown) => void;
  listeners.add(wrapped);
  eventListeners.set(name, listeners);
  if (heldEvents.has(name)) {
    const payload = heldEvents.get(name);
    heldEvents.delete(name);
    try { wrapped(payload); } catch { /* the listener's own failure */ }
  }
  return () => { listeners.delete(wrapped); };
}

/** Tests only: forget the receivers, listeners, held events and calls in flight. */
export function resetNativeBridgeForTests(): void {
  installed = false;
  pendingCalls.clear();
  eventListeners.clear();
  heldEvents.clear();
  callCounter = 0;
}
