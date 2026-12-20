import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';

const chat = vi.hoisted(() => ({ on: true }));
vi.mock('@/hooks/useAiReady', () => ({ useAiChatSwitch: () => chat.on }));
// The orb draws on a canvas-like surface: its look is what matters here
vi.mock('@/components/atoms/ChatOrb', () => ({
  ChatOrb: (p: { avatar: string; mode: string; giggledAt: number }) => <span data-testid="orb" data-avatar={p.avatar} data-mode={p.mode} data-giggled={String(p.giggledAt > 0)} />,
}));

import { AssistantHeader } from '@/components/organisms/AssistantHeader';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';

const renderHeader = () => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter><AssistantHeader /></MemoryRouter></ThemeProvider>,
);

describe('the assistant in the phone top bar', () => {
  beforeEach(() => {
    chat.on = true;
    resetAssistantStore();
    useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode: 'standard', look: 'wry_sculpted' } });
  });

  it('shows the chosen name and orb, and opens and closes the chat', () => {
    renderHeader();
    expect(screen.getByText('Juniper')).toBeInTheDocument();
    expect(screen.getByTestId('orb')).toHaveAttribute('data-avatar', 'wry_sculpted');
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Juniper' }));
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    const close = screen.getByRole('button', { name: 'Close the chat with Juniper' });
    expect(close).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(close);
    expect(useAssistantStore.getState().chatOpen).toBe(false);
  });

  it('the name goes to the assistant\'s settings, and leaves the chat as it is', () => {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Juniper’s settings' }));
    expect(useAssistantStore.getState().chatOpen).toBe(false);
  });

  it('nothing while the chat is switched off', () => {
    chat.on = false;
    renderHeader();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('a rub across the orb makes it giggle and does not open the chat', () => {
    if (!('PointerEvent' in window)) (window as any).PointerEvent = class extends MouseEvent {};
    renderHeader();
    const orb = screen.getByRole('button', { name: 'Chat with Juniper' });
    fireEvent.pointerDown(orb, { clientX: 0, clientY: 0, pointerId: 1 });
    for (const x of [10, 0, 10, 0]) fireEvent.pointerMove(orb, { clientX: x, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(orb, { pointerId: 1 });
    fireEvent.click(orb);
    expect(useAssistantStore.getState().chatOpen).toBe(false);
    expect(useAssistantStore.getState().giggledAt).toBeGreaterThan(0);
  });
});
