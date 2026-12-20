import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';

/* The assistant's one nav item, on the desktop rail and in the phone / tablet menu: its orb opens and
   closes the chat — or, with the chat off, goes to its Settings tab — its name opens its page, and
   its drop-down lists its pages. On phones the top bar's orb is the bar's last item. */

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));
const ai = vi.hoisted(() => ({ onHere: true, chat: true }));
vi.mock('@/hooks/useAiReady', () => ({ useAiOnHere: () => ai.onHere, useAiChatSwitch: () => ai.chat }));
vi.mock('@/hooks/useAiPrivacy', async importOriginal => ({
  ...(await importOriginal<typeof import('@/hooks/useAiPrivacy')>()),
  useAiAppInUse: () => false,
}));
const menu = vi.hoisted(() => ({ open: true, setOpen: vi.fn() }));
vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ mobileNavOpen: menu.open, setMobileNavOpen: menu.setOpen }),
}));
vi.mock('@/hooks/useSignOut', () => ({ useSignOut: () => vi.fn() }));
vi.mock('@/components/organisms/NotificationBell', () => ({ NotificationBell: () => <button type="button" data-testid="bell">Reminders</button> }));
vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ featureFlags: { foodEnabled: true } }),
}));
vi.mock('@/components/atoms/ChatOrb', () => ({ ChatOrb: () => <span data-testid="orb" /> }));

import { Sidebar } from '@/components/organisms/Sidebar';
import { MobileChrome } from '@/components/organisms/MobileChrome';
import { resetNavSections } from '@/hooks/useNavSections';
import { TOP_BAR_SLOT_ID } from '@/components/organisms/TopBarAction';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';

const setMode = (mode: 'standard' | 'extended') =>
  useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode, look: null } as never });

const renderAt = (ui: React.ReactNode, path = '/journal') => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></ThemeProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetNavSections();
  resetAssistantStore();
  ai.onHere = true;
  ai.chat = true;
  menu.open = true;
  setMode('standard');
});

describe('the assistant’s one item on the rail', () => {
  it('is one item: no row of its own under the logo, no second item for its page', () => {
    renderAt(<Sidebar />);
    expect(document.querySelectorAll('[data-assistant-header]')).toHaveLength(0);
    expect(document.querySelectorAll('aside [data-assistant-item]')).toHaveLength(1);
    // The only things naming the assistant are its orb, its name and its arrow
    const named = screen.getAllByRole('button').filter(b => /Juniper/.test(b.getAttribute('aria-label') ?? b.textContent ?? ''));
    expect(named.map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Chat with Juniper', 'Juniper', 'Show Juniper’s pages']);
    // First under the logo, before Journal
    const rows = Array.from(document.querySelectorAll('aside nav button')).map(b => b.getAttribute('aria-label') ?? b.textContent);
    expect(rows[0]).toBe('Chat with Juniper');
    expect(rows.findIndex(r => /Journal/.test(r ?? ''))).toBeGreaterThan(0);
  });

  it('the orb opens and closes the chat, and goes nowhere', () => {
    renderAt(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Juniper' }));
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close the chat with Juniper' }));
    expect(useAssistantStore.getState().chatOpen).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('the name opens the assistant’s page, and leaves the chat as it is', () => {
    renderAt(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Juniper' }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant');
    expect(useAssistantStore.getState().chatOpen).toBe(false);
  });

  it('with the chat off, the orb goes to its Settings tab, where the chat’s switch is', () => {
    ai.chat = false;
    renderAt(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Juniper’s settings' }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=settings');
    expect(useAssistantStore.getState().chatOpen).toBe(false);
  });

  it('Standard: the drop-down holds Settings', () => {
    renderAt(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Juniper’s pages' }));
    const pages = screen.getByRole('list', { name: 'Juniper’s pages' });
    expect(within(pages).getAllByRole('button').map(b => b.textContent?.replace(/^[a-z_]+/, ''))).toEqual(['Settings']);
  });

  it('Extended: Summary, Memories, Conversations, Letters and Settings, each opening its tab', () => {
    setMode('extended');
    renderAt(<Sidebar />, '/assistant?tab=memories');
    fireEvent.click(screen.getByRole('button', { name: 'Show Juniper’s pages' }));
    const pages = screen.getByRole('list', { name: 'Juniper’s pages' });
    const buttons = within(pages).getAllByRole('button');
    expect(buttons.map(b => b.textContent?.replace(/^[a-z_]+/, ''))).toEqual(['Summary', 'Memories', 'Conversations', 'Letters', 'Settings']);
    expect(within(pages).getByRole('button', { name: /Memories/ })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(pages).getByRole('button', { name: /Letters/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=letters');
  });

  it('collapsed: the orb alone (the chat), and a small menu with the page first, then its tabs', () => {
    localStorage.setItem('nav-expanded-v1', '0');
    setMode('extended');
    renderAt(<Sidebar />);
    const main = screen.getByRole('button', { name: 'Chat with Juniper' });
    expect(main).toHaveAttribute('title', 'Juniper');
    expect(within(main).getByTestId('orb')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Juniper’s pages' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show Juniper’s pages' }));
    const pages = screen.getByRole('navigation', { name: 'Juniper’s pages' });
    expect(within(pages).getAllByRole('button').map(b => b.textContent?.replace(/^[a-z_]+/, '')))
      .toEqual(['Juniper’s page', 'Summary', 'Memories', 'Conversations', 'Letters', 'Settings']);
    fireEvent.click(within(pages).getByRole('button', { name: /Juniper’s page/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant');
    expect(screen.queryByRole('navigation', { name: 'Juniper’s pages' })).toBeNull();
    fireEvent.click(main);
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show Juniper’s pages' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Juniper’s pages' })).getByRole('button', { name: /Conversations/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=conversations');
    expect(screen.queryByRole('navigation', { name: 'Juniper’s pages' })).toBeNull();
  });

  it('isn’t there with In-App AI off in this browser', () => {
    ai.onHere = false;
    renderAt(<Sidebar />);
    expect(document.querySelectorAll('[data-assistant-item]')).toHaveLength(0);
  });
});

// The bar and menu are display:none outside the phone breakpoint (jsdom), so queries include hidden elements
describe('the assistant on phones and tablets', () => {
  it('the top bar: the page’s action, the bell, then the assistant last on the right', () => {
    menu.open = false;
    renderAt(<MobileChrome />);
    const orb = screen.getByRole('button', { name: 'Chat with Juniper', hidden: true });
    const pair = orb.closest('[data-assistant-header]')!;
    const barEnd = pair.parentElement!;
    expect(barEnd.lastElementChild).toBe(pair);
    expect(barEnd.firstElementChild).toHaveAttribute('id', TOP_BAR_SLOT_ID);
    expect(Array.from(barEnd.children).indexOf(screen.getByTestId('bell'))).toBe(1);
  });

  it('the menu holds the same one item: the orb opens the chat, the name the page, the arrow its pages', () => {
    setMode('extended');
    renderAt(<MobileChrome />);
    const panel = document.getElementById('mobile-nav')!;
    expect(panel.querySelectorAll('[data-assistant-item]')).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Chat with Juniper', hidden: true }));
    expect(menu.setOpen).toHaveBeenCalledWith(false);
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    fireEvent.click(within(panel).getByRole('button', { name: 'Juniper', hidden: true }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant');

    fireEvent.click(within(panel).getByRole('button', { name: 'Show Juniper’s pages', hidden: true }));
    const pages = within(panel).getByRole('list', { name: 'Juniper’s pages', hidden: true });
    expect(within(pages).getAllByRole('button', { hidden: true }).map(b => b.textContent)).toEqual(['Summary', 'Memories', 'Conversations', 'Letters', 'Settings']);
    fireEvent.click(within(pages).getByRole('button', { name: 'Settings', hidden: true }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=settings');
  });

  it('with the chat off, the menu’s orb goes to its Settings tab', () => {
    ai.chat = false;
    renderAt(<MobileChrome />);
    const panel = document.getElementById('mobile-nav')!;
    fireEvent.click(within(panel).getByRole('button', { name: 'Juniper’s settings', hidden: true }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=settings');
    expect(menu.setOpen).toHaveBeenCalledWith(false);
  });
});
