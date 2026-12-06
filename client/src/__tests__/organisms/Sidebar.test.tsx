import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import { Sidebar } from '@/components/organisms/Sidebar';
import { resetNavSections } from '@/hooks/useNavSections';

const mockNavigate = vi.fn();
const mockSetMobileNavOpen = vi.fn();
let featureFlags: Record<string, boolean> = {};

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));

vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ mobileNavOpen: false, setMobileNavOpen: mockSetMobileNavOpen }),
}));

const mockSignOut = vi.fn().mockResolvedValue(undefined);
vi.mock('@/hooks/useSignOut', () => ({ useSignOut: () => mockSignOut }));
// The reminders bell has its own tests
vi.mock('@/components/organisms/NotificationBell', () => ({ NotificationBell: () => null }));

vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ featureFlags }),
}));

/* A section's own row: collapsed, its views carry titles too, but the row comes first */
const row = (title: string) => screen.getAllByTitle(title)[0];

function renderAt(path = '/') {
  return render(
    <ThemeProvider theme={lightTheme}>
      <MemoryRouter initialEntries={[path]}><Sidebar /></MemoryRouter>
    </ThemeProvider>
  );
}

describe('Sidebar', () => {
  beforeEach(() => {
    resetNavSections();
    vi.clearAllMocks();
    localStorage.clear();
    // These look at the collapsed rail (icons, names as tooltips); it starts expanded now
    localStorage.setItem('nav-expanded-v1', '0');
    featureFlags = { medicationEnabled: true, foodEnabled: true, exerciseEnabled: true, allergiesEnabled: true };
  });

  it('renders every nav destination', () => {
    renderAt();
    expect(screen.queryByTitle('Today')).not.toBeInTheDocument();
    for (const title of ['Journal', 'Health', 'Planning', 'Calendar', 'Kitchen']) {
      expect(row(title)).toBeInTheDocument();
    }
    // Media and Topics are views of Journal now, not rows of their own
    expect(screen.queryAllByRole('button', { name: 'Topics' }).every(b => b.closest('ul'))).toBe(true);
    // Settings is its own row, above Collapse
    expect(screen.getByTitle('Settings')).toBeTruthy();
  });

  it('the logo opens the dashboard (there is no dashboard item)', () => {
    renderAt();
    fireEvent.click(screen.getByTitle('Chronicles'));
    expect(mockNavigate).toHaveBeenCalledWith('/dashboard');
  });

  it('ends with Settings, Sign out, then expand / collapse (Sign out is an item; there is no ⋯ menu or Lock)', () => {
    renderAt();
    const titles = Array.from(document.querySelectorAll('aside button[title]')).map(b => b.getAttribute('title'));
    expect(titles.slice(-3)).toEqual(['Settings', 'Sign out', 'Show names']);
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: /Lock/ })).toBeNull();
    fireEvent.click(screen.getByTitle('Settings'));
    expect(mockNavigate).toHaveBeenCalledWith('/settings');
  });

  it('signs out from its own item', () => {
    renderAt();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('has no Report a bug button (that lives in Settings)', () => {
    renderAt();
    expect(screen.queryByTitle('Report a bug')).toBeNull();
  });

  it('lifts the Settings row while in Settings', () => {
    renderAt('/settings');
    expect(screen.getByTitle('Settings').className).not.toBe(row('Kitchen').className);
  });

  it('navigates when a nav item is clicked', () => {
    renderAt();
    fireEvent.click(row('Journal'));
    expect(mockNavigate).toHaveBeenCalledWith('/journal');
  });

  it('routes the Kitchen and Health icons to their dashboards', () => {
    renderAt();
    fireEvent.click(row('Kitchen'));
    fireEvent.click(row('Health'));
    expect(mockNavigate).toHaveBeenCalledWith('/kitchen');
    expect(mockNavigate).toHaveBeenCalledWith('/health');
  });

  it('hides Health when every health feature is turned off', () => {
    featureFlags = { medicationEnabled: false, foodEnabled: false, exerciseEnabled: false, allergiesEnabled: false };
    renderAt();
    expect(screen.queryByTitle('Health')).not.toBeInTheDocument();
  });

  it('keeps Health when any one health feature is on', () => {
    featureFlags = { medicationEnabled: false, foodEnabled: true, exerciseEnabled: false, allergiesEnabled: false };
    renderAt();
    expect(row('Health')).toBeInTheDocument();
  });

  it('renders the active route differently from the rest', () => {
    renderAt('/calendar');
    const active = row('Calendar');
    const inactive = row('Journal');
    expect(active.className).not.toBe(inactive.className);
  });

  it('expands to show each item’s name, and remembers it', () => {
    const { unmount } = renderAt();
    const toggle = screen.getByRole('button', { name: 'Show names' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
    // names are shown (no tooltips needed) and still name each button
    expect(screen.getAllByRole('button', { name: 'Journal' })[0]).not.toHaveAttribute('title');
    expect(screen.getByText('Planning')).toBeVisible();
    unmount();
    renderAt();
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(row('Journal')).toBeInTheDocument();
  });

  it('starts expanded when nothing is remembered', () => {
    localStorage.clear();
    renderAt();
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
  });

  describe('expanded: each section’s views', () => {
    beforeEach(() => { localStorage.clear(); });

    it('every section starts closed; its chevron opens its views, the one showing marked, and opening another closes it', () => {
      renderAt('/health/symptoms');
      expect(screen.queryByRole('list', { name: 'Health views' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show Health views' }));
      const health = screen.getByRole('list', { name: 'Health views' });
      expect(within(health).getAllByRole('button').map(b => b.lastElementChild?.textContent)).toEqual(
        ['Dashboard', 'Meals', 'Exercise', 'Habits', 'Symptoms', 'Med list', 'Med history', 'Allergies', 'Reports']);
      expect(within(health).getByRole('button', { name: 'Symptoms' })).toHaveAttribute('aria-current', 'page');
      // One at a time: opening Planning closes Health
      fireEvent.click(screen.getByRole('button', { name: 'Show Planning views' }));
      expect(screen.queryByRole('list', { name: 'Health views' })).toBeNull();
      const planning = screen.getByRole('list', { name: 'Planning views' });
      fireEvent.click(within(planning).getByRole('button', { name: 'Roadmap' }));
      expect(mockNavigate).toHaveBeenCalledWith('/goals/roadmap');
    });

    it('leaves out views whose feature is off, and remembers nothing: a reload starts closed', () => {
      featureFlags = { medicationEnabled: false, foodEnabled: true, exerciseEnabled: true, allergiesEnabled: true };
      localStorage.setItem('nav-sections-open-v1', '{"health":true}');
      const { unmount } = renderAt('/health');
      expect(screen.queryByRole('list', { name: 'Health views' })).toBeNull();
      expect(localStorage.getItem('nav-sections-open-v1')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show Health views' }));
      expect(within(screen.getByRole('list', { name: 'Health views' })).queryByRole('button', { name: 'Med list' })).toBeNull();
      unmount();
      resetNavSections(); // a reload starts the app afresh
      renderAt('/health');
      expect(screen.queryByRole('list', { name: 'Health views' })).toBeNull();
    });

    it('a click on the row or on its name both open the page and drop its views open', () => {
      const { unmount } = renderAt('/dashboard');
      fireEvent.click(within(screen.getByRole('button', { name: 'Health' })).getByText('Health'));
      expect(mockNavigate).toHaveBeenCalledWith('/health');
      expect(screen.getByRole('list', { name: 'Health views' })).toBeInTheDocument();
      unmount();
      mockNavigate.mockClear();
      renderAt('/dashboard');
      fireEvent.click(screen.getByRole('button', { name: 'Planning' }));
      expect(mockNavigate).toHaveBeenCalledWith('/goals/overview');
      expect(screen.getByRole('list', { name: 'Planning views' })).toBeInTheDocument();
    });

    it('a second click on an open section’s row closes it, on that section’s page', () => {
      renderAt('/kitchen');
      const row = screen.getByRole('button', { name: 'Kitchen' });
      fireEvent.click(within(row).getByText('fork_spoon'));
      expect(screen.getByRole('list', { name: 'Kitchen views' })).toBeInTheDocument();
      mockNavigate.mockClear();
      fireEvent.click(within(row).getByText('Kitchen'));
      expect(screen.queryByRole('list', { name: 'Kitchen views' })).toBeNull();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('from another page, an open section’s row closes its views and still goes to the section', () => {
      renderAt('/dashboard');
      fireEvent.click(screen.getByRole('button', { name: 'Show Kitchen views' }));
      expect(screen.getByRole('list', { name: 'Kitchen views' })).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole('button', { name: 'Kitchen' })).getByText('Kitchen'));
      expect(mockNavigate).toHaveBeenCalledWith('/kitchen');
      expect(screen.queryByRole('list', { name: 'Kitchen views' })).toBeNull();
    });

    it('Journal holds All Entries (the journal), Media and Topics', () => {
      renderAt('/topics/4');
      fireEvent.click(screen.getByRole('button', { name: 'Show Journal views' }));
      const journal = screen.getByRole('list', { name: 'Journal views' });
      expect(within(journal).getAllByRole('button').map(b => b.lastElementChild?.textContent)).toEqual(['All Entries', 'Media', 'Topics']);
      // A topic's own page counts as Topics
      expect(within(journal).getByRole('button', { name: 'Topics' })).toHaveAttribute('aria-current', 'page');
    });

    it('collapsed, a section’s row opens its views as icons, each named by its tooltip', () => {
      localStorage.setItem('nav-expanded-v1', '0');
      renderAt('/dashboard');
      fireEvent.click(row('Health'));
      expect(mockNavigate).toHaveBeenCalledWith('/health');
      const health = screen.getByRole('list', { name: 'Health views' });
      const meals = within(health).getByRole('button', { name: 'Meals' });
      expect(meals).toHaveAttribute('title', 'Meals');
      expect(within(meals).getByText('restaurant')).toBeInTheDocument();
      fireEvent.click(meals);
      expect(mockNavigate).toHaveBeenCalledWith('/health/food');
      // Picking a view closes the drop-down
      expect(screen.queryByRole('list', { name: 'Health views' })).toBeNull();
    });
  });
});
