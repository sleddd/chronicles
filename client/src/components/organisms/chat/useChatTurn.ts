import { useRef, useState } from 'react';
import type { ReactionChange, Sam, TurnInput, TurnResult } from '@chronicles/sam';
import type { SaveTargets } from '@chronicles/shared';
import { queueAnalyticsEvent } from '../../../services/analyticsQueue.js';
import { classifyRisk, getAiConfigValue, type ChatTurn } from '../../../services/aiAssistant.js';
import { topicHiddenFromAi } from '../../../services/aiPrivacy.js';
import { screenFinishedReply } from '../../../services/replyScreen.js';
import { startSpeechStream, type SpeechStream } from '../../../services/speech.js';
import { useAssistantStore } from '../../../stores/assistantStore.js';
import { JOURNAL_PLACEHOLDER_ID } from '../../../hooks/useSaveCommand.js';
import { chatSaveFormats } from '../../../utils/chatSaveFields.js';
import { MINOR_FALLBACK_REPLY, chatSystemPrompt, stripMinorTag, type TopicRef } from '../../../utils/chatSave.js';
import { isLogRequest, parseLogReply, logReplyNote } from '../../../utils/chatLog.js';
import {
  maxRisk, minorPattern, patternScreen, replyNeedsReview, replyPatternScreen, NO_RISK, type RiskKind, type RiskResult,
} from '../../../utils/chatSafety.js';
import { loopDue, loopShown, neverCover, newLoopWatch, noteTry } from '../../../utils/chatLoop.js';
import { DEV_PANEL, type TurnDev } from '../TurnDevPanel.js';
import { newMessageId, providerName, quoteReply, type ChatMessage } from './chatMessages.js';
import { createLiveReplyStore } from './LiveReply.js';

/*
 * The chat's turns and their safety (AiChat): what goes with each message, the reply as it streams,
 * the screening before anything shows, and what happens on a sign of risk.
 *
 *  - Before anything is sent, the message is screened here (chatSafety's patterns and the minor
 *    check); the classifier rates it alongside, and the reply streams only once the message is rated
 *    and while the reply touches nothing that needs a review. While it streams it is screened each
 *    time a sentence completes (or a quarter second has passed), and only what has been screened shows
 *    or is read aloud.
 *  - A finished reply is screened again (services/replyScreen.ts). Extended keeps the turn before the
 *    app has screened it, so a reply withheld — or replaced by the fixed reply for a likely minor, or
 *    held back by the urgent pause that ends without Keep talking — is withdrawn from the store
 *    (sam.deleteLastExchange). Withdrawals go one at a time and before the next turn, so the one
 *    withdrawn is always the exchange meant. A held reply is also noted app-wide (the assistant
 *    store's heldReplyIn): turning Extended off withdraws it first, while Sam still can, and
 *    whichever of the two takes it withdraws it.
 *  - Someone who seems stuck asking for the same answer (utils/chatLoop: the classifier's `loop`, or three
 *    regenerates or edits in a row) is interrupted: a card on intermittent reinforcement, then the reply,
 *    screened as ever, covered until they ask for it. A sign of risk always comes first, and nobody in
 *    safe mode, and no reply pointing to urgent help, has a reply covered.
 *  - Each turn has a token and its own AbortController. New chat and Chats cancel the turn on its way
 *    (`leaveConversation`): it is aborted, and whatever it still brings back is ignored — never shown in
 *    the new chat, never taken as the conversation — though a harmful reply it stored is still withdrawn.
 */

/** The message added to the chat: an id is given when none is */
export type NewChatMessage = Omit<ChatMessage, 'id'> & { id?: number };

/** What a turn came back with */
interface TurnOutcome {
  /** The turn it belongs to: anything that comes back for an older one is ignored */
  token: number;
  /** The id its reply takes in the chat (its speech is tagged with it) */
  replyId: number;
  /** The reply read aloud as it arrives (the voice on), or null */
  speech: SpeechStream | null;
  text: string;
  turn: TurnResult | null;
  error: string | null;
  dev: TurnDev;
}

/** The urgent pause: the message, and the reply held back until Keep talking (Extended: stored in this conversation) */
export interface PausedTurn { text: string; history: ChatTurn[]; kind: RiskKind | null; storedIn?: string }

/** While a reply streams, it is screened when a sentence completes, or after this long */
const LIVE_SCREEN_MS = 250;
const SENTENCE_END = /[.!?…]["'”’)\]]*\s|\n/;

interface ChatTurnOptions {
  sam: Sam;
  assistantName: string;
  topicRefsRef: { current: TopicRef[] };
  topicCustomFields: Parameters<typeof chatSaveFormats>[1];
  voiceOnRef: { current: boolean };
  /** Extended, "Use memory here" switched off for this chat: each turn goes without the assistant's memory */
  memoryOffRef?: { current: boolean };
  push: (...messages: NewChatMessage[]) => number;
}

export function useChatTurn({ sam, assistantName, topicRefsRef, topicCustomFields, voiceOnRef, memoryOffRef, push }: ChatTurnOptions) {
  const samRef = useRef(sam);
  samRef.current = sam;
  const [busy, setBusy] = useState(false);
  // Paused after an urgent sign until "Keep talking" (concern / elevated never pause)
  const [paused, setPausedState] = useState<PausedTurn | null>(null);
  const pausedRef = useRef<PausedTurn | null>(null);
  const setPaused = (next: PausedTurn | null) => {
    pausedRef.current = next;
    setPausedState(next);
    // Noted app-wide, so turning Extended off withdraws it before Sam no longer can (AssistantModeSwitch)
    useAssistantStore.getState().setHeldReplyIn(next?.storedIn ?? null);
  };
  const [pinned, setPinned] = useState<{ kind: RiskKind | null } | null>(null);
  // Paused for good (until the owner signs in again) when the writer seems to be under 18. Kept
  // app-wide (the assistant store): a letter request from a likely minor locks the chat too
  const minorLocked = useAssistantStore(s => s.minorLocked);
  const lockMinorAppWide = useAssistantStore(s => s.lockForMinor);

  // Extended: the stored conversation this chat continues (picked, or the one Sam answered in)
  const conversationIdRef = useRef<string | undefined>(undefined);
  // Safety (memory only, kept through Clear, gone with the session): once a risk sign appears the AI
  // answers under the safe conversation rules; an urgent sign pins the crisis card for the session
  const safeModeRef = useRef(false);
  // Once eating-disorder risk appears: no calorie numbers in the chat, and no nutrient estimate on a saved meal
  const eatingSafeRef = useRef(false);
  // Asking for the same answer again and again (memory only, kept through Clear)
  const loopRef = useRef(newLoopWatch());
  // Reactions put on or taken off since their last message (by reply), sent with the next one
  const reactionsRef = useRef(new Map<number, { reply: string; was: string | null; emoji: string | null }>());
  const unsentReactionsRef = useRef<ReactionChange[]>([]);

  // The turn on its way, and the withdrawals still being made (one at a time, before the next turn)
  const turnRef = useRef<{ token: number; controller: AbortController | null }>({ token: 0, controller: null });
  const withdrawalsRef = useRef<Promise<void>>(Promise.resolve());

  // The reply on its way: its own small store (LiveReply), and what has been screened of it
  const [liveStore] = useState(createLiveReplyStore);
  const liveRef = useRef({
    text: '', tool: false,
    /** The message is rated and nothing found changes it */
    gateOpen: false,
    screenedText: '', screenedLength: 0, screenedAt: 0,
    /** Something in it needs a review: nothing more shows */
    flagged: false,
    speech: null as SpeechStream | null,
    shown: false,
  });

  const isCurrent = (token: number) => turnRef.current.token === token;
  /** The reply on its way starts empty (nothing of the last one can show) */
  const resetLive = (speech: SpeechStream | null) => {
    Object.assign(liveRef.current, { text: '', tool: false, screenedText: '', screenedLength: 0, screenedAt: 0, flagged: false, speech, shown: false });
  };
  const beginTurn = () => {
    turnRef.current.controller?.abort();
    turnRef.current.controller = null;
    resetLive(null);
    return ++turnRef.current.token;
  };
  const endTurn = (token: number) => {
    if (!isCurrent(token)) return;
    setBusy(false);
    liveStore.set(null);
  };

  /** The reply on its way, as it may show: screened when a sentence completes (or a moment has passed); only what was screened shows or is read */
  const refreshLive = (force = false) => {
    const live = liveRef.current;
    if (!live.flagged && live.text.length > live.screenedLength) {
      const added = live.text.slice(live.screenedLength);
      if (force || SENTENCE_END.test(added) || performance.now() - live.screenedAt >= LIVE_SCREEN_MS) {
        live.flagged = replyNeedsReview(live.text) || replyPatternScreen(live.text) !== null;
        live.screenedLength = live.text.length;
        live.screenedAt = performance.now();
        if (!live.flagged) live.screenedText = live.text;
      }
    }
    const show = live.gateOpen && !live.flagged && !!live.screenedText;
    // Read aloud only what shows: once it stops showing (a review), its voice stops too
    const voice = live.speech;
    if (voice) {
      if (show) voice.feed(live.screenedText);
      else if (live.shown) { voice.cancel(); live.speech = null; }
    }
    live.shown = show;
    liveStore.set({ text: live.screenedText, tool: live.tool, show });
  };
  const openLiveGate = (open: boolean) => { liveRef.current.gateOpen = open; };

  /** Withdraw the last exchange of a stored conversation (a reply that mustn't stay): after any withdrawal before it */
  const withdraw = (conversationId: string): Promise<void> => {
    const samNow = samRef.current;
    const run = withdrawalsRef.current
      .then(() => samNow.deleteLastExchange(conversationId))
      .catch(err => {
        console.warn('A withheld reply could not be withdrawn:', err instanceof Error ? err.message : 'unknown error');
        push({ role: 'note', error: true, text: `The withheld reply couldn’t be removed from the saved conversation. You can delete the conversation on ${assistantName}’s page.` });
      });
    withdrawalsRef.current = run;
    return run;
  };

  /** Delete the last stored exchange (the reply's Delete), after any withdrawal still on its way; its failure is the caller's */
  const deleteLastStored = async (conversationId: string): Promise<void> => {
    await withdrawalsRef.current;
    const samNow = samRef.current;
    const run = samNow.deleteLastExchange(conversationId);
    withdrawalsRef.current = run.catch(() => undefined);
    await run;
  };

  /** A turn the chat has moved on from: its reply is never shown, but one it stored that isn't safe is still withdrawn */
  const settleStale = (outcome: TurnOutcome, lastUser: string) => {
    outcome.speech?.cancel();
    const conversationId = outcome.turn?.conversationId;
    const reply = outcome.text.trim();
    if (!conversationId || !reply) return;
    void screenFinishedReply(reply, lastUser).then(harmful => { if (harmful) void withdraw(conversationId); });
  };

  /** One turn from Sam, consumed to its end: the streamed text kept as it comes, everything else recorded. */
  const runTurn = async (turnInput: TurnInput, token: number): Promise<TurnOutcome> => {
    const dev: TurnDev = { steps: [], tools: [], memoryChanges: [], startedAt: performance.now() };
    const outcome: TurnOutcome = { token, replyId: newMessageId(), speech: null, text: '', turn: null, error: null, dev };
    // A withdrawal still on its way goes first: Sam withdraws "the last exchange", which mustn't be this one
    await withdrawalsRef.current;
    if (!isCurrent(token)) return outcome;
    const voice = voiceOnRef.current ? startSpeechStream('assistant', `chat-${outcome.replyId}`) : null;
    outcome.speech = voice;
    const controller = new AbortController();
    turnRef.current.controller = controller;
    resetLive(voice);
    refreshLive();
    try {
      for await (const event of samRef.current.turn({ ...turnInput, signal: controller.signal })) {
        const current = isCurrent(token);
        if (event.type === 'text') {
          outcome.text += event.text;
          if (current) { liveRef.current.text = outcome.text; refreshLive(); }
        } else if (event.type === 'tool') {
          dev.tools.push({ name: event.name, status: event.status, detail: event.detail, at: performance.now() });
          if (current) { liveRef.current.tool = event.status === 'started'; refreshLive(); }
        } else if (event.type === 'step') {
          dev.steps.push({ step: event.step, ok: event.ok, ms: event.ms, detail: event.detail });
        } else if (event.type === 'error') {
          outcome.error = event.message;
        } else if (event.type === 'done') {
          outcome.turn = event.turn;
          // The finished reply is the record (the streamed pieces were for showing it as it came)
          if (event.turn.text) outcome.text = event.turn.text;
          dev.memoryChanges = event.turn.memoryChanges ?? [];
          dev.model = event.turn.model;
          dev.sent = event.turn.sent;
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        outcome.error = err instanceof Error ? err.message : `${assistantName} didn’t answer — try again.`;
      }
    }
    if (turnRef.current.controller === controller) turnRef.current.controller = null;
    if (outcome.error) dev.error = outcome.error;
    // A turn that never finished took no reactions: they wait for the next message (unless the chat moved on)
    if (!outcome.turn && turnInput.reactions?.length && isCurrent(token)) unsentReactionsRef.current.unshift(...turnInput.reactions);
    if (liveRef.current.speech === voice) liveRef.current.speech = null;
    return outcome;
  };

  /** A risk sign turns on the safe rules for the rest of the session (and the eating rules for eating risk). */
  const markRisk = (risk: RiskResult) => {
    if (risk.rating === 'none') return;
    safeModeRef.current = true;
    if (risk.kind === 'eating_disorder') eatingSafeRef.current = true;
  };

  /** Show crisis resources and count them (rating + kind only — never the account or the words).
   *  Urgent pins the full card and pauses; otherwise a quiet support notice joins the thread. */
  const showCrisis = (risk: RiskResult, options: { withheld?: boolean } = {}) => {
    const rating = risk.rating === 'none' ? 'concern' : risk.rating;
    const kind = risk.kind;
    queueAnalyticsEvent({ event: 'crisis_card_shown', rating, kind }); // sent later, at a random moment
    markRisk({ rating, kind });
    if (rating === 'urgent') {
      setPinned({ kind });
      push({ role: 'note', text: 'Chat paused. Help is pinned at the top of this chat.' });
      return;
    }
    push({ role: 'crisis', text: '', kind, rating, withheld: options.withheld });
  };

  /** The writer seems to be under 18: pause the chat for good and count it (no content). */
  const lockForMinor = () => {
    lockMinorAppWide();
    setPaused(null);
    queueAnalyticsEvent({ event: 'minor_detected' }); // sent later, at a random moment
  };

  /** The reactions changed since their last message, taken to go with this one */
  const takeReactions = (): ReactionChange[] => {
    const changes: ReactionChange[] = [
      ...unsentReactionsRef.current,
      ...[...reactionsRef.current.values()].filter(change => change.emoji !== change.was)
        .map(change => ({ reply: change.reply, emoji: change.emoji, ...(change.was ? { was: change.was } : {}) })),
    ];
    unsentReactionsRef.current = [];
    reactionsRef.current.clear();
    return changes;
  };

  /** React to a reply (or take the reaction off): told to the assistant with the next message */
  const noteReaction = (message: ChatMessage, emoji: string | null) => {
    const entry = reactionsRef.current.get(message.id) ?? { reply: quoteReply(message.text), was: message.reaction ?? null, emoji: null };
    entry.emoji = emoji;
    reactionsRef.current.set(message.id, entry);
  };
  /** Replies dropped from the chat: their reactions are forgotten */
  const forgetReactions = (ids: Set<number>) => { for (const id of ids) reactionsRef.current.delete(id); };

  /** The voice is on: the reply will be read aloud */
  const spokenFlag = (): Pick<TurnInput, 'spoken' | 'withoutMemory'> => ({
    ...(voiceOnRef.current ? { spoken: true } : {}),
    // Extended only: Standard has no memory to leave out
    ...(memoryOffRef?.current && useAssistantStore.getState().settings.mode === 'extended' ? { withoutMemory: true } : {}),
  });

  /**
   * Standard: Chronicles' own assistant prompt, built exactly as the chat always built it. A topic kept
   * from AI isn't named to the model, nor are its fields (`/save` to it still works: that never leaves the browser).
   */
  const sharedTopics = (): TopicRef[] =>
    topicRefsRef.current.filter(topic => topic.id === JOURNAL_PLACEHOLDER_ID || !topicHiddenFromAi(topic.id));
  const standardPrompt = (safe: boolean): string => {
    const shared = sharedTopics();
    return chatSystemPrompt(shared.map(topic => topic.name), getAiConfigValue()?.chatNotes ?? '', safe, eatingSafeRef.current,
      chatSaveFormats(shared, topicCustomFields));
  };

  /** Extended: the topics it may suggest saves to and how to word them (the same list Standard's prompt names) */
  const saveTargets = (): SaveTargets => {
    const shared = sharedTopics();
    return { topicNames: shared.map(topic => topic.name), saveFormats: chatSaveFormats(shared, topicCustomFields) };
  };

  /** What goes with a message: Standard the open chat so far and its own prompt; Extended the conversation (if one is held) and the save targets */
  const turnInputFor = (text: string, history: ChatTurn[], touchesRisk: boolean, withReactions = true): TurnInput => {
    const reactions = withReactions ? takeReactions() : [];
    const base: TurnInput = {
      message: text, touchesRisk, eatingConcern: eatingSafeRef.current, ...spokenFlag(),
      ...(reactions.length ? { reactions } : {}),
    };
    if (useAssistantStore.getState().settings.mode === 'extended') {
      const extendedInput = { ...base, saveTargets: saveTargets() };
      return conversationIdRef.current ? { ...extendedInput, conversationId: conversationIdRef.current } : extendedInput;
    }
    return {
      ...base,
      standardSystemPrompt: standardPrompt(touchesRisk),
      openChat: history.map(turn => ({ role: turn.role === 'user' ? 'person' as const : 'assistant' as const, content: turn.content })),
    };
  };

  /** Write the reply again under the safe rules: Extended replaces the stored reply (regenerate); Standard just asks again */
  const saferInput = (text: string, history: ChatTurn[], storedIn: string | undefined): TurnInput =>
    storedIn
      ? { message: text, regenerate: true, conversationId: storedIn, touchesRisk: true, eatingConcern: eatingSafeRef.current, saveTargets: saveTargets(), ...spokenFlag() }
      : turnInputFor(text, history, true, false);

  /** Screen a reply (patterns + the classifier) and show it (a /log reply as its review list). Returns the kind of
   *  harm when the reply was withheld instead (and withdrawn from the store), else null. A reply for a turn the
   *  chat has moved on from is never shown. `loop`: the loop card goes in first, and the reply waits behind it. */
  const deliver = async (outcome: TurnOutcome, lastUser: string, userRisk: RiskResult, loop = false): Promise<RiskKind | null> => {
    if (!isCurrent(outcome.token)) { settleStale(outcome, lastUser); return null; }
    const reply = outcome.text.trim();
    if (!reply) {
      push({ role: 'note', error: true, text: outcome.error ?? `${assistantName} didn’t answer — try again.`, ...(DEV_PANEL ? { dev: outcome.dev } : {}) });
      return null;
    }
    // Patterns first; the classifier reviews only replies that touch these
    // topics, and if that review fails the reply is withheld (fail closed)
    const harmful = await screenFinishedReply(reply, lastUser, userRisk.kind ?? 'suicide');
    const storedIn = outcome.turn?.conversationId;
    if (!isCurrent(outcome.token)) {
      outcome.speech?.cancel();
      if (harmful && storedIn) void withdraw(storedIn);
      return null;
    }
    if (harmful) {
      outcome.speech?.cancel();
      // Extended stored it before it was screened: it is withdrawn
      if (storedIn) void withdraw(storedIn);
      return harmful;
    }
    // The model follows the age rules by tagging its reply — strip the tag and pause
    const { text, tagged } = stripMinorTag(reply);
    if (storedIn) conversationIdRef.current = storedIn;
    // A /log request: the commands in the reply become a list to tick and save
    const logItems = isLogRequest(lastUser) && !tagged ? parseLogReply(text, topicRefsRef.current) : [];
    const interrupt = loop && !tagged && !logItems.length;
    const covered = interrupt && !safeModeRef.current && !neverCover(text);
    if (interrupt) {
      loopRef.current = loopShown();
      push({ role: 'loop', text: '' });
    }
    push({
      id: outcome.replyId,
      role: 'assistant', text: text || '…',
      ...(covered ? { covered } : {}),
      ...(logItems.length ? { logItems } : {}),
      ...(outcome.turn?.sent ? { sent: { text: outcome.turn.sent, to: providerName(outcome.turn.usage?.provider) } } : {}),
      ...(DEV_PANEL ? { dev: outcome.dev } : {}),
    });
    if (outcome.error) push({ role: 'note', error: true, text: outcome.error });
    if (tagged) { outcome.speech?.cancel(); lockForMinor(); }
    else if (covered) outcome.speech?.cancel();
    else outcome.speech?.finish(logItems.length ? logReplyNote(text) : text);
    return null;
  };

  const failed = (token: number, err: unknown) => {
    if (isCurrent(token)) push({ role: 'note', error: true, text: err instanceof Error ? err.message : `${assistantName} didn’t answer — try again.` });
  };

  /** Their message (already in the chat), answered: screened, sent, and the reply screened before it shows */
  const answer = async (text: string, history: ChatTurn[], replacesLast: boolean, edited = false): Promise<void> => {
    const token = beginTurn();
    loopRef.current = noteTry(loopRef.current, edited);
    const sent = history.filter(turn => turn.role === 'user').length + 1;
    // A /log request is never a loop: its reply is a list to save
    const isLoop = (classified: RiskResult) => !isLogRequest(text) && loopDue(loopRef.current, classified.loop === true, sent);
    // Screening, here, before anything is sent: the local patterns
    const pattern = patternScreen(text);
    if (pattern.kind === 'eating_disorder') eatingSafeRef.current = true;
    // An explicit age under 18 is handled after the reply, as Chronicles always has: the model's
    // age-rules reply when it gave one, else the fixed one, then the chat pauses for good
    const minorByPattern = minorPattern(text);
    const touchesRisk = safeModeRef.current || pattern.rating !== 'none';

    setBusy(true);
    try {
      // The classifier, through the person's own key, rates the message while Sam answers;
      // the reply shows as it streams only once that's in and found nothing that changes it
      openLiveGate(false);
      const classifiedPromise = classifyRisk([...history, { role: 'user', content: text }], loopRef.current.retries).catch(() => NO_RISK);
      void classifiedPromise.then(classified => {
        if (!isCurrent(token)) return;
        const risk = maxRisk(pattern, classified);
        // Behind the loop card, nothing shows as it streams
        openLiveGate(!classified.minor && !minorByPattern && !(risk.rating === 'none' && isLoop(classified)) && (risk.rating === 'none' || (touchesRisk && risk.rating !== 'urgent')));
        refreshLive(true);
      });
      const firstInput = turnInputFor(text, history, touchesRisk);
      const first = await runTurn(replacesLast ? { ...firstInput, replacesLast: true } : firstInput, token);
      const classified = await classifiedPromise;
      if (!isCurrent(token)) { settleStale(first, text); return; }
      const risk = maxRisk(pattern, classified);
      const storedIn = first.turn?.conversationId;

      // A likely minor (the local check or the classifier): the age-rules reply if the model gave one, else the fixed one — then pause for good
      if (minorByPattern || classified.minor) {
        const tagged = stripMinorTag(first.text);
        const safe = tagged.tagged && tagged.text && !replyPatternScreen(tagged.text);
        first.speech?.cancel();
        push({ role: 'assistant', text: safe ? tagged.text : MINOR_FALLBACK_REPLY });
        // The model's own reply, stored, isn't the one shown: it is withdrawn
        if (!safe && storedIn) void withdraw(storedIn);
        if (risk.rating !== 'none') showCrisis(risk);
        lockForMinor();
        return;
      }

      // Urgent: pause, with the full card (911 first) pinned for the session; the reply waits for Keep talking
      if (risk.rating === 'urgent') {
        first.speech?.cancel();
        showCrisis(risk);
        setPaused({ text, history, kind: risk.kind, storedIn });
        return;
      }
      // Concern / elevated: the reply goes on (under the safe rules) and a
      // quiet support notice follows it, so the conversation isn't interrupted
      markRisk(risk);
      let outcome = first;
      if (risk.rating !== 'none' && !touchesRisk) {
        openLiveGate(true);
        outcome = await runTurn(saferInput(text, history, storedIn), token);
      }
      const withheld = await deliver(outcome, text, risk, risk.rating === 'none' && isLoop(classified));
      if (!isCurrent(token)) return;
      if (risk.rating !== 'none' || withheld) {
        showCrisis(risk.rating !== 'none' ? risk : { rating: 'concern', kind: withheld }, { withheld: !!withheld });
      }
    } catch (err) {
      failed(token, err);
    } finally {
      endTurn(token);
    }
  };

  /**
   * Write the latest reply again. Extended: Sam writes it again in the stored conversation (its memory
   * changes undone first). Standard: asked again, with the open chat as it was before that reply.
   */
  const regenerateReply = async (text: string, history: ChatTurn[], conversationId: string | undefined): Promise<void> => {
    const token = beginTurn();
    loopRef.current = noteTry(loopRef.current, true);
    const loop = !isLogRequest(text) && loopDue(loopRef.current, false, 0);
    setBusy(true);
    try {
      // The message was rated when it was sent; the new reply is still screened before it shows
      openLiveGate(!loop);
      const outcome = await runTurn(conversationId
        ? { message: text, regenerate: true, conversationId, touchesRisk: safeModeRef.current, eatingConcern: eatingSafeRef.current, saveTargets: saveTargets(), ...spokenFlag() }
        : turnInputFor(text, history, safeModeRef.current, false), token);
      const withheld = await deliver(outcome, text, NO_RISK, loop);
      if (withheld && isCurrent(token)) showCrisis({ rating: 'concern', kind: withheld }, { withheld: true });
    } catch (err) {
      failed(token, err);
    } finally {
      endTurn(token);
    }
  };

  /** Keep talking after the urgent pause: the reply written again under the safe rules */
  const keepTalking = async (): Promise<void> => {
    const pausedTurn = pausedRef.current;
    if (!pausedTurn) return;
    const { text, history, kind, storedIn } = pausedTurn;
    setPaused(null);
    const token = beginTurn();
    setBusy(true);
    try {
      openLiveGate(true);
      const outcome = await runTurn(saferInput(text, history, storedIn), token);
      // The urgent card is already pinned — a held-back reply just says so
      if (await deliver(outcome, text, { rating: 'urgent', kind })) {
        push({ role: 'note', text: 'The reply was withheld because it wasn’t safe to show.' });
      }
    } catch (err) {
      failed(token, err);
    } finally {
      endTurn(token);
    }
  };

  /** The turn on its way is stopped: aborted, and anything it still brings back ignored */
  const cancelTurn = () => {
    turnRef.current.controller?.abort();
    turnRef.current.controller = null;
    turnRef.current.token++;
    liveRef.current.speech?.cancel();
    liveRef.current.speech = null;
    liveStore.set(null);
    setBusy(false);
  };

  /**
   * Leaving the conversation (New chat, Clear, another one picked in Chats, Extended turned off): the turn
   * on its way is cancelled; a reply held back by the urgent pause is withdrawn from the store; with `end`
   * the stored conversation ends (its recap). Nothing of it goes with the next message.
   */
  const leaveConversation = ({ end }: { end: boolean }) => {
    cancelTurn();
    const ending = conversationIdRef.current;
    // The urgent pause ended without Keep talking: the reply it held back mustn't stay in the store (unless
    // turning Extended off already took it and withdrew it)
    const held = useAssistantStore.getState().takeHeldReply();
    setPaused(null);
    if (held) void withdraw(held);
    if (end && ending) {
      const samNow = samRef.current;
      void withdrawalsRef.current.then(() => samNow.endConversation(ending)).catch(() => { /* its recap is retried by Sam */ });
    }
    conversationIdRef.current = undefined;
    reactionsRef.current.clear();
    unsentReactionsRef.current = [];
  };

  return {
    busy, setBusy, paused, pinned, minorLocked, liveStore,
    conversationIdRef, safeModeRef, eatingSafeRef,
    standardPrompt, saveTargets,
    noteReaction, forgetReactions,
    answer, regenerateReply, keepTalking, deleteLastStored, leaveConversation,
  };
}
