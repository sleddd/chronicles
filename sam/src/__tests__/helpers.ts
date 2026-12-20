import { createSam } from '../sam.js';
import type { Sam, TurnEvent, TurnInput } from '../contract.js';
import { collect, FakeHost, systemTextOf, type FakeHostOptions, type ScriptedReply } from '../testing/fakeHost.js';

/** What kind of request a provider body is, from its system prompt. */
export type RequestKind = 'recap' | 'tidy' | 'summary' | 'titles' | 'letter' | 'letterCheck' | 'letterTitle' | 'reply';

export function requestKind(body: Record<string, unknown>): RequestKind {
  const system = systemTextOf(body) || String(body.instructions ?? '') || JSON.stringify(body.system ?? '');
  if (system.includes('Summarize this conversation')) return 'recap';
  if (system.includes('You maintain the persistent memory')) return 'tidy';
  if (system.includes('to read before every conversation')) return 'summary';
  if (system.includes('Give each conversation below a short title')) return 'titles';
  if (system.includes('You check a letter against a list of numbered rules')) return 'letterCheck';
  if (system.includes('You give a letter a short title')) return 'letterTitle';
  if (/^You are .+, writing a letter to /.test(system)) return 'letter';
  return 'reply';
}

/**
 * Chronicles' own assistant prompt, as a test stands it in: the app always sends its prompt in
 * Standard (AiChat's turnInputFor), so a Standard turn here gets this unless the test gives one.
 */
export const STANDARD_TEST_PROMPT = 'You are In-App AI, the assistant built into Chronicles (a test stand-in for chatSystemPrompt).';

export interface Scenario {
  host: FakeHost;
  sam: Sam;
  /** Replies for reply requests, taken in order (the last one repeats). */
  replies: ScriptedReply[];
  recap: ScriptedReply;
  tidy: ScriptedReply;
  summary: ScriptedReply;
  /** Conversation titles (one call for a batch). */
  titles: ScriptedReply;
  /** Letter drafts, taken in order (the last one repeats). */
  letters: ScriptedReply[];
  letterCheck: ScriptedReply;
  letterTitle: ScriptedReply;
  /** Provider bodies by kind. */
  bodies(kind: RequestKind): Record<string, unknown>[];
  turn(input: Partial<TurnInput> & { message?: string }): Promise<TurnEvent[]>;
}

export function scenario(options: FakeHostOptions = {}): Scenario {
  const host = new FakeHost(options);
  const sam = createSam(host);
  const state: Scenario = {
    host,
    sam,
    replies: [{ text: 'Hello there.' }],
    recap: { text: 'They talked about their garden and decided to plant tomatoes.' },
    tidy: { text: '{"operations":[]}' },
    summary: { text: '{"whereThingsStand":"They are planting a garden."}' },
    titles: { text: '{"titles":[{"number":1,"title":"Planting the garden"}]}' },
    letters: [{ text: 'The seeds are in.\n\nWith love,\nSam' }],
    letterCheck: { text: '{"broken":[]}' },
    letterTitle: { text: 'Spring' },
    bodies: kind => host.providerBodies.filter(body => requestKind(body) === kind),
    turn: input => collect(sam.turn({
      message: input.message ?? 'Hi',
      ...(host.settings.mode === 'standard' && !('standardSystemPrompt' in input) ? { standardSystemPrompt: STANDARD_TEST_PROMPT } : {}),
      ...input,
    })),
  };
  host.responder = body => {
    const kind = requestKind(body);
    if (kind === 'reply') {
      return state.replies.length > 1 ? state.replies.shift()! : state.replies[0];
    }
    if (kind === 'letter') {
      return state.letters.length > 1 ? state.letters.shift()! : state.letters[0];
    }
    return state[kind];
  };
  return state;
}

export const textOfEvents = (events: TurnEvent[]): string =>
  events.filter((event): event is Extract<TurnEvent, { type: 'text' }> => event.type === 'text').map(event => event.text).join('');

export const doneOf = (events: TurnEvent[]) => {
  const done = events.find((event): event is Extract<TurnEvent, { type: 'done' }> => event.type === 'done');
  if (!done) throw new Error(`No done event: ${JSON.stringify(events.filter(event => event.type !== 'text'))}`);
  return done.turn;
};

export const stepsOf = (events: TurnEvent[]) =>
  events.filter((event): event is Extract<TurnEvent, { type: 'step' }> => event.type === 'step');

export const errorOf = (events: TurnEvent[]) =>
  events.find((event): event is Extract<TurnEvent, { type: 'error' }> => event.type === 'error');

/** The last reply request sent. */
export const lastReply = (test: Scenario): Record<string, unknown> => {
  const replies = test.bodies('reply');
  return replies[replies.length - 1];
};

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
