import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => mockNavigate }));
const nav = vi.hoisted(() => ({ items: [] as { key: string; path: string; assistant?: boolean }[], native: false, compact: true, activate: vi.fn() }));
vi.mock('@/components/organisms/AssistantHeader', () => ({
  HeaderOrb: () => <i />,
  useAssistantMain: () => ({ chatOn: true, name: 'Sam', open: false, label: 'Chat with Sam', activate: nav.activate }),
}));
vi.mock('@/hooks/useNavItems', () => ({ useNavItems: () => nav.items }));
vi.mock('@/services/nativeBridge', () => ({ nativeHas: (feature: string) => nav.native && feature === 'tabs' }));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => nav.compact }));

import { MobileTabBar } from '@/components/organisms/MobileTabBar';

const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><MobileTabBar /></MemoryRouter>);

beforeEach(() => {
  mockNavigate.mockReset();
  nav.items = [{ key: 'health', path: '/health' }, { key: 'assistant', path: '/assistant', assistant: true }];
  nav.activate.mockReset();
  nav.native = false;
  nav.compact = true;
  document.documentElement.style.removeProperty('--tab-bar-h');
});

describe('MobileTabBar', () => {
  it('Today, Journal, New, the assistant and More, with the place showing marked', () => {
    renderAt('/journal');
    const tabs = screen.getAllByRole('button').map(tab => tab.textContent || tab.getAttribute('aria-label'));
    expect(tabs).toEqual(['Today', 'Journal', 'New entry', 'Sam', 'More']);
    expect(screen.getByRole('button', { name: 'Journal' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Today' })).not.toHaveAttribute('aria-current');
  });

  it('a tab opens its page, and New starts a blank entry in the journal', () => {
    renderAt('/dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Journal' }));
    expect(mockNavigate).toHaveBeenCalledWith('/journal');
    fireEvent.click(screen.getByRole('button', { name: 'New entry' }));
    expect(mockNavigate).toHaveBeenLastCalledWith('/journal', { state: { newEntry: expect.any(Number) } });
  });

  it('the assistant’s tab opens the chat', () => {
    renderAt('/dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Sam' }));
    expect(nav.activate).toHaveBeenCalled();
  });

  it('anywhere but Today and the Journal lights More', () => {
    renderAt('/health/meds');
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
  });

  it('no assistant tab on an account without one', () => {
    nav.items = [];
    renderAt('/dashboard');
    expect(screen.queryByRole('button', { name: 'Chat with Sam' })).not.toBeInTheDocument();
  });

  it('tells the pages how much room to leave while it shows, and takes it back when it goes', () => {
    const { unmount } = renderAt('/dashboard');
    expect(document.documentElement.style.getPropertyValue('--tab-bar-h')).toContain('62px');
    unmount();
    expect(document.documentElement.style.getPropertyValue('--tab-bar-h')).toBe('');
  });

  it('on a wide screen it isn’t drawn, and the pages leave no room for it', () => {
    nav.compact = false;
    renderAt('/dashboard');
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).not.toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--tab-bar-h')).toBe('');
  });

  it('inside Smith, which draws its own tab bar: nothing here', () => {
    nav.native = true;
    renderAt('/dashboard');
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).not.toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--tab-bar-h')).toBe('');
  });
});
