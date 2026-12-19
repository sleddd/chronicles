import { createSam } from '../sam.js';
import type { Sam, TurnEvent, TurnInput } from '../contract.js';
import { collect, FakeHost, systemTextOf, type FakeHostOptions, type ScriptedReply } from '../testing/fakeHost.js';

/** What kind of request a provider body is, from its system prompt. */
export function requestKind(body: Record<string, unknown>): 'recap' | 'tidy' | 'summary' | 'letter' | 'reply' {
  const system = systemTextOf(body) || String(body.instructions ?? '') || JSON.stringify(body.system ?? '');
  if (system.includes('Summarize this conversation')) return 'recap';
  if (system.includes('You maintain the persistent memory')) return 'tidy';
  if (system.includes('to read before every conversation')) return 'summary';
  if (system.includes('## Writing a letter')) return 'letter';
  return 'reply';
}

export interface Scenario {
  host: FakeHost;
  sam: Sam;
  /** Replies for reply requests, taken in order (the last one repeats). */
  replies: ScriptedReply[];
  recap: ScriptedReply;
  tidy: ScriptedReply;
  summary: ScriptedReply;
  letter: ScriptedReply;
  /** Provider bodies by kind. */
  bodies(kind: ReturnType<typeof requestKind>): Record<string, unknown>[];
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
    letter: { text: 'Title: Spring\n\nThe seeds are in.\n\nSam' },
    bodies: kind => host.providerBodies.filter(body => requestKind(body) === kind),
    turn: input => collect(sam.turn({ message: input.message ?? 'Hi', ...input })),
  };
  host.responder = body => {
    const kind = requestKind(body);
    if (kind === 'reply') {
      return state.replies.length > 1 ? state.replies.shift()! : state.replies[0];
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
