/**
 * Sam's host in the browser (web and the installed desktop app): what Sam may reach and use,
 * and nothing more. Sam is plain TypeScript (packages `@chronicles/sam`); everything that
 * touches the browser, the session or a key is here. Plan: docs/SAM_HARNESS_PLAN.md.
 *
 * - **Two destinations only.** `request` maps "chronicles" to this app's own AI store routes
 *   (`/api/ai/…`, same origin, the session cookie and the CSRF header as services/api.ts) and
 *   "provider" to the provider chosen in Settings → In-App AI, on that provider's inference paths.
 *   Anything else — another path, another host, a destination it doesn't know — is refused, so
 *   text read from an entry or a reply can't send anything elsewhere.
 * - **Sam never holds a credential.** The session cookie is httpOnly; the provider key (or the
 *   Bedrock signature) is attached here, per request, from the sealed `aiConfig` in memory; the
 *   anonymous `aiUserId` is set on every provider request here too, whatever Sam put there.
 * - **Sam never holds a key.** `seal` / `open` are for the AI store's records only, and use the
 *   AI data key (services/aiStoreKey.ts: made once on the device, kept sealed with the master key,
 *   held here non-extractable): sealing always with it, opening with it first and then — a record
 *   from before the key existed — with the master key through the encryption context's
 *   decryptBytes (the master key never leaves it). `openWithKeyKind` says which, for the move of
 *   those older records to the AI data key. Everything else the host reads or writes (settings,
 *   usage) stays on the master key, through the encryption context.
 * - **Standard or Extended** is read from the assistant's settings: `chronicles` is null in
 *   Standard, and a reader handed out earlier refuses every read once the mode is Standard.
 * - Usage (tokens, estimated cost) of every model call is counted in the sealed `aiUsage` setting
 *   (services/aiUsage.ts) with the default prices and the person's own (`prices`).
 * - Every provider request is held back while In-App AI is paused, blocked, not consented to or
 *   not set up in this browser — the same checks as every other AI request (aiAssistant.ts).
 */
import { ABOUT_YOU_SETTING_KEY, parseAboutYou } from '@chronicles/shared';
import { readSealedSetting } from '../hooks/useEncryptedSetting.js';
import type {
  ChroniclesReader, HostRequest, HostResponse, OpenedWithKey, PrivacyShield, ProviderInfo, SamHost, Sealed,
} from '@chronicles/sam';
import type { AiApp, AssistantSettings } from '@chronicles/shared';
import { arrayBufferToBase64, base64ToArrayBuffer } from '@shared/crypto/encoding.js';
import { encryptionService } from '@shared/crypto/encryptionService.js';
import { sessionAiStoreKey } from './aiStoreKey.js';
import { isBedrockRegion } from '@shared/validation/awsRegions.js';
import { AI_MODEL_PRESETS, bedrockCreds, getAiConfigValue, isAiReady, missingCredentials, type AiConfig } from './aiAssistant.js';
import { aiChosenHere } from './deviceConsent.js';
import { aiHold, aiHoldMessage, getAiStatus, loadAiStatus, reportAiRefusal, requireAiUserId } from './aiAccess.js';
import { bedrockHostname, bedrockSignedRequest } from './bedrock.js';
import { piiNames } from './piiNames.js';
import { PiiRedactor } from '../utils/piiRedact.js';
import { createChroniclesReader } from './samChronicles.js';
import { hasCurrentConsent } from '../stores/aiChatStore.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useUIStore } from '../stores/uiStore.js';
import { recordUsage, usagePrices } from './aiUsage.js';

type EncryptBytes = (data: ArrayBuffer, aad?: string) => Promise<{ ciphertext: ArrayBuffer; iv: string }>;
type DecryptBytes = (ciphertext: ArrayBuffer, iv: string, aad?: string) => Promise<ArrayBuffer>;

export interface BrowserHostDeps {
  /** From the encryption context: the master key stays inside it */
  encryptBytes: EncryptBytes;
  decryptBytes: DecryptBytes;
  /** The signed-in account's user id (uuid), or null when it isn't known */
  accountUserId: () => string | null;
  /** The assistant's settings (defaults to the app-wide copy, waiting for it to be read) */
  assistant?: () => Promise<AssistantSettings>;
  /** The AI data key (defaults to this session's, services/aiStoreKey.ts, read and opened with the cipher above) */
  aiRecordKeys?: Omit<AiRecordKeys, 'openWithMaster'>;
  /** For tests */
  fetch?: typeof fetch;
  now?: () => Date;
  origin?: string;
}

/** Where the AI store's records are opened and sealed (aiRecordSealing). */
export interface AiRecordKeys {
  /** The AI data key, made when the account has none yet (sealing always uses it). */
  sealingKey(): Promise<CryptoKey>;
  /** The AI data key if the account has one (opening tries it first). `fresh`: none was found before, look again. */
  openingKey(fresh: boolean): Promise<CryptoKey | null>;
  /** Opens with the master key: a record sealed before the AI data key existed. */
  openWithMaster: DecryptBytes;
}

/** WebCrypto's answer when a key doesn't open a ciphertext (another key's, or tampered) */
const isCipherRefusal = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'OperationError';

/**
 * seal / open / openWithKeyKind for the AI store's records: sealed with the AI data key; opened with it, else
 * with the master key (a record from before the key). With no key known here yet and the master key refusing, the
 * key is looked for again once (another device may have just made it). Associated data is used exactly as given.
 */
export function aiRecordSealing(keys: AiRecordKeys): Pick<SamHost, 'seal' | 'open'> & Required<Pick<SamHost, 'openWithKeyKind'>> {
  const openWithKeyKind = async (sealed: Sealed, aad: string): Promise<OpenedWithKey> => {
    const ciphertext = base64ToArrayBuffer(sealed.ciphertext);
    const withAiKey = async (key: CryptoKey | null): Promise<string | null> => {
      if (!key) return null;
      try {
        return decoder.decode(await encryptionService.decryptFile(key, ciphertext, sealed.iv, aad));
      } catch (error) {
        if (isCipherRefusal(error)) return null;
        throw error;
      }
    };
    const aiKey = await keys.openingKey(false);
    const underAiKey = await withAiKey(aiKey);
    if (underAiKey !== null) return { plaintext: underAiKey, underAiKey: true };
    try {
      return { plaintext: decoder.decode(await keys.openWithMaster(ciphertext, sealed.iv, aad)), underAiKey: false };
    } catch (masterRefusal) {
      if (!aiKey && isCipherRefusal(masterRefusal)) {
        const madeElsewhere = await withAiKey(await keys.openingKey(true));
        if (madeElsewhere !== null) return { plaintext: madeElsewhere, underAiKey: true };
      }
      throw masterRefusal;
    }
  };
  return {
    async seal(plaintext: string, aad: string): Promise<Sealed> {
      const { ciphertext, iv } = await encryptionService.encryptFile(await keys.sealingKey(), utf8(plaintext), aad);
      return { ciphertext: arrayBufferToBase64(ciphertext), iv };
    },
    async open(sealed: Sealed, aad: string): Promise<string> {
      return (await openWithKeyKind(sealed, aad)).plaintext;
    },
    openWithKeyKind,
  };
}

/** A request the host won't make. */
export class HostRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostRefusal';
  }
}

/** The only Chronicles routes Sam may call: the AI store (memories, conversations, turns, letters, the summary, enable). */
const CHRONICLES_PREFIX = '/api/ai/';
const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
const OPENAI_ORIGIN = 'https://api.openai.com';
const ANTHROPIC_VERSION = '2023-06-01';
/** The beta that lets a request carry `fallbacks` (the server-side refusal fallback, as aiAssistant.ts sends it) */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The provider paths Sam may use (inference only — no files, batches, fine-tuning or account routes) */
const PROVIDER_PATHS: Record<AiConfig['provider'], RegExp> = {
  anthropic: /^\/v1\/messages(\/count_tokens)?$/,
  openai: /^\/v1\/(chat\/completions|responses)$/,
  bedrock: /^\/model\/[^/?#]+\/(converse|converse-stream)$/,
};

/** The smaller model each provider runs the light jobs on (Smith's LightModels). Bedrock has none: it uses the chosen model, as what an account may call varies. */
export const LIGHT_MODELS = { anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna' } as const;

export function lightModelFor(cfg: Pick<AiConfig, 'provider' | 'model'>): string {
  // The light jobs (recaps, the daily summary, tidying) on each provider's smaller current model, as Smith ran them
  if (cfg.provider === 'anthropic') return LIGHT_MODELS.anthropic;
  // OpenAI: always Luna, whatever model is chosen for replies (the others cost far more)
  if (cfg.provider === 'openai') return LIGHT_MODELS.openai;
  return cfg.model;
}

/** Running as the installed app (the PWA's own window) rather than a browser tab */
export function hostApp(): AiApp {
  const installed = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
  return installed ? 'chronicles-desktop' : 'chronicles-web';
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const utf8 = (text: string): ArrayBuffer => encoder.encode(text).buffer as ArrayBuffer;

/** The body line by line as it arrives (server-sent events: `event:` / `data:` lines and blank separators). */
async function* responseLines(res: Response): AsyncIterable<string> {
  if (!res.body) {
    const text = await res.text();
    for (const line of text.split(/\r?\n/)) yield line;
    return;
  }
  const reader = res.body.getReader();
  const textDecoder = new TextDecoder();
  let buffered = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += textDecoder.decode(value, { stream: true });
      let at: number;
      while ((at = buffered.indexOf('\n')) >= 0) {
        yield buffered.slice(0, at).replace(/\r$/, '');
        buffered = buffered.slice(at + 1);
      }
    }
    buffered += textDecoder.decode();
    if (buffered) yield buffered.replace(/\r$/, '');
  } finally {
    reader.releaseLock();
  }
}

/**
 * Bedrock streams in AWS's binary event-stream framing, not text. Each frame is turned into the
 * same lines a server-sent event has — `event: <its :event-type>`, `data: <its JSON payload>`,
 * then a blank line — so Sam reads every provider's stream the same way. An exception frame
 * becomes `event: error`.
 */
async function* eventStreamLines(res: Response): AsyncIterable<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  let buffered = new Uint8Array(0);
  const append = (chunk: Uint8Array) => {
    const next = new Uint8Array(buffered.length + chunk.length);
    next.set(buffered);
    next.set(chunk, buffered.length);
    buffered = next;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) append(value);
      // total length (4) · headers length (4) · prelude CRC (4) · headers · payload · message CRC (4)
      while (buffered.length >= 12) {
        const view = new DataView(buffered.buffer, buffered.byteOffset, buffered.byteLength);
        const total = view.getUint32(0);
        if (total < 16 || buffered.length < total) break;
        const headersLength = view.getUint32(4);
        const headers = readEventHeaders(buffered.subarray(12, 12 + headersLength));
        const payload = decoder.decode(buffered.subarray(12 + headersLength, total - 4));
        buffered = buffered.slice(total);
        const kind = headers[':message-type'] === 'exception' || headers[':message-type'] === 'error'
          ? 'error' : headers[':event-type'] ?? 'message';
        yield `event: ${kind}`;
        yield `data: ${payload.replace(/\r?\n/g, ' ')}`;
        yield '';
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

/** The string headers of one event-stream frame (the only kind Bedrock sends: type 7) */
function readEventHeaders(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length) {
    const nameLength = bytes[at];
    const name = decoder.decode(bytes.subarray(at + 1, at + 1 + nameLength));
    at += 1 + nameLength;
    const type = bytes[at];
    at += 1;
    if (type !== 7) break; // not a string: nothing Bedrock's stream needs
    const valueLength = view.getUint16(at);
    out[name] = decoder.decode(bytes.subarray(at + 2, at + 2 + valueLength));
    at += 2 + valueLength;
  }
  return out;
}

function wrap(res: Response, eventStream = false): HostResponse {
  return {
    status: res.status,
    json: () => res.json() as Promise<unknown>,
    lines: () => (eventStream ? eventStreamLines(res) : responseLines(res)),
  };
}

/** The anonymous id on the body, as the provider names it; whatever Sam put there is replaced */
function withUserId(provider: AiConfig['provider'], body: unknown, aiUserId: string): Record<string, unknown> {
  const out: Record<string, unknown> = body && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : {};
  if (provider === 'anthropic') out.metadata = { ...(out.metadata as object | undefined), user_id: aiUserId };
  else if (provider === 'openai') out.safety_identifier = aiUserId;
  else out.requestMetadata = { ...(out.requestMetadata as object | undefined), user_id: aiUserId };
  return out;
}

/**
 * Why Sam may not use the AI now, in words for the person, or null: the status as the server has
 * it (read first when this tab doesn't hold it — "not read yet" never passes for "not paused"),
 * then the pause or block, the chat's consent, and AI being on and set up in this browser.
 */
export async function currentAiHold(): Promise<string | null> {
  const status = getAiStatus() ?? await loadAiStatus();
  if (!status) return 'Couldn’t reach Chronicles to check In-App AI. Try again in a moment.';
  const hold = aiHold(status);
  if (hold) return aiHoldMessage(hold);
  if (!hasCurrentConsent(status)) return 'The chat needs your consent first: open it and answer Before you chat.';
  if (isAiReady()) return null;
  const cfg = getAiConfigValue();
  if (!cfg || !cfg.enabled) return 'In-App AI is off.';
  if (!aiChosenHere()) return 'In-App AI isn’t turned on in this browser.';
  const missing = missingCredentials(cfg);
  return missing.length ? `In-App AI needs: ${missing.join(', ')}.` : 'In-App AI isn’t ready.';
}

/** Waits (briefly) for the assistant's settings to be read; unread, it is Standard — the mode that reads nothing */
function storedAssistant(): Promise<AssistantSettings> {
  const now = useAssistantStore.getState();
  if (now.loaded) return Promise.resolve(now.settings);
  return new Promise(resolve => {
    // Not read in time: Standard, the mode that reads nothing and stores nothing
    const timer = setTimeout(() => { stop(); resolve({ ...useAssistantStore.getState().settings, mode: 'standard' }); }, 10_000);
    const stop = useAssistantStore.subscribe(s => {
      if (!s.loaded) return;
      clearTimeout(timer);
      stop();
      resolve(s.settings);
    });
  });
}

/** Extended right now, as the app-wide copy of the settings says (unread: no) */
const extendedNow = (): boolean => {
  const s = useAssistantStore.getState();
  return s.loaded && s.settings.mode === 'extended';
};

/**
 * Hands out the Chronicles reader only in Extended. The reader itself checks again on every read,
 * so one kept from before a switch to Standard can't read anything after it.
 */
function guardedReader(inner: ChroniclesReader, extended: () => boolean): ChroniclesReader {
  const refuse = (): never => { throw new HostRefusal('Sam has no access to Chronicles in Standard mode.'); };
  const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    if (!extended()) refuse();
    return fn(...args);
  };
  return {
    topics: guard(inner.topics),
    recentEntries: guard(inner.recentEntries),
    searchEntries: guard(inner.searchEntries),
    today: guard(inner.today),
    goals: guard(inner.goals),
    health: guard(inner.health),
    ...(inner.vision ? { vision: guard(inner.vision) } : {}),
  };
}

/**
 * The shield: one placeholder table for as long as this host lives (memory only), so a name is the
 * same placeholder in every turn and the answer can be put back. The names to look for are read
 * again before each redaction, so one added since (an attendee, Names to keep from AI) is covered.
 */
function browserShield(): PrivacyShield {
  const redactor = new PiiRedactor();
  let namesKey = '';
  return {
    redact(text: string) {
      const names = piiNames(getAiConfigValue() ?? { privateNames: '' });
      const key = names.join('\n');
      if (key !== namesKey) { redactor.useNames(names); namesKey = key; }
      return redactor.redact(text);
    },
    restore(text: string) {
      return redactor.restore(text);
    },
  };
}

/**
 * Requests to the "chronicles" destination: this app's own AI store routes (`/api/ai/…`, same origin), with the
 * session cookie and the CSRF header as services/api.ts sends them. Any other path is refused.
 */
export function chroniclesRequester(send: typeof fetch, origin: string): (request: HostRequest) => Promise<HostResponse> {
  // The path is checked as a URL on the page's origin. Inside Smith the page is
  // on the app's own scheme (smith://app), whose URLs have no origin to compare
  // ("null"), so the check runs on a stand-in http origin there. Only the path
  // is ever sent, relative to the page, either way
  const parseBase = /^https?:\/\/[^/]+$/.test(origin) ? origin : 'https://chronicles.invalid';
  return async (request: HostRequest): Promise<HostResponse> => {
    let url: URL;
    try { url = new URL(request.path, parseBase); } catch { throw new HostRefusal('Sam asked for a Chronicles address that isn’t one.'); }
    // Parsed first: "..", encoded dots and a second "//" are resolved before the check
    if (url.origin !== parseBase || !url.pathname.startsWith(CHRONICLES_PREFIX) || !request.path.startsWith(CHRONICLES_PREFIX)) {
      throw new HostRefusal('Sam may only use the AI store’s routes in Chronicles.');
    }
    const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
    if (request.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await send(`${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      credentials: 'include',
      body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
      signal: request.signal,
    });
    return wrap(res);
  };
}

export function createBrowserHost(deps: BrowserHostDeps): SamHost {
  const send = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const origin = deps.origin ?? (typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
  const reader = guardedReader(createChroniclesReader({ readSetting: key => readSealedSetting(key, deps.decryptBytes) }), extendedNow);
  const chroniclesRequest = chroniclesRequester(send, origin);
  // The AI data key: this session's, read and opened (or made) with the master key's cipher
  const masterCipher = { encryptBytes: deps.encryptBytes, decryptBytes: deps.decryptBytes };
  const sessionKeys: Omit<AiRecordKeys, 'openWithMaster'> = {
    async sealingKey() {
      const held = await sessionAiStoreKey(masterCipher, { create: true });
      if (!held) throw new Error('The assistant’s data key couldn’t be made.');
      return held.key;
    },
    async openingKey(fresh: boolean) {
      return (await sessionAiStoreKey(masterCipher, { create: false, fresh }))?.key ?? null;
    },
  };
  const sealing = aiRecordSealing({ ...(deps.aiRecordKeys ?? sessionKeys), openWithMaster: deps.decryptBytes });

  const providerRequest = async (request: HostRequest): Promise<HostResponse> => {
    const hold = await currentAiHold();
    if (hold) throw new HostRefusal(hold);
    const cfg = getAiConfigValue();
    if (!cfg) throw new HostRefusal('In-App AI isn’t set up.');
    if (request.method !== 'POST') throw new HostRefusal('Sam may only send requests to the AI provider.');
    const path = request.path.split('?')[0];
    if (!PROVIDER_PATHS[cfg.provider].test(path) || path.includes('..')) {
      throw new HostRefusal(`Sam may not use ${request.path} at ${cfg.provider}.`);
    }
    const aiUserId = await requireAiUserId();
    const body = withUserId(cfg.provider, request.body, aiUserId);

    let target: string;
    let headers: Record<string, string>;
    let bodyText: string;
    if (cfg.provider === 'bedrock') {
      const region = cfg.bedrockRegion.trim();
      if (!isBedrockRegion(region)) throw new HostRefusal(`Amazon Bedrock isn't available in "${region}".`);
      bodyText = JSON.stringify(body);
      const signed = await bedrockSignedRequest(bedrockCreds(cfg), 'runtime', 'POST', path, {}, bodyText);
      if (new URL(signed.url).host !== bedrockHostname(region)) throw new HostRefusal('That isn’t the Bedrock address.');
      target = signed.url;
      headers = request.stream ? { ...signed.headers, accept: 'application/vnd.amazon.eventstream' } : signed.headers;
    } else {
      const base = cfg.provider === 'anthropic' ? ANTHROPIC_ORIGIN : OPENAI_ORIGIN;
      const url = new URL(path, base);
      if (url.origin !== base) throw new HostRefusal('That isn’t the provider’s address.');
      // The SDK's beta list goes in a header (Sam's body can't set headers)
      const betas = cfg.provider === 'anthropic' && Array.isArray(body.betas) ? (body.betas as unknown[]).filter((b): b is string => typeof b === 'string') : [];
      delete body.betas;
      // `fallbacks` is a beta field: without its header Anthropic refuses the request (400 "Extra inputs are not permitted")
      if (cfg.provider === 'anthropic' && 'fallbacks' in body && !betas.includes(FALLBACK_BETA)) betas.push(FALLBACK_BETA);
      bodyText = JSON.stringify(body);
      target = url.toString();
      headers = cfg.provider === 'anthropic'
        ? {
          'content-type': 'application/json',
          'x-api-key': cfg.apiKey.trim(),
          'anthropic-version': ANTHROPIC_VERSION,
          // The key is the person's own, typed into their own browser (as aiAssistant.ts does with the SDK)
          'anthropic-dangerous-direct-browser-access': 'true',
          ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
        }
        : { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey.trim()}` };
    }
    let res: Response;
    try {
      res = await send(target, { method: 'POST', headers, body: bodyText, signal: request.signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new Error('Could not reach the AI provider — check your connection.');
    }
    const eventStream = cfg.provider === 'bedrock' && /eventstream/.test(res.headers.get('content-type') ?? '');
    return wrap(res, eventStream);
  };

  const host: SamHost = {
    app: hostApp(),
    now: deps.now ?? (() => new Date()),
    accountUserId() {
      const id = deps.accountUserId();
      if (!id) throw new HostRefusal('The account’s id isn’t known yet. Sign in again and try once more.');
      return id;
    },
    // "What {assistant} knows about you": the questionnaire answers, read fresh from the sealed setting (null when never answered)
    async aboutYou() {
      const value = await readSealedSetting(ABOUT_YOU_SETTING_KEY, deps.decryptBytes).catch(() => null);
      return value ? parseAboutYou(value) : null;
    },
    // "Notes for the AI" (the assistant's page), from the sealed aiConfig in memory: sent in Standard and Extended alike
    async chatNotes() {
      return getAiConfigValue()?.chatNotes ?? '';
    },
    // The display name from the sealed private settings, as this tab opened it at load (null when unset).
    // It goes to the provider only through the shield, which swaps it for a placeholder like every name.
    async personName() {
      const name = useUIStore.getState().displayName.trim();
      return name || null;
    },
    assistant: deps.assistant ?? storedAssistant,
    aiHold: currentAiHold,
    async provider(): Promise<ProviderInfo> {
      const cfg = getAiConfigValue();
      if (!cfg || !isAiReady()) throw new HostRefusal((await currentAiHold()) ?? 'In-App AI isn’t ready.');
      return { provider: cfg.provider, model: cfg.model.trim(), lightModel: lightModelFor(cfg), aiUserId: await requireAiUserId() };
    },
    async request(request: HostRequest): Promise<HostResponse> {
      if (request.destination === 'chronicles') return chroniclesRequest(request);
      if (request.destination === 'provider') return providerRequest(request);
      throw new HostRefusal('Sam may only reach Chronicles and the AI provider.');
    },
    // The AI store's records only: the AI data key (older records open with the master key)
    seal: sealing.seal,
    open: sealing.open,
    openWithKeyKind: sealing.openWithKeyKind,
    async sha256(text: string): Promise<string> {
      return arrayBufferToBase64(await crypto.subtle.digest('SHA-256', utf8(text)));
    },
    shield: browserShield(),
    get chronicles(): ChroniclesReader | null {
      return extendedNow() ? reader : null;
    },
    reportRefusal: reportAiRefusal,
    // Usage, in Standard and Extended alike: counted into the sealed aiUsage setting (services/aiUsage.ts), shown in settings only
    prices: () => usagePrices(deps.decryptBytes),
    async recordUsage(call) {
      try {
        await recordUsage(call, { encryptBytes: deps.encryptBytes, decryptBytes: deps.decryptBytes });
      } catch { /* counting never breaks the chat */ }
    },
  };
  return host;
}
