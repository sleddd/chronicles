import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import { Sidebar } from '@/components/organisms/Sidebar';

const mockNavigate = vi.fn();
const mockSetMobileNavOpen = vi.fn();
const mockSetSearch = vi.fn();
const mockSetViewMode = vi.fn();
let featureFlags: Record<string, boolean> = {};
let allTopics: { id: number; name: string }[] = [];
let decryptedEntries: unknown[] = [];

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));

vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ mobileNavOpen: false, setMobileNavOpen: mockSetMobileNavOpen, displayName: 'Robin', setSearchKeyword: mockSetSearch, setViewMode: mockSetViewMode }),
}));

const mockSignOut = vi.fn().mockResolvedValue(undefined);
vi.mock('@/hooks/useSignOut', () => ({ useSignOut: () => mockSignOut }));
// The reminders bell has its own tests
vi.mock('@/components/organisms/NotificationBell', () => ({ NotificationBell: () => null }));

vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ featureFlags, allTopics, decryptedEntries }),
}));


/* Collapsed, each destination is an icon named by its tooltip */
const row = (title: string) => screen.getByTitle(title);

function renderAt(path = '/') {
  return render(
    <ThemeProvider theme={lightTheme}>
      <MemoryRouter initialEntries={[path]}><Sidebar /></MemoryRouter>
    </ThemeProvider>
  );
}

describe('Sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    // Most of these look at the collapsed rail (icons, names as tooltips); it starts expanded
    localStorage.setItem('nav-expanded-v1', '0');
    // …and at its groups open (they start folded)
    localStorage.setItem('nav-groups-folded-v2', '[]');
    featureFlags = { medicationEnabled: true, foodEnabled: true, exerciseEnabled: true, allergiesEnabled: true };
    allTopics = [];
    decryptedEntries = [];
  });

  it('renders every destination, in its group', () => {
    renderAt();
    for (const title of ['Today', 'Calendar', 'All entries', 'Media', 'Topics', 'Goals', 'Tasks', 'Planner', 'Habits', 'Lists', 'Health', 'Kitchen', 'App settings']) {
      expect(row(title)).toBeInTheDocument();
    }
    // The dashboard is the one Today (there is no Home row), and Finance is off until switched on
    expect(screen.queryByTitle('Home')).toBeNull();
    expect(screen.queryByTitle('Finance')).toBeNull();
    const names = (label: string) => within(screen.getByRole('group', { name: label })).getAllByRole('button').map(b => b.getAttribute('title'));
    expect(names('Journal')).toEqual(['All entries', 'Media', 'Topics']);
    expect(names('Plan')).toEqual(['Vision', 'Goals', 'Milestones', 'Roadmap', 'Tasks', 'Planner', 'Habits', 'Lists']);
    expect(names('Life')).toEqual(['Health', 'Kitchen']);
    // Settings is a group of its own (the assistant's settings and Letters join it while In-App AI is on)
    expect(names('Settings')).toEqual(['App settings']);
  });

  it('the logo and Home both open the dashboard', () => {
    renderAt();
    fireEvent.click(screen.getByTitle('Chronicles'));
    expect(mockNavigate).toHaveBeenCalledWith('/dashboard');
    mockNavigate.mockClear();
    fireEvent.click(row('Today'));
    expect(mockNavigate).toHaveBeenCalledWith('/dashboard');
  });

  it('each destination opens its page', () => {
    renderAt();
    const goes: [string, string][] = [
      ['All entries', '/journal'], ['Media', '/media'], ['Topics', '/topics'], ['Calendar', '/calendar'],
      ['Vision', '/goals/overview'], ['Goals', '/goals'], ['Milestones', '/goals/milestones'], ['Roadmap', '/goals/roadmap'], ['Tasks', '/goals/tasks'], ['Planner', '/goals/planner'], ['Habits', '/goals/habits'], ['Lists', '/goals/lists'],
      ['Health', '/health'], ['Kitchen', '/kitchen'], ['App settings', '/settings'],
    ];
    for (const [title, path] of goes) {
      fireEvent.click(row(title));
      expect(mockNavigate).toHaveBeenLastCalledWith(path);
    }
  });

  it('the foot holds the account, whose menu signs out (no Lock)', () => {
    renderAt();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Lock/ })).toBeNull();
    const account = screen.getByRole('button', { name: 'Robin: account menu' });
    expect(account).toHaveTextContent('R');
    fireEvent.click(account);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Account' })).getByRole('button', { name: /Sign out/ }));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('navigation', { name: 'Account' })).toBeNull();
  });

  it('no item is filled when lit, Home included', () => {
    renderAt('/dashboard');
    expect(row('Today')).toHaveAttribute('aria-current', 'page');
    expect(getComputedStyle(row('Today')).backgroundColor).toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
  });

  it('has no Report a bug button (that lives in Settings)', () => {
    renderAt();
    expect(screen.queryByTitle('Report a bug')).toBeNull();
  });

  it('marks the page showing, and only that one', () => {
    renderAt('/calendar');
    expect(row('Calendar')).toHaveAttribute('aria-current', 'page');
    expect(row('Calendar').className).not.toBe(row('Today').className);
    expect(document.querySelectorAll('aside [aria-current="page"]')).toHaveLength(1);
  });

  it('a page lights one item: Habits, Lists, Tasks and Planner are not Goals', () => {
    const current = (path: string) => {
      const { unmount } = renderAt(path);
      const titles = Array.from(document.querySelectorAll('aside [aria-current="page"]')).map(b => b.getAttribute('title'));
      unmount();
      return titles;
    };
    expect(current('/goals/habits')).toEqual(['Habits']);
    expect(current('/health/symptoms')).toEqual(['Health']);
    expect(current('/goals/lists')).toEqual(['Lists']);
    expect(current('/menu/recipes')).toEqual(['Kitchen']);
    expect(current('/goals/todos')).toEqual(['Tasks']);
    expect(current('/goals/planner')).toEqual(['Planner']);
    expect(current('/goals/roadmap')).toEqual(['Roadmap']);
    expect(current('/goals/overview')).toEqual(['Vision']);
    expect(current('/goals')).toEqual(['Goals']);
    expect(current('/topics/4')).toEqual(['Topics']);
    expect(current('/settings')).toEqual(['App settings']);
  });

  it('hides Health when every health feature is turned off, and keeps it with any one on', () => {
    featureFlags = { medicationEnabled: false, foodEnabled: false, exerciseEnabled: false, allergiesEnabled: false };
    const { unmount } = renderAt();
    expect(screen.queryByTitle('Health')).toBeNull();
    unmount();
    featureFlags = { medicationEnabled: false, foodEnabled: true, exerciseEnabled: false, allergiesEnabled: false };
    renderAt();
    expect(row('Health')).toBeInTheDocument();
  });

  it('leaves out what is switched off, and shows Finance once it is on', () => {
    featureFlags = { foodEnabled: true, entertainmentEnabled: false, goalsEnabled: false, milestonesEnabled: false, kitchenEnabled: false, financeEnabled: true };
    renderAt();
    for (const title of ['Media', 'Vision', 'Goals', 'Milestones', 'Roadmap', 'Tasks', 'Planner', 'Kitchen']) expect(screen.queryByTitle(title)).toBeNull();
    // Habits and Lists don't depend on Planning's or Kitchen's switches
    expect(row('Habits')).toBeInTheDocument();
    expect(row('Lists')).toBeInTheDocument();
    fireEvent.click(row('Finance'));
    expect(mockNavigate).toHaveBeenCalledWith('/finance');
  });

  it('expands to show each item’s name, and remembers it', () => {
    const { unmount } = renderAt();
    const toggle = screen.getByRole('button', { name: 'Show names' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
    // names are shown (no tooltips needed) and still name each button
    expect(screen.getByRole('button', { name: 'All entries' })).not.toHaveAttribute('title');
    expect(screen.getByText('Planner')).toBeVisible();
    unmount();
    renderAt();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(row('All entries')).toBeInTheDocument();
  });

  it('starts expanded when nothing is remembered', () => {
    localStorage.clear();
    renderAt();
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
  });

  describe('expanded', () => {
    // The groups start folded: opened here, as most of these look inside them
    beforeEach(() => { localStorage.clear(); localStorage.setItem('nav-groups-folded-v2', '[]'); });

    it('the groups start folded, the one holding the current page marked', () => {
      localStorage.clear();
      renderAt('/health');
      for (const name of ['Journal', 'Plan', 'Life', 'Settings']) expect(screen.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: 'Health' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Life' })).toHaveAttribute('data-current');
      expect(screen.getByRole('button', { name: 'Plan' })).not.toHaveAttribute('data-current');
      // Today and Calendar are always there
      expect(screen.getByRole('button', { name: 'Calendar' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Life' }));
      expect(screen.getByRole('button', { name: 'Health' })).toBeInTheDocument();
    });

    it('a group’s name folds it, and that is remembered', () => {
      const { unmount } = renderAt();
      const head = screen.getByRole('button', { name: 'Plan' });
      expect(head).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(head);
      expect(head).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: 'Planner' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Health' })).toBeInTheDocument();
      unmount();
      renderAt();
      expect(screen.queryByRole('button', { name: 'Planner' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
      expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();
    });

    it('Health, Kitchen and Finance open to their pages by the arrow, and that is remembered', () => {
      featureFlags = { ...featureFlags, financeEnabled: true };
      const { unmount } = renderAt('/dashboard');
      expect(screen.queryByRole('group', { name: 'Kitchen pages' })).toBeNull();
      for (const name of ['Health', 'Kitchen', 'Finance']) fireEvent.click(screen.getByRole('button', { name: `Show ${name} pages` }));
      expect(mockNavigate).not.toHaveBeenCalled();
      const names = (label: string) => within(screen.getByRole('group', { name: label })).getAllByRole('button').map(b => b.lastElementChild?.textContent);
      expect(names('Health pages')).toEqual(['Dashboard', 'Meals', 'Exercise', 'Symptoms', 'Med list', 'Med history', 'Allergies', 'Reports']);
      expect(names('Kitchen pages')).toEqual(['Dashboard', 'Menu', 'Recipes']);
      expect(names('Finance pages')).toEqual(['Budget & bills', 'Goals', 'Savings', 'Debts', 'Reports']);
      fireEvent.click(within(screen.getByRole('group', { name: 'Kitchen pages' })).getByRole('button', { name: 'Recipes' }));
      expect(mockNavigate).toHaveBeenCalledWith('/menu/recipes');
      unmount();
      renderAt('/menu/recipes');
      // Still open on the page it went to, which alone is lit
      const lit = Array.from(document.querySelectorAll('aside [aria-current="page"]'));
      expect(lit.map(b => b.lastElementChild?.textContent)).toEqual(['Recipes']);
      fireEvent.click(screen.getByRole('button', { name: 'Hide Kitchen pages' }));
      expect(screen.queryByRole('group', { name: 'Kitchen pages' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Kitchen' })).toHaveAttribute('aria-current', 'page');
    });

    it('a section’s row opens its page and shows its pages; a second click there hides them', () => {
      const { unmount } = renderAt('/dashboard');
      fireEvent.click(screen.getByRole('button', { name: 'Health' }));
      expect(mockNavigate).toHaveBeenCalledWith('/health');
      unmount();
      mockNavigate.mockClear();
      renderAt('/health');
      expect(screen.getByRole('group', { name: 'Health pages' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Health' }));
      expect(screen.queryByRole('group', { name: 'Health pages' })).toBeNull();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('the menu stays scrolled where it was when a page mounts its own rail', () => {
      const { unmount } = renderAt('/dashboard');
      const menu = screen.getByRole('navigation', { name: 'Main' });
      menu.scrollTop = 240;
      fireEvent.scroll(menu);
      unmount();
      renderAt('/finance');
      expect(screen.getByRole('navigation', { name: 'Main' }).scrollTop).toBe(240);
    });

    it('New starts a new entry in the journal', () => {
      renderAt('/dashboard');
      fireEvent.click(screen.getByRole('button', { name: 'New entry' }));
      expect(mockNavigate).toHaveBeenCalledWith('/journal', { state: { newEntry: expect.any(Number) } });
    });

    it('counts: goals not achieved, and shopping lists with something left to get', () => {
      allTopics = [{ id: 1, name: 'Goal' }, { id: 2, name: 'Shopping List' }];
      const entry = (id: number, topic: number, fields: Record<string, unknown>) => ({ id, content: '', createdAt: '2026-12-01T00:00:00Z', metadata: { _taxonomyId: topic, _customFields: fields } });
      decryptedEntries = [
        entry(1, 1, { goalStatus: 'in_progress' }), entry(2, 1, {}), entry(3, 1, { goalStatus: 'completed' }),
        entry(4, 2, { items: [{ name: 'Milk', checked: false }] }), entry(5, 2, { items: [{ name: 'Eggs', checked: true }] }),
      ];
      renderAt('/dashboard');
      expect(screen.getByRole('button', { name: /^Goals/ })).toHaveTextContent('Goals2');
      expect(screen.getByRole('button', { name: /^Lists/ })).toHaveTextContent('Lists1');
      // Nothing due today: Habits carries no count
      expect(screen.getByRole('button', { name: /^Habits/ })).toHaveTextContent(/^repeatHabits$/);
    });

    it('Alt N (⌥N) starts a new entry, but never while typing in a field', () => {
      renderAt('/dashboard');
      fireEvent.keyDown(window, { code: 'KeyN', key: 'n', altKey: true });
      // jsdom lays nothing out, so the rail reads as hidden: give it a place first
      expect(mockNavigate).not.toHaveBeenCalled();
      Object.defineProperty(document.querySelector('aside')!, 'offsetParent', { value: document.body, configurable: true });
      const field = document.createElement('input');
      document.body.appendChild(field);
      fireEvent.keyDown(field, { code: 'KeyN', key: 'n', altKey: true });
      expect(mockNavigate).not.toHaveBeenCalled();
      field.remove();
      fireEvent.keyDown(window, { code: 'KeyN', key: 'n', ctrlKey: true });
      expect(mockNavigate).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { code: 'KeyN', key: 'n', altKey: true });
      expect(mockNavigate).toHaveBeenCalledWith('/journal', { state: { newEntry: expect.any(Number) } });
    });

    it('has no search box (the journal has its own)', () => {
      renderAt('/dashboard');
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(screen.queryByRole('button', { name: /Search/ })).toBeNull();
    });
  });
});
