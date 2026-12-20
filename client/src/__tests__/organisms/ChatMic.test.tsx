import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
import { ChatMic } from '../../components/organisms/chat/ChatMic.js';
import { installFakeSmith, type FakeSmith } from '../../test/fakeSmith.js';

let smith: FakeSmith | null = null;
afterEach(() => { smith?.remove(); smith = null; });

const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));

describe('the chat microphone inside Smith', () => {
  it('hands on the words as they are heard, then each settled stretch, without stopping', async () => {
    smith = installFakeSmith();
    const onLiveWords = vi.fn();
    const onText = vi.fn();
    const view = render(<ChatMic onText={onText} onLiveWords={onLiveWords} />);
    fireEvent.click(view.getByRole('button', { name: 'Speak your message' }));
    await flush();

    act(() => smith!.emit('speech.partial', { text: 'I walked' }));
    expect(onLiveWords).toHaveBeenLastCalledWith('I walked');
    act(() => smith!.emit('speech.partial', { text: 'I walked two miles' }));
    expect(onLiveWords).toHaveBeenLastCalledWith('I walked two miles');
    expect(onText).not.toHaveBeenCalled();

    // The stretch settles: it becomes text, and the live words clear, still listening
    act(() => smith!.emit('speech.final', { text: 'I walked two miles today.' }));
    expect(onText).toHaveBeenCalledWith('I walked two miles today.');
    expect(onLiveWords).toHaveBeenLastCalledWith('');
    expect(view.getByRole('button', { name: 'Stop listening' })).toBeInTheDocument();
    expect(smith.calls('speech.stop')).toHaveLength(0);
  });
});
