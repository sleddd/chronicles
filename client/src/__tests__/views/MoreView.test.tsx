import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within, cleanup } from '@testing-library/react';
import { renderWithRouter } from '../testUtils';
import { useEntriesStore } from '@/stores/entriesStore';
import { useUIStore } from '@/stores/uiStore';
import { resetNavSections } from '@/hooks/useNavSections';
import { MobileChrome } from '@/components/organisms/MobileChrome';
import { MoreView } from '@/views/MoreView';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));
const mockSignOut = vi.fn().mockResolvedValue(undefined);
vi.mock('@/hooks/useSignOut', () => ({ useSignOut: () => mockSignOut }));
vi.mock('@/components/templates/ContentTemplate', () => ({ ContentTemplate: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const setFlags = (featureFlags: Record<string, boolean>) =>
  useEntriesStore.setState({ decryptedEntries: [], allTopics: [], featureFlags } as never);

/** The phone menu's destinations: each section's views under its name, and the rows of their own */
function menuDestinations() {
  useUIStore.setState({ mobileNavOpen: true });
  renderWithRouter(<MobileChrome />, { route: '/journal' });
  // The menu sheet (display:none outside the phone breakpoint in jsdom, so found by its id)
  const menu = document.getElementById('mobile-nav')!;
  const lists = within(menu).getAllByRole('list', { hidden: true });
  const sections = lists.map(list => ({
    name: (list.getAttribute('aria-label') ?? '').replace(/ views$/, ''),
    views: within(list).getAllByRole('button', { hidden: true }).map(button => button.textContent),
  }));
  const sectionNames = new Set(sections.map(section => section.name));
  const ownRows = within(menu).getAllByRole('button', { hidden: true })
    .filter(button => !button.closest('ul') && !/^(Show|Hide) /.test(button.getAttribute('aria-label') ?? ''))
    .map(button => button.querySelector('span:last-child')?.textContent ?? '')
    .filter(name => !sectionNames.has(name));
  cleanup();
  return { sections, ownRows };
}

/** The More page's groups: a titled group per section, and the rows of the untitled ones */
function moreDestinations() {
  renderWithRouter(<MoreView />, { route: '/more' });
  // The assistant's own group comes first (its page and its settings); the rest is the menu's
  const [assistantGroup, ...groups] = screen.getAllByRole('region');
  expect(assistantGroup).toHaveAttribute('aria-label', 'Sam');
  expect(within(assistantGroup).getAllByRole('button').map(button => button.querySelector('span:nth-child(2)')?.textContent)).toEqual(['Sam', 'Sam settings']);
  const sections = groups.map(group => ({
    name: group.getAttribute('aria-label') ?? '',
    views: within(group).getAllByRole('button').map(button => button.querySelector('span:nth-child(2)')?.textContent),
  }));
  const ownRows = screen.getAllByRole('button')
    .filter(button => !button.closest('[aria-label]'))
    .map(button => button.querySelector('span:nth-child(2)')?.textContent ?? '');
  return { sections, ownRows };
}

beforeEach(() => {
  localStorage.clear();
  resetNavSections();
  vi.clearAllMocks();
});

describe('the More page', () => {
  it('lists the same sections and views as the phone menu, in the same order, Settings and Sign out last', () => {
    setFlags({ foodEnabled: true, financeEnabled: true });
    const menu = menuDestinations();
    const more = moreDestinations();
    expect(more.sections).toEqual(menu.sections);
    expect(more.ownRows).toEqual(menu.ownRows);
    expect(more.sections.map(section => section.name)).toEqual(['Journal', 'Health', 'Planning', 'Kitchen', 'Finance']);
    expect(more.ownRows).toEqual(['Home', 'Calendar', 'Settings', 'Sign out']);
  });

  it('hides what the person’s settings hide, as the menu does', () => {
    setFlags({ foodEnabled: true, kitchenEnabled: false, goalsEnabled: false, milestonesEnabled: false });
    const menu = menuDestinations();
    const more = moreDestinations();
    expect(more.sections).toEqual(menu.sections);
    const names = more.sections.map(section => section.name);
    expect(names).not.toContain('Kitchen');
    expect(names).not.toContain('Planning');
    expect(names).not.toContain('Finance');
  });

  it('opens a destination, and signs out from its last row', () => {
    setFlags({ foodEnabled: true });
    renderWithRouter(<MoreView />, { route: '/more' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Health' })).getByRole('button', { name: 'Habits' }));
    expect(mockNavigate).toHaveBeenCalledWith('/health/habits');
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    expect(mockNavigate).toHaveBeenCalledWith('/calendar');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
