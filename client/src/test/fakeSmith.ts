import { resetNativeBridgeForTests } from '../services/nativeBridge.js';

/*
 * A stand-in for Smith, the native app, in tests: `window.smithNative` and
 * `window.webkit.messageHandlers.smith`, answering each posted call through
 * `window.__smithReply` the way Smith does (docs/SMITH_REBUILD_PLAN.md, "The bridge").
 */

export interface PostedCall { id: string; method: string; params: Record<string, unknown> }
type Handler = (params: Record<string, unknown>) => unknown;

interface TestWindow {
  smithNative?: unknown;
  webkit?: unknown;
  __smithReply?: (id: string, reply: { result?: unknown; error?: string }) => void;
  __smithEvent?: (name: string, payload: unknown) => void;
}
const testWindow = () => window as unknown as TestWindow;

export interface FakeSmith {
  posted: PostedCall[];
  /** The calls made to one method */
  calls: (method: string) => PostedCall[];
  /** Smith sends an event */
  emit: (name: string, payload?: unknown) => void;
  /** Replace or add a method's answer */
  answer: (method: string, handler: Handler) => void;
  /** Takes Smith away again (back to a browser) */
  remove: () => void;
}

export const ALL_NATIVE_FEATURES = ['biometric', 'health', 'reminders', 'speech', 'haptics', 'share', 'tabs', 'audio'];

export function installFakeSmith(options: { platform?: 'ios' | 'ipados' | 'macos'; features?: string[]; handlers?: Record<string, Handler> } = {}): FakeSmith {
  resetNativeBridgeForTests();
  const handlers: Record<string, Handler> = { ...(options.handlers ?? {}) };
  const posted: PostedCall[] = [];
  testWindow().smithNative = { platform: options.platform ?? 'ios', version: '1.0', features: options.features ?? ALL_NATIVE_FEATURES };
  testWindow().webkit = {
    messageHandlers: {
      smith: {
        postMessage(message: PostedCall) {
          posted.push(message);
          void Promise.resolve().then(async () => {
            const handler = handlers[message.method];
            try {
              const result = handler ? await handler(message.params) : undefined;
              testWindow().__smithReply?.(message.id, { result });
            } catch (error) {
              testWindow().__smithReply?.(message.id, { error: error instanceof Error ? error.message : String(error) });
            }
          });
        },
      },
    },
  };
  return {
    posted,
    calls: method => posted.filter(call => call.method === method),
    emit: (name, payload) => testWindow().__smithEvent?.(name, payload),
    answer: (method, handler) => { handlers[method] = handler; },
    remove: () => {
      delete testWindow().smithNative;
      delete testWindow().webkit;
      delete testWindow().__smithReply;
      delete testWindow().__smithEvent;
      resetNativeBridgeForTests();
    },
  };
}
