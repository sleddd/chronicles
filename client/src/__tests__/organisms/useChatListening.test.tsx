import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import { LISTEN_AFTER_MS, SEND_AFTER_QUIET_MS, joinHeard, useChatListening } from '../../components/organisms/chat/useChatListening.js';
import { installFakeSmith, type FakeSmith } from '../../test/fakeSmith.js';

let smith: FakeSmith | null = null;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { smith?.remove(); smith = null; vi.useRealTimers(); });

/** Lets the bridge's answers (promises) land */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });

/** The hook with a message box, as the chat holds it */
function chat(start: { open: boolean; ready?: boolean; offered?: boolean; dictate?: boolean }) {
  const sent: string[] = [];
  const view = renderHook((props: { open: boolean; ready: boolean; offered: boolean }) => {
    const [written, setWritten] = useState('');
    const listening = useChatListening({
      dictate: start.dictate ?? false,
      ...props,
      written,
      addHeard: heard => setWritten(current => joinHeard(current, heard)),
      send: () => {
        const text = listening.takeForSend(written).trim();
        if (text) { sent.push(text); setWritten(''); }
      },
    });
    return { listening, written, setWritten };
  }, { initialProps: { open: start.open, ready: start.ready ?? true, offered: start.offered ?? true } });
  return { view, sent };
}

describe('the chat listening inside Smith', () => {
  it('Send with the microphone on stops it and sends what was written and heard, once', async () => {
    smith = installFakeSmith();
    const { view, sent } = chat({ open: false });
    act(() => view.result.current.setWritten('Note this:'));
    act(() => view.result.current.listening.toggle());
    await wait(LISTEN_AFTER_MS);
    expect(view.result.current.listening.on).toBe(true);
    act(() => smith!.emit('speech.partial', { text: 'I walked two miles' }));
    expect(view.result.current.listening.liveWords).toBe('I walked two miles');

    let text = '';
    act(() => { text = view.result.current.listening.takeForSend(view.result.current.written); });
    expect(text).toBe('Note this: I walked two miles');
    await settle();
    expect(smith.calls('speech.stop')).toHaveLength(1);
    // Smith sends the same words as the microphone's last stretch: they don't land in the box again
    act(() => smith!.emit('speech.final', { text: 'I walked two miles' }));
    expect(view.result.current.written).toBe('Note this:');
    expect(sent).toEqual([]);
  });

  it('a tap turns listening on, and a tap turns it off for good: nothing is sent, nothing restarts', async () => {
    smith = installFakeSmith();
    const { view, sent } = chat({ open: false });
    expect(view.result.current.listening.on).toBe(false);
    act(() => view.result.current.listening.toggle());
    await wait(LISTEN_AFTER_MS);
    expect(view.result.current.listening.on).toBe(true);
    expect(view.result.current.listening.listening).toBe(true);
    act(() => smith!.emit('speech.partial', { text: 'this is for someone else' }));

    act(() => view.result.current.listening.toggle());
    await wait(SEND_AFTER_QUIET_MS * 3);
    expect(view.result.current.listening.on).toBe(false);
    expect(view.result.current.listening.listening).toBe(false);
    expect(sent).toEqual([]);
    expect(smith.calls('speech.start')).toHaveLength(1);
  });

  it('it can be turned off while the reply is on its way, and then does not start again', async () => {
    smith = installFakeSmith();
    const { view } = chat({ open: true });
    await wait(LISTEN_AFTER_MS);
    act(() => smith!.emit('speech.partial', { text: 'Hello' }));
    await wait(SEND_AFTER_QUIET_MS);
    view.rerender({ open: true, ready: false, offered: true });
    // Still on (it will listen again), though the microphone is closed for the reply
    expect(view.result.current.listening.on).toBe(true);
    expect(view.result.current.listening.listening).toBe(false);
    act(() => view.result.current.listening.toggle());
    view.rerender({ open: true, ready: true, offered: true });
    await wait(LISTEN_AFTER_MS * 3);
    expect(view.result.current.listening.on).toBe(false);
    expect(smith.calls('speech.start')).toHaveLength(1);
  });

  it('hands-free: opening the chat listens, a pause sends, and it listens again after the reply', async () => {
    smith = installFakeSmith();
    const { view, sent } = chat({ open: false });
    expect(smith.calls('speech.start')).toHaveLength(0);

    view.rerender({ open: true, ready: true, offered: true });
    await wait(LISTEN_AFTER_MS);
    expect(smith.calls('speech.start')).toHaveLength(1);

    // Still talking: each new word puts the send off
    act(() => smith!.emit('speech.partial', { text: 'How did' }));
    await wait(SEND_AFTER_QUIET_MS - 100);
    act(() => smith!.emit('speech.partial', { text: 'How did I sleep' }));
    await wait(SEND_AFTER_QUIET_MS - 100);
    expect(sent).toEqual([]);
    // Quiet: it goes, and the microphone stops while the reply is written and spoken
    await wait(200);
    expect(sent).toEqual(['How did I sleep']);
    expect(smith.calls('speech.stop')).toHaveLength(1);
    view.rerender({ open: true, ready: false, offered: true });
    await wait(LISTEN_AFTER_MS * 3);
    expect(smith.calls('speech.start')).toHaveLength(1);

    // The reply is done: listening starts again
    view.rerender({ open: true, ready: true, offered: true });
    await wait(LISTEN_AFTER_MS);
    expect(smith.calls('speech.start')).toHaveLength(2);
  });

  it('hands-free ends when the microphone is stopped by hand, and when the chat closes', async () => {
    smith = installFakeSmith();
    const { view, sent } = chat({ open: true });
    await wait(LISTEN_AFTER_MS);
    expect(view.result.current.listening.listening).toBe(true);
    act(() => view.result.current.listening.toggle());
    await wait(LISTEN_AFTER_MS * 3);
    expect(view.result.current.listening.listening).toBe(false);
    expect(smith.calls('speech.start')).toHaveLength(1);

    // Opened again: hands-free again; closing stops the microphone and sends nothing
    view.rerender({ open: false, ready: true, offered: true });
    view.rerender({ open: true, ready: true, offered: true });
    await wait(LISTEN_AFTER_MS);
    expect(smith.calls('speech.start')).toHaveLength(2);
    act(() => smith!.emit('speech.partial', { text: 'never mind' }));
    view.rerender({ open: false, ready: true, offered: true });
    await wait(SEND_AFTER_QUIET_MS * 2);
    expect(view.result.current.listening.listening).toBe(false);
    expect(sent).toEqual([]);
  });

  it('never listens on its own when Audio first is off, or with nothing to say', async () => {
    smith = installFakeSmith();
    const { view, sent } = chat({ open: true, offered: false });
    await wait(LISTEN_AFTER_MS * 3);
    expect(smith.calls('speech.start')).toHaveLength(0);
    view.rerender({ open: true, ready: true, offered: true });
    await wait(LISTEN_AFTER_MS);
    expect(smith.calls('speech.start')).toHaveLength(1);
    // Listening with nothing heard: nothing is sent
    await wait(SEND_AFTER_QUIET_MS * 3);
    expect(sent).toEqual([]);
  });
});

describe('dictation in a browser', () => {
  /** A stand-in for the browser's speech recognition: `say` is what it hears */
  class FakeRecognition {
    static last: FakeRecognition;
    onresult: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    constructor() { FakeRecognition.last = this; }
    say(transcript: string, isFinal: boolean) {
      this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript, confidence: 1 }], { isFinal })] });
    }
  }
  beforeEach(() => { vi.stubGlobal('SpeechRecognition', FakeRecognition); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shows the words as they are said, and Send takes them, settled or not, once', () => {
    const { view, sent } = chat({ open: true, offered: false, dictate: true });
    expect(view.result.current.listening).toMatchObject({ supported: true, on: false });
    act(() => view.result.current.listening.toggle());
    expect(FakeRecognition.last.start).toHaveBeenCalledTimes(1);
    act(() => FakeRecognition.last.say('Call the', false));
    expect(view.result.current.listening).toMatchObject({ on: true, liveWords: 'Call the' });
    act(() => FakeRecognition.last.say('Call the dentist', true));
    expect(view.result.current.written).toBe('Call the dentist');
    act(() => FakeRecognition.last.say('tomorrow', false));

    let text = '';
    act(() => { text = view.result.current.listening.takeForSend(view.result.current.written); view.result.current.setWritten(''); });
    expect(text).toBe('Call the dentist tomorrow');
    expect(FakeRecognition.last.stop).toHaveBeenCalled();
    // The browser settles the last words after Send: they don't land in the next message
    act(() => FakeRecognition.last.say('tomorrow', true));
    expect(view.result.current.written).toBe('');
    expect(sent).toEqual([]);
  });

  it('a pause never sends, and closing the chat stops it', async () => {
    const { view, sent } = chat({ open: true, offered: false, dictate: true });
    act(() => view.result.current.listening.toggle());
    act(() => FakeRecognition.last.say('Thinking', false));
    await wait(SEND_AFTER_QUIET_MS * 3);
    expect(sent).toEqual([]);
    view.rerender({ open: false, ready: true, offered: false });
    expect(view.result.current.listening.on).toBe(false);
  });
});
