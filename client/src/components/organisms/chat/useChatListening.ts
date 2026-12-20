import { useCallback, useEffect, useRef, useState } from 'react';
import { useDictation } from '../../../hooks/useDictation.js';

/*
 * The chat's listening in Audio first, inside Smith, the native app (Smith's on-device
 * speech recognition, through useDictation):
 *  - listening is on or off, and the person always sees which (the orb's rings, the microphone
 *    button, the line over the message box). It goes on when the chat is opened, and on or
 *    off with a tap on the orb or the microphone button;
 *  - while it is on: what is heard goes into the message box as it is said; when the person
 *    stops talking (SEND_AFTER_QUIET_MS without a new word) the message is sent; once the
 *    reply has been written and read aloud, listening carries on. Send sends at once;
 *  - turned off by a tap, it stays off (nothing is sent) until it is tapped on again. Closing
 *    the chat, or a problem with the microphone, turns it off too.
 * It never listens while a reply is being written or spoken (it would hear the reply);
 * `on` stays true through that, so the person still sees it will listen again.
 */

/** How long without a new word before a hands-free message is sent */
export const SEND_AFTER_QUIET_MS = 2000;
/** The pause before listening starts (the chat opening, or the reply's last word) */
export const LISTEN_AFTER_MS = 600;

export const joinHeard = (written: string, heard: string): string =>
  (written.trim() && heard.trim() ? `${written.trimEnd()} ${heard.trim()}` : written.trim() ? written : heard.trim());

export interface ChatListening {
  /** Listening is switched on: the microphone is open now, or will be again after the reply */
  on: boolean;
  /** The microphone is open right now */
  listening: boolean;
  /** The words being heard right now, not settled yet ('' when there are none) */
  liveWords: string;
  error: string | null;
  /** A tap on the orb or the microphone button: listening on, or off (sending nothing) */
  toggle: () => void;
  /** For Send: everything written and heard so far; the microphone stops */
  takeForSend: (written: string) => string;
}

export function useChatListening(options: {
  /** Audio first is on and Smith offers speech: otherwise nothing here ever listens */
  offered: boolean;
  /** The chat is open */
  open: boolean;
  /** Listening may start now: the chat is on, and no reply is being written or spoken */
  ready: boolean;
  /** What is in the message box */
  written: string;
  /** A settled stretch of speech, to add to the message box */
  addHeard: (text: string) => void;
  /** Sends the message (the caller takes its text with takeForSend) */
  send: () => void;
}): ChatListening {
  const { offered, open, ready, written } = options;
  const addHeardRef = useRef(options.addHeard);
  addHeardRef.current = options.addHeard;
  const sendRef = useRef(options.send);
  sendRef.current = options.send;
  // After Send took the words: the same words arriving as the microphone's last stretch are dropped
  const dropHeardRef = useRef(false);

  const dictation = useDictation({
    onFinalResult: text => { if (!dropHeardRef.current) addHeardRef.current(text); },
  });
  const { isListening: listening, startListening, stopListening } = dictation;
  const liveWords = listening ? dictation.interimText : '';
  const listeningRef = useRef(listening);
  listeningRef.current = listening;
  const liveWordsRef = useRef(liveWords);
  liveWordsRef.current = liveWords;

  const [handsFree, setHandsFree] = useState(false);
  const handsFreeRef = useRef(handsFree);
  handsFreeRef.current = handsFree;

  // Opening the chat starts hands-free; closing it (or Audio first going off) ends it
  useEffect(() => {
    if (open && offered) { setHandsFree(true); return; }
    setHandsFree(false);
    if (listeningRef.current) stopListening();
  }, [open, offered, stopListening]);

  // A problem with the microphone or speech recognition ends hands-free (no restarting into it)
  useEffect(() => { if (dictation.error) setHandsFree(false); }, [dictation.error]);

  // Hands-free: listen when the chat opens, and again once each reply is done
  useEffect(() => {
    if (!handsFree || !ready || listening) return;
    const timer = setTimeout(() => { dropHeardRef.current = false; startListening(); }, LISTEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [handsFree, ready, listening, startListening]);

  // Hands-free: they stopped talking, so the message goes
  useEffect(() => {
    if (!handsFree || !listening || !(written.trim() || liveWords.trim())) return;
    const timer = setTimeout(() => sendRef.current(), SEND_AFTER_QUIET_MS);
    return () => clearTimeout(timer);
  }, [handsFree, listening, written, liveWords]);

  const toggle = useCallback(() => {
    if (handsFreeRef.current || listeningRef.current) {
      setHandsFree(false);
      if (listeningRef.current) stopListening();
    } else {
      // On: the listening effect opens the microphone as soon as it may
      dropHeardRef.current = false;
      setHandsFree(true);
    }
  }, [stopListening]);

  const takeForSend = useCallback((writtenNow: string) => {
    const text = joinHeard(writtenNow, liveWordsRef.current);
    if (listeningRef.current) {
      dropHeardRef.current = true;
      stopListening();
    }
    return text;
  }, [stopListening]);

  return { on: handsFree, listening, liveWords, error: dictation.error, toggle, takeForSend };
}
