import { describe, it, expect, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { HeaderOrb } from '../../components/organisms/AssistantHeader.js';
import { useAssistantStore } from '../../stores/assistantStore.js';

afterEach(() => { act(() => useAssistantStore.getState().setMicListening(false)); });

describe('the orb while the microphone listens', () => {
  it('shows its rings while listening, and they go when listening ends', () => {
    const view = render(<HeaderOrb size={30} />);
    expect(view.container.querySelector('[data-listening]')).toBeNull();
    act(() => useAssistantStore.getState().setMicListening(true));
    const listening = view.container.querySelector('[data-listening]');
    expect(listening).not.toBeNull();
    expect(listening!.querySelectorAll('span[aria-hidden="true"]').length).toBe(2);
    act(() => useAssistantStore.getState().setMicListening(false));
    expect(view.container.querySelector('[data-listening]')).toBeNull();
  });
});
