/**
 * The assistant's spoken voice (the Smith app's speech, carried over): ElevenLabs with the
 * person's own key, or the browser's built-in voices (speechSynthesis) without one.
 *
 *   speak(text, { voice: 'assistant' | 'letters' })  — read a whole text (Hear it), stopping
 *                                                      whatever was playing
 *   startSpeechStream('assistant')                   — a reply as it streams: each sentence is
 *                                                      queued once it is complete
 *   stop()                                           — on a new message, the chat closing, sign-out
 *
 * - **The ElevenLabs key goes to api.elevenlabs.io and nowhere else.** `elevenLabsRequest` is the
 *   only thing that sends it: an address on any other origin is refused. Nothing of what is read
 *   aloud goes anywhere but ElevenLabs. The browser voices used are only those that speak on this device
 *   (`localService`): a browser's online voices (which send the text to their maker) are never offered or used.
 * - **Voice cues** (*laughs*, *warmly*): the v4 models perform them, so they become ElevenLabs'
 *   audio tags ([laughs], [warmly]) as Smith's NonverbalSpeech made them; every other model and
 *   the browser voices leave them out. Markdown, links' addresses, list marks and emoji are never read.
 * - **Sentence by sentence**: text is spoken in pieces of whole sentences (short ones gathered, up
 *   to about 250 characters), the next piece fetched while one plays. ElevenLabs' streaming route
 *   is read as it arrives and a piece plays as soon as it is complete (Web Audio — nothing is
 *   played from a blob: address, which the page's CSP doesn't allow for media).
 * - After an ElevenLabs failure the browser voice speaks instead for a minute (Smith did the same
 *   with the Apple voice); the failure is kept for Settings to show.
 * The setting (sealed `aiVoice`, shared/src/ai/voice.ts) is handed in by hooks/useSpeech.ts and
 * dropped with the session (clearSpeech).
 */
import { nativeAudioAvailable, playNativeAudio, stopNativeAudio } from './nativeFeatures.js';
import type { VoiceSetting } from '@chronicles/shared';

export type SpeechVoice = 'assistant' | 'letters';

export const ELEVENLABS_ORIGIN = 'https://api.elevenlabs.io';

/** Smith's ElevenLabs models; only the v4 models perform voice cues. */
export const ELEVENLABS_MODELS = [
  { id: 'eleven_v4_turbo', label: 'Eleven v4 Turbo (fast, natural)', performsCues: true },
  { id: 'eleven_v4', label: 'Eleven v4 (most expressive, slower)', performsCues: true },
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (fastest)', performsCues: false },
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2 (steady, long-form)', performsCues: false },
] as const;
export const DEFAULT_ELEVENLABS_MODEL = 'eleven_v4_turbo';
/** Letters are always read with the most expressive model (Smith's letters voice). */
export const LETTERS_ELEVENLABS_MODEL = 'eleven_v4';

/** Smith's "Expression": ElevenLabs' stability, the other way up. */
export const EXPRESSIONS = [
  { id: 'expressive', label: 'Expressive (laughs, sighs, changes of tone)', stability: 0 },
  { id: 'natural', label: 'Natural', stability: 0.5 },
  { id: 'steady', label: 'Steady (even, little emotion)', stability: 1 },
] as const;
export const DEFAULT_EXPRESSION = 'expressive';

export const performsCues = (model: string): boolean =>
  ELEVENLABS_MODELS.some(m => m.id === model && m.performsCues);

const stabilityFor = (expression: string | undefined): number =>
  (EXPRESSIONS.find(e => e.id === expression) ?? EXPRESSIONS.find(e => e.id === DEFAULT_EXPRESSION)!).stability;

// ---------------------------------------------------------------------------------------------
// Text: what a voice reads aloud
// ---------------------------------------------------------------------------------------------

/** A look or a gesture becomes how to say the words; one that can't be heard is dropped (Smith's elevenLabsDelivery). */
const CUE_DELIVERY: Record<string, string> = {
  smiles: 'warmly', smiling: 'warmly', grins: 'playfully', grinning: 'playfully',
  beams: 'happily', beaming: 'happily', 'laughs softly': 'chuckles', laughing: 'laughs',
  giggles: 'giggles', winces: 'wincing', 'rolls eyes': 'playfully exasperated',
  smirks: 'wryly', winks: 'playfully', shrugs: 'lightly', whispering: 'whispers',
  pauses: 'short pause', pause: 'short pause', nods: '', 'leans in': '', 'raises an eyebrow': 'wryly',
};

/** The audio tag for one cue, or null when it has no sound or doesn't read as a tag. */
export function cueTag(cue: string): string | null {
  const said = cue.trim().toLowerCase();
  const words = CUE_DELIVERY[said] ?? said;
  if (!words || !/^[a-z][a-z ,'-]{2,38}$/.test(words)) return null;
  return `[${words}]`;
}

/**
 * What a voice reads: bold and emphasis keep their words, a link is read as its words, list marks,
 * headings, dividers and emoji are silent. Cues in single asterisks become audio tags for a voice
 * that performs them, and are left out for every other.
 */
export function speakableText(text: string, withCues: boolean): string {
  let spoken = text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  spoken = spoken.replace(/\*([^*\n]{1,60})\*/g, (_, cue: string) => {
    const tag = withCues ? cueTag(cue) : null;
    return tag ? ` ${tag} ` : ' ';
  });
  spoken = spoken
    .replace(/^\s*(?:[-+•]|\d{1,4}[.)])\s+/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/[#*_`>]/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\] +([.,;:!?…])/g, ']$1')
    .replace(/ +([.,;:!?…])/g, '$1');
  return spoken.split('\n').map(line => line.trim()).filter(Boolean).join('\n').trim();
}

/** The text in sentences (and lines), each keeping its punctuation and following space. */
export function splitSentences(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  const pieces: string[] = [];
  if (Segmenter) {
    for (const { segment } of new Segmenter(undefined, { granularity: 'sentence' }).segment(text)) pieces.push(segment);
  } else {
    pieces.push(...(text.match(/[^.!?…\n]*(?:[.!?…]+["'”’)\]]*\s*|\n+|$)/g) ?? []).filter(Boolean));
  }
  // A line break ends a sentence too (a list's items, paragraphs)
  return pieces.flatMap(piece => piece.split(/(?<=\n)/)).filter(piece => piece.length > 0);
}

/** About this many characters go to the voice at once (whole sentences; at least one). */
const PIECE_LIMIT = 250;

// ---------------------------------------------------------------------------------------------
// The setting, and what is playing (for the UI)
// ---------------------------------------------------------------------------------------------

export interface SpeechState {
  /** Something is playing (or about to). */
  speaking: boolean;
  /** Whose speech it is (a chat reply's id, a letter's), so its Hear it can show Stop. */
  tag: string | null;
  /** The last thing that went wrong with ElevenLabs (shown in Settings), or null. */
  error: string | null;
}

let setting: VoiceSetting | null = null;
let state: SpeechState = { speaking: false, tag: null, error: null };
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const setState = (change: Partial<SpeechState>) => { state = { ...state, ...change }; notify(); };

export function setSpeechSetting(value: VoiceSetting | null): void {
  setting = value;
  notify();
}
export const getSpeechSetting = (): VoiceSetting | null => setting;
export const speechState = (): SpeechState => state;
export function subscribeSpeech(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// ---------------------------------------------------------------------------------------------
// ElevenLabs: the only place the key is sent
// ---------------------------------------------------------------------------------------------

export class ElevenLabsError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ElevenLabsError';
  }
}

/** A request to ElevenLabs' API with the person's key. Any address off api.elevenlabs.io is refused. */
export async function elevenLabsRequest(path: string, key: string, init: { method: 'GET' | 'POST'; body?: unknown; accept?: string; signal?: AbortSignal }): Promise<Response> {
  const url = new URL(path, ELEVENLABS_ORIGIN);
  if (url.origin !== ELEVENLABS_ORIGIN || !path.startsWith('/')) throw new ElevenLabsError('Only ElevenLabs’ own address may be used.');
  const headers: Record<string, string> = { 'xi-api-key': key.trim() };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.accept) headers.accept = init.accept;
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: init.method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
      // Nothing of this site goes with it: no cookies, no referrer
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ElevenLabsError('ElevenLabs couldn’t be reached. Check your connection.');
  }
  if (!res.ok) {
    let detail = '';
    try {
      const json = await res.json() as { detail?: { message?: string } | string };
      detail = typeof json.detail === 'string' ? json.detail : json.detail?.message ?? '';
    } catch { /* no reason given */ }
    throw new ElevenLabsError(res.status === 401 ? 'ElevenLabs didn’t accept that key.' : `ElevenLabs answered ${res.status}${detail ? `: ${detail}` : '.'}`, res.status);
  }
  return res;
}

export interface ElevenLabsVoice { id: string; name: string; detail: string }

/** Every voice on the person's ElevenLabs account (premade, cloned, designed). Checks the key too. */
export async function loadElevenLabsVoices(key: string, signal?: AbortSignal): Promise<ElevenLabsVoice[]> {
  const res = await elevenLabsRequest('/v1/voices', key, { method: 'GET', signal });
  const json = await res.json() as { voices?: { voice_id?: unknown; name?: unknown; labels?: Record<string, unknown> }[] };
  return (json.voices ?? [])
    .filter((v): v is { voice_id: string; name: string; labels?: Record<string, unknown> } => typeof v.voice_id === 'string' && typeof v.name === 'string')
    .map(v => ({
      id: v.voice_id,
      name: v.name,
      detail: Object.values(v.labels ?? {}).filter((l): l is string => typeof l === 'string' && !!l).slice(0, 3).join(', '),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One piece of speech as MP3, read as it streams. `previous` is what was just said, so the voice carries on in the same tone. */
async function elevenLabsSpeech(text: string, route: ElevenRoute, previous: string, signal: AbortSignal): Promise<ArrayBuffer> {
  if (!VOICE_ID.test(route.voiceId)) throw new ElevenLabsError('That ElevenLabs voice can’t be used.');
  const body: Record<string, unknown> = {
    text,
    model_id: route.model,
    voice_settings: { stability: route.stability, similarity_boost: 0.75, ...(route.speed && route.speed !== 1 ? { speed: route.speed } : {}) },
  };
  if (previous) body.previous_text = previous.slice(-600);
  const res = await elevenLabsRequest(`/v1/text-to-speech/${route.voiceId}/stream?output_format=mp3_44100_128`, route.key, {
    method: 'POST', body, accept: 'audio/mpeg', signal,
  });
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) { chunks.push(value); length += value.length; }
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes.buffer;
}

// ---------------------------------------------------------------------------------------------
// Playing: Web Audio for ElevenLabs, speechSynthesis for the browser voices
// ---------------------------------------------------------------------------------------------

/** What actually makes sound (replaced in tests). */
export interface SpeechDriver {
  /** Plays one piece. `stillWanted` turns false once stop() (or a newer speech) has taken over: checked again after
   *  each wait (waking the audio, decoding), so a piece stopped while it was being decoded never starts. */
  playAudio(bytes: ArrayBuffer, stillWanted: () => boolean): Promise<void>;
  stopAudio(): void;
  speakBrowser(text: string, voiceName?: string, rate?: number): Promise<void>;
  stopBrowser(): void;
}

type AudioContextConstructor = new () => AudioContext;
let audioContext: AudioContext | null = null;
let currentSource: AudioBufferSourceNode | null = null;

function stopCurrentSource(): void {
  try { currentSource?.stop(); } catch { /* already stopped */ }
  currentSource = null;
}

function contextNow(): AudioContext | null {
  if (audioContext) return audioContext;
  const Ctor = (globalThis as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor }).AudioContext
    ?? (globalThis as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
  if (!Ctor) return null;
  audioContext = new Ctor();
  return audioContext;
}

const browserDriver: SpeechDriver = {
  async playAudio(bytes, stillWanted) {
    // Inside Smith, Smith plays it: the web view's own Web Audio isn't always there (none at all
    // on an iPad in Lockdown Mode), and iOS keeps it silent until a touch
    if (nativeAudioAvailable()) {
      if (!stillWanted()) return;
      await playNativeAudio(bytes);
      return;
    }
    const context = contextNow();
    if (!context) throw new ElevenLabsError('This browser can’t play the voice.');
    if (context.state === 'suspended') await context.resume().catch(() => undefined);
    if (!stillWanted()) return;
    const buffer = await context.decodeAudioData(bytes.slice(0));
    // stop() may have come while the audio was being decoded: then it never starts
    if (!stillWanted()) return;
    // Never two at once: whatever is still sounding stops first
    stopCurrentSource();
    await new Promise<void>(resolve => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      currentSource = source;
      source.onended = () => { if (currentSource === source) currentSource = null; resolve(); };
      source.start();
    });
  },
  stopAudio() {
    stopNativeAudio();
    stopCurrentSource();
  },
  speakBrowser(text, voiceName, rate) {
    const synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return Promise.resolve();
    const voice = chooseDeviceVoice(synth.getVoices(), voiceName);
    // Only voices on this device are listed, and none is: nothing is spoken rather than sent away
    if (voice === null) return Promise.resolve();
    return new Promise<void>(resolve => {
      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
      if (rate && rate !== 1) utterance.rate = rate;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      synth.speak(utterance);
    });
  },
  stopBrowser() {
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  },
};

let driver: SpeechDriver = browserDriver;
/** Tests: a driver that records instead of playing (null puts the browser's back). */
export function setSpeechDriverForTests(next: SpeechDriver | null): void {
  driver = next ?? browserDriver;
}

/**
 * Called from a tap or a key press (Send, Hear it): browsers only let sound start from one, and a
 * reply arrives seconds later. Wakes the audio context (and the speech engine) while it can.
 */
export function unlockAudio(): void {
  const context = contextNow();
  if (context?.state === 'suspended') void context.resume().catch(() => undefined);
}

/**
 * A voice that speaks on this device. One the browser marks as not local (Chrome's "Google …" voices) sends
 * the text to its maker's servers to be spoken, so it is never offered or used.
 */
export const speaksOnDevice = (voice: Pick<SpeechSynthesisVoice, 'localService'>): boolean => voice.localService === true;

const pageLanguage = () => (typeof navigator !== 'undefined' ? navigator.language : 'en').slice(0, 2).toLowerCase();

/** The voices on this device in this language (all of this device's when none match), by name. */
export function deviceVoices(all: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const onDevice = all.filter(speaksOnDevice);
  const language = pageLanguage();
  const here = onDevice.filter(voice => voice.lang.toLowerCase().startsWith(language));
  return (here.length ? here : onDevice).slice().sort((first, second) => first.name.localeCompare(second.name));
}

/** The browser's voices that speak on this device, in this language when there are any. */
export function browserVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];
  return deviceVoices(speechSynthesis.getVoices());
}

/**
 * The voice to speak with: the one chosen if it is on this device, else the system's default if it is, else
 * the first on this device in this language. Undefined when the browser hasn't listed its voices yet (its
 * own default speaks) or when no voice on this device is listed (then nothing is spoken).
 */
export function chooseDeviceVoice(all: readonly SpeechSynthesisVoice[], voiceName?: string): SpeechSynthesisVoice | null | undefined {
  if (!all.length) return undefined;
  const chosen = voiceName ? all.find(voice => voice.name === voiceName && speaksOnDevice(voice)) : undefined;
  if (chosen) return chosen;
  const offered = deviceVoices(all);
  const systemDefault = offered.find(voice => voice.default);
  return systemDefault ?? offered[0] ?? null;
}
export function subscribeBrowserVoices(listener: () => void): () => void {
  if (typeof speechSynthesis === 'undefined' || typeof speechSynthesis.addEventListener !== 'function') return () => undefined;
  speechSynthesis.addEventListener('voiceschanged', listener);
  return () => speechSynthesis.removeEventListener('voiceschanged', listener);
}

// ---------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------

interface ElevenRoute { kind: 'eleven'; key: string; voiceId: string; model: string; stability: number; speed?: number }
interface BrowserRoute { kind: 'browser'; voiceName?: string }
type Route = ElevenRoute | BrowserRoute;

interface Piece { text: string; voice: SpeechVoice; tag: string | null; route?: Route }

/** After an ElevenLabs failure, the browser voice for this long. */
const ELEVENLABS_REST_MS = 60_000;
let elevenRestUntil = 0;

let queue: Piece[] = [];
let generation = 0;
let running = false;
let controller: AbortController | null = null;
/** What was just said (ElevenLabs carries its tone on) */
let previousText = '';

/** The chosen speaking speed (1 when none is set), kept within what the voices take */
function speedNow(): number {
  const speed = setting?.speed;
  return typeof speed === 'number' && Number.isFinite(speed) ? Math.min(1.2, Math.max(0.7, speed)) : 1;
}

function routeFor(voice: SpeechVoice, now = Date.now()): Route {
  const key = setting?.elevenLabsKey?.trim();
  const voiceId = voice === 'letters' ? (setting?.lettersVoiceId ?? setting?.assistantVoiceId) : setting?.assistantVoiceId;
  if (key && voiceId && now >= elevenRestUntil) {
    return {
      kind: 'eleven', key, voiceId,
      model: voice === 'letters' ? LETTERS_ELEVENLABS_MODEL : setting?.model || DEFAULT_ELEVENLABS_MODEL,
      stability: stabilityFor(setting?.expression),
      speed: speedNow(),
    };
  }
  return { kind: 'browser', voiceName: setting?.browserVoice };
}

/** The next piece: whole sentences of one voice and tag, up to about PIECE_LIMIT characters (at least one). */
function nextPiece(): Piece | undefined {
  const first = queue.shift();
  if (!first || first.route) return first;
  let text = first.text;
  while (queue.length && !queue[0].route && queue[0].voice === first.voice && queue[0].tag === first.tag
    && (text + queue[0].text).length <= PIECE_LIMIT) {
    text += queue.shift()!.text;
  }
  return { ...first, text };
}

async function playPiece(piece: Piece, myGeneration: number): Promise<void> {
  const route = piece.route ?? routeFor(piece.voice);
  if (route.kind === 'eleven') {
    const text = speakableText(piece.text, performsCues(route.model));
    if (!text) return;
    controller = new AbortController();
    try {
      const audio = await elevenLabsSpeech(text, route, previousText, controller.signal);
      if (myGeneration !== generation) return;
      previousText = `${previousText} ${text}`.slice(-600);
      await driver.playAudio(audio, () => myGeneration === generation);
      return;
    } catch (err) {
      if (myGeneration !== generation || (err instanceof DOMException && err.name === 'AbortError')) return;
      // The browser voice says it instead, and keeps on for a minute
      elevenRestUntil = Date.now() + ELEVENLABS_REST_MS;
      setState({ error: err instanceof Error ? err.message : 'ElevenLabs didn’t answer.' });
    }
  }
  const text = speakableText(piece.text, false);
  if (!text || myGeneration !== generation) return;
  const rate = speedNow();
  await driver.speakBrowser(text, route.kind === 'browser' ? route.voiceName : setting?.browserVoice, ...(rate !== 1 ? [rate] : []));
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  const myGeneration = generation;
  try {
    for (;;) {
      if (myGeneration !== generation) return;
      const piece = nextPiece();
      if (!piece) break;
      setState({ speaking: true, tag: piece.tag });
      await playPiece(piece, myGeneration);
    }
  } catch (err) {
    console.warn('Speech stopped:', err instanceof Error ? err.message : 'unknown error');
  } finally {
    if (myGeneration === generation) {
      running = false;
      setState({ speaking: false, tag: null });
    }
  }
}

function enqueue(pieces: Piece[]): void {
  if (!pieces.length) return;
  queue.push(...pieces);
  if (!state.speaking) setState({ speaking: true, tag: pieces[0].tag });
  void run();
}

/** Stops whatever is playing or waiting (a new message, the chat closing, sign-out). */
export function stop(): void {
  generation++;
  queue = [];
  running = false;
  previousText = '';
  controller?.abort();
  controller = null;
  driver.stopAudio();
  driver.stopBrowser();
  if (state.speaking || state.tag) setState({ speaking: false, tag: null });
}

/** Reads a whole text aloud in the assistant's or the letters' voice, after stopping anything playing. */
export function speak(text: string, options: { voice: SpeechVoice; tag?: string }): void {
  stop();
  enqueue(splitSentences(text).map(sentence => ({ text: sentence, voice: options.voice, tag: options.tag ?? null })));
}

/** A voice to hear in Settings: an ElevenLabs voice (with a model), or a browser voice (none = the best available). */
export type VoicePreview =
  | { kind: 'eleven'; key: string; voiceId: string; model: string; expression?: string }
  | { kind: 'browser'; voiceName?: string };

export function previewVoice(voice: VoicePreview, sample: string): void {
  stop();
  const route: Route = voice.kind === 'eleven'
    ? { kind: 'eleven', key: voice.key, voiceId: voice.voiceId, model: voice.model, stability: stabilityFor(voice.expression ?? setting?.expression) }
    : { kind: 'browser', voiceName: voice.voiceName };
  enqueue([{ text: sample, voice: 'assistant', tag: 'preview', route }]);
}

export interface SpeechStream {
  /** The reply so far: every sentence now complete is queued (once). */
  feed(textSoFar: string): void;
  /** The whole reply: what is left is queued. */
  finish(finalText: string): void;
  /** Its speech is for this tag from now on (the reply's id once it is in the chat). */
  retag(tag: string): void;
  /** Stops it (only if it is still the one playing). */
  cancel(): void;
}

/**
 * A reply read aloud as it arrives: sentences are queued as they complete. Starting one stops
 * anything playing. A text that no longer starts with what was already queued (rewritten) queues nothing more.
 */
export function startSpeechStream(voice: SpeechVoice, tag: string | null = null): SpeechStream {
  stop();
  const myGeneration = generation;
  let queuedText = '';
  let currentTag = tag;
  let done = false;
  const live = () => !done && myGeneration === generation;
  const queueFrom = (text: string, all: boolean) => {
    if (!live() || !text.startsWith(queuedText)) return;
    const sentences = splitSentences(text.slice(queuedText.length));
    const complete = all ? sentences : sentences.slice(0, -1);
    if (!complete.length) return;
    queuedText += complete.join('');
    enqueue(complete.filter(s => s.trim()).map(sentence => ({ text: sentence, voice, tag: currentTag })));
  };
  return {
    feed: text => queueFrom(text, false),
    finish: text => { queueFrom(text, true); done = true; },
    retag: next => {
      if (myGeneration !== generation) return;
      currentTag = next;
      queue = queue.map(piece => ({ ...piece, tag: next }));
      if (state.speaking) setState({ tag: next });
    },
    cancel: () => {
      done = true;
      if (myGeneration === generation) stop();
    },
  };
}

/** Sign-out / lock: silence, and the setting (with the key) dropped. */
export function clearSpeech(): void {
  stop();
  setting = null;
  elevenRestUntil = 0;
  state = { speaking: false, tag: null, error: null };
  notify();
}

/** Settings: the last ElevenLabs failure is read and put away. */
export function clearSpeechError(): void {
  if (state.error) setState({ error: null });
}
