import { useLayoutEffect, useSyncExternalStore } from 'react';
import { ChatMarkdown } from '../../molecules/ChatMarkdown.js';
import { Msg, ToolNote, Typing } from './chatStyles.js';

/*
 * The reply on its way. Kept in a small store of its own, outside the chat's state, so each piece
 * that streams in redraws this one bubble only — never the thread above it.
 */

export interface LiveReplyState {
  /** What may show so far (only text already screened) */
  text: string;
  /** A tool is being used ("Looking something up…") */
  tool: boolean;
  /** The text shows (the message is rated and nothing in the reply needs a review); otherwise the dots */
  show: boolean;
}

export interface LiveReplyStore {
  get(): LiveReplyState | null;
  set(next: LiveReplyState | null): void;
  subscribe(listener: () => void): () => void;
}

export function createLiveReplyStore(): LiveReplyStore {
  let state: LiveReplyState | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      if (next === state || (next && state && next.text === state.text && next.tool === state.tool && next.show === state.show)) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The bubble for the reply on its way: the text as it is screened, or the thinking dots. `onGrow` follows it down the thread. */
export function LiveReply({ store, assistantName, onGrow }: { store: LiveReplyStore; assistantName: string; onGrow: () => void }) {
  const live = useSyncExternalStore(store.subscribe, store.get, store.get);
  useLayoutEffect(() => { onGrow(); }, [live, onGrow]);
  if (live?.show) {
    return (
      <Msg $role="assistant" aria-busy="true">
        <ChatMarkdown text={live.text} />
        {live.tool && <ToolNote role="status">Looking something up…</ToolNote>}
      </Msg>
    );
  }
  return (
    <Msg $role="assistant" role="status" aria-label={`${assistantName} is replying`}>
      <Typing aria-hidden="true"><span /><span /><span /></Typing>
      {live?.tool && <ToolNote>Looking something up…</ToolNote>}
    </Msg>
  );
}
