import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';

/* The assistant's one nav item, on the desktop rail and in the phone / tablet menu: its orb opens and
   closes the chat — or, with the chat off, goes to its Settings tab — its name opens its page, and
   its drop-down lists its pages. On phones the top bar's orb is the bar's last item. */

const mockNavigate = vi.fn();
// The tab bar along the bottom has its own tests (MobileTabBar.test.tsx)
vi.mock('@/components/organisms/MobileTabBar', () => ({ MobileTabBar: () => null }));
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
  useEntriesStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ featureFlags: { foodEnabled: true }, allTopics: [], decryptedEntries: [] }),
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
  // The sidebar's groups start folded: opened here
  localStorage.setItem('nav-groups-folded-v2', '[]');
  resetNavSections();
  resetAssistantStore();
  ai.onHere = true;
  ai.chat = true;
  menu.open = true;
  setMode('standard');
});

describe('the assistant and the rail', () => {
  it('has no row on the rail (it is in the dashboard’s header)', () => {
    renderAt(<Sidebar />);
    expect(document.querySelectorAll('aside [data-assistant-item]')).toHaveLength(0);
    // The chat has no button here: only its settings, in the Settings group
    expect(screen.getAllByRole('button').filter(b => /Juniper/.test(b.getAttribute('aria-label') ?? b.textContent ?? '')).map(b => b.textContent?.replace(/^[a-z_]+/, ''))).toEqual(['Juniper settings']);
    expect(screen.queryByRole('button', { name: /Chat with Juniper/ })).toBeNull();
  });

  it('Settings group: App settings and the assistant’s settings (opening to its other tabs); Letters is under Journal', () => {
    setMode('extended');
    const { unmount } = renderAt(<Sidebar />, '/assistant?tab=memories');
    const group = within(screen.getByRole('group', { name: 'Settings' }));
    expect(group.getByRole('button', { name: 'App settings' })).toBeInTheDocument();
    expect(group.queryByRole('button', { name: 'Letters' })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'Journal' })).getByRole('button', { name: 'Letters' }));
    expect(mockNavigate).toHaveBeenCalledWith('/letters');
    // Its other tabs, never Settings (the row itself) or Letters (its own row)
    fireEvent.click(group.getByRole('button', { name: 'Show Juniper settings pages' }));
    const pages = within(screen.getByRole('group', { name: 'Juniper settings pages' }));
    expect(pages.getAllByRole('button').map(b => b.lastElementChild?.textContent)).toEqual(['Overview', 'Memory']);
    expect(pages.getByRole('button', { name: 'Memory' })).toHaveAttribute('aria-current', 'page');
    // On another of its tabs, the row still goes to its settings
    fireEvent.click(group.getByRole('button', { name: 'Juniper settings' }));
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=settings');
    unmount();
    // Standard: its settings alone, no other tabs and no Letters
    setMode('standard');
    renderAt(<Sidebar />);
    expect(within(screen.getByRole('group', { name: 'Journal' })).queryByRole('button', { name: 'Letters' })).toBeNull();
    const standard = within(screen.getByRole('group', { name: 'Settings' }));
    expect(standard.getAllByRole('button').map(b => b.textContent?.replace(/^[a-z_]+/, ''))).toEqual(['Settings', 'App settings', 'Juniper settings']);
  });

  it('its shortcut (⌘J, Ctrl J elsewhere) still opens and closes the chat from any page', () => {
    renderAt(<Sidebar />);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'j' });
    expect(useAssistantStore.getState().chatOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(useAssistantStore.getState().chatOpen).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('with the chat off, the shortcut goes to the assistant’s settings; with In-App AI off it does nothing', () => {
    ai.chat = false;
    const { unmount } = renderAt(<Sidebar />);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(mockNavigate).toHaveBeenCalledWith('/assistant?tab=all');
    unmount();
    mockNavigate.mockClear();
    ai.onHere = false;
    renderAt(<Sidebar />);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(useAssistantStore.getState().chatOpen).toBe(false);
  });
});

// The bar and menu are display:none outside the phone breakpoint (jsdom), so queries include hidden elements
describe('the assistant on phones and tablets', () => {
  it('the top bar holds the page’s action and the bell: the assistant is on the tab bar at the foot, not here', () => {
    menu.open = false;
    renderAt(<MobileChrome />);
    const bell = screen.getByTestId('bell');
    const barEnd = bell.parentElement!;
    expect(barEnd.firstElementChild).toHaveAttribute('id', TOP_BAR_SLOT_ID);
    expect(barEnd.lastElementChild).toBe(bell);
    expect(document.querySelector('[data-assistant-header]')).toBeNull();
  });

  it('the menu has no item for the assistant either', () => {
    setMode('extended');
    renderAt(<MobileChrome />);
    const panel = document.getElementById('mobile-nav')!;
    expect(panel.querySelectorAll('[data-assistant-item]')).toHaveLength(0);
    expect(within(panel).queryByRole('button', { name: 'Chat with Juniper', hidden: true })).toBeNull();
  });
});
