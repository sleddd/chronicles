import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within, cleanup } from '@testing-library/react';
import { renderWithRouter } from '../testUtils';
import { useEntriesStore } from '@/stores/entriesStore';
import { useUIStore } from '@/stores/uiStore';
import { resetNavSections } from '@/hooks/useNavSections';
import { MobileChrome } from '@/components/organisms/MobileChrome';
import { MoreView } from '@/views/MoreView';

const mockNavigate = vi.fn();
// The tab bar along the bottom has its own tests (MobileTabBar.test.tsx)
vi.mock('@/components/organisms/MobileTabBar', () => ({ MobileTabBar: () => null }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));
const mockSignOut = vi.fn().mockResolvedValue(undefined);
vi.mock('@/hooks/useSignOut', () => ({ useSignOut: () => mockSignOut }));
vi.mock('@/components/templates/ContentTemplate', () => ({ ContentTemplate: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const setFlags = (featureFlags: Record<string, boolean>) =>
  useEntriesStore.setState({ decryptedEntries: [], allTopics: [], featureFlags } as never);

/** A list's groups by name, each with its rows' names in order (a section's pages follow its row) */
type Groups = { name: string; rows: string[] }[];

/** The phone menu, as its groups (its top rows under '') */
function menuGroups(): Groups {
  useUIStore.setState({ mobileNavOpen: true });
  renderWithRouter(<MobileChrome />, { route: '/journal' });
  const menu = document.getElementById('mobile-nav')!;
  const names = (root: HTMLElement) => within(root).getAllByRole('button', { hidden: true })
    .filter(button => !/^(Show|Hide) /.test(button.getAttribute('aria-label') ?? ''))
    .map(button => button.querySelector('span:last-child')?.textContent ?? '');
  const groups = within(menu).getAllByRole('group', { hidden: true });
  const out: Groups = [
    { name: '', rows: names(menu).filter((_, i, all) => i < all.indexOf(names(groups[0])[0])) },
    ...groups.map(group => ({ name: group.getAttribute('aria-label') ?? '', rows: names(group) })),
  ];
  cleanup();
  return out;
}

/** The More page, the same way */
function moreGroups(): Groups {
  renderWithRouter(<MoreView />, { route: '/more' });
  const names = (root: HTMLElement) => within(root).getAllByRole('button').map(button => button.querySelector('span:nth-child(2)')?.textContent ?? '');
  const regions = screen.getAllByRole('region');
  const first = names(regions[0])[0];
  const all = screen.getAllByRole('button').map(button => button.querySelector('span:nth-child(2)')?.textContent ?? '');
  return [
    { name: '', rows: all.slice(0, all.indexOf(first)) },
    ...regions.map(region => ({ name: region.getAttribute('aria-label') ?? '', rows: names(region) })),
  ];
}

beforeEach(() => {
  localStorage.clear();
  resetNavSections();
  vi.clearAllMocks();
});

describe('the More page', () => {
  it('is laid out as the desktop sidebar and the phone menu are: Today and Calendar, then Journal, Plan, Life and Settings', () => {
    setFlags({ foodEnabled: true, financeEnabled: true });
    const menu = menuGroups();
    const more = moreGroups();
    expect(more.map(group => group.name)).toEqual(['', 'Journal', 'Plan', 'Life', 'Settings']);
    expect(more[0].rows).toEqual(['Today', 'Calendar']);
    // The same groups in the same order, each starting with the same rows (the menu's sections are folded shut)
    expect(menu.map(group => group.name)).toEqual(more.map(group => group.name));
    expect(more[1].rows).toEqual(menu[1].rows);
    expect(more[2].rows).toEqual(menu[2].rows);
    expect(more[3].rows.filter(name => ['Health', 'Kitchen', 'Finance'].includes(name))).toEqual(['Health', 'Kitchen', 'Finance']);
    expect(more[4].rows[0]).toBe('App settings');
    expect(screen.getAllByRole('button').at(-1)).toHaveTextContent('Sign out');
  });

  it('hides what the person’s settings hide, as the sidebar does', () => {
    setFlags({ foodEnabled: true, kitchenEnabled: false, goalsEnabled: false, milestonesEnabled: false });
    const more = moreGroups();
    const life = more.find(group => group.name === 'Life')!.rows;
    expect(life).not.toContain('Kitchen');
    expect(life).not.toContain('Finance');
    // Plan stays for Habits and Lists
    expect(more.find(group => group.name === 'Plan')!.rows).toEqual(['Habits', 'Lists']);
  });

  it('opens a destination, and signs out from its last row', () => {
    setFlags({ foodEnabled: true });
    renderWithRouter(<MoreView />, { route: '/more' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Plan' })).getByRole('button', { name: 'Habits' }));
    expect(mockNavigate).toHaveBeenCalledWith('/goals/habits');
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    expect(mockNavigate).toHaveBeenCalledWith('/calendar');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
