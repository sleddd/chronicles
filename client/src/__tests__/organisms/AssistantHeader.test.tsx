import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

const renderHeader = (variant: 'rail' | 'bar', expanded = true) => render(
  <ThemeProvider theme={lightTheme}><AssistantHeader variant={variant} expanded={expanded} /></ThemeProvider>,
);

describe('the assistant in the header', () => {
  beforeEach(() => {
    chat.on = true;
    resetAssistantStore();
    useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode: 'standard', look: 'wry_sculpted' } });
  });

  it('shows the chosen name and orb, and opens the chat', () => {
    renderHeader('rail');
    expect(screen.getByText('Juniper')).toBeInTheDocument();
    expect(screen.getByTestId('orb')).toHaveAttribute('data-avatar', 'wry_sculpted');
    const button = screen.getByRole('button', { name: 'Chat with Juniper' });
    fireEvent.click(button);
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    expect(screen.getByRole('button', { name: 'Close the chat with Juniper' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('on phones: the orb and the name in the top bar', () => {
    renderHeader('bar');
    expect(screen.getByText('Juniper')).toBeInTheDocument();
    expect(screen.getByTestId('orb')).toBeInTheDocument();
  });

  it('collapsed rail: just the orb, the name for screen readers and as the tooltip', () => {
    renderHeader('rail', false);
    expect(screen.getByRole('button', { name: 'Chat with Juniper' })).toHaveAttribute('title', 'Juniper');
  });

  it('nothing while the chat is switched off', () => {
    chat.on = false;
    renderHeader('rail');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('a rub across the orb makes it giggle and does not open the chat', () => {
    if (!('PointerEvent' in window)) (window as any).PointerEvent = class extends MouseEvent {};
    renderHeader('bar');
    const orb = screen.getByRole('button', { name: 'Chat with Juniper' });
    fireEvent.pointerDown(orb, { clientX: 0, clientY: 0, pointerId: 1 });
    for (const x of [10, 0, 10, 0]) fireEvent.pointerMove(orb, { clientX: x, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(orb, { pointerId: 1 });
    fireEvent.click(orb);
    expect(useAssistantStore.getState().chatOpen).toBe(false);
    expect(useAssistantStore.getState().giggledAt).toBeGreaterThan(0);
  });
});
