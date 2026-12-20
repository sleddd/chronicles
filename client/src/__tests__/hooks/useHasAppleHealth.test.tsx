import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { renderWithRouter } from '../testUtils';
import { installFakeSmith, type FakeSmith } from '@/test/fakeSmith';
import { useEntriesStore } from '@/stores/entriesStore';
import { useHasAppleHealth } from '@/hooks/useHasAppleHealth';
import { useNavItems } from '@/hooks/useNavItems';
import { HealthTabBar } from '@/components/molecules/HealthTabBar';
import { healthViews } from '@/utils/sectionViews';

/* Health's Apple Health page shows (its tab, the nav's view) only inside Smith with Apple Health,
   or once the account has Apple Health days; otherwise Health is as it was */

const appleDay = { id: 1, content: '', isEncrypted: true, createdAt: new Date(), updatedAt: new Date(), metadata: { _widgetType: 'apple-health-day', _customFields: { date: '2026-12-18', steps: 100 } } };
const journalEntry = { id: 2, content: '<p>Hello</p>', isEncrypted: true, createdAt: new Date(), updatedAt: new Date(), metadata: {} };
const setEntries = (entries: unknown[]) => useEntriesStore.setState({ decryptedEntries: entries, allTopics: [], featureFlags: { foodEnabled: true } } as never);

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={['/health']}>{children}</MemoryRouter>;
const shown = () => renderHook(() => useHasAppleHealth(), { wrapper }).result.current;
const healthViewPaths = () => renderHook(() => useNavItems(), { wrapper }).result.current.find(i => i.key === 'health')?.views?.map(v => v.path) ?? [];

let smith: FakeSmith | null = null;
beforeEach(() => setEntries([journalEntry]));
afterEach(() => { smith?.remove(); smith = null; });

describe('the Apple Health link’s rule', () => {
  it('healthViews lists Apple Health (before Reports) only when asked', () => {
    expect(healthViews({}).map(v => v.label)).not.toContain('Apple Health');
    const labels = healthViews({}, { appleHealth: true }).map(v => v.label);
    expect(labels.slice(-2)).toEqual(['Apple Health', 'Reports']);
  });

  it('hidden in a browser for an account without Apple Health days', () => {
    expect(shown()).toBe(false);
    expect(healthViewPaths()).not.toContain('/health/apple');
    renderWithRouter(<HealthTabBar />, { route: '/health' });
    expect(screen.queryByRole('button', { name: 'Apple Health' })).toBeNull();
  });

  it('shown in a browser once the account has Apple Health days', () => {
    setEntries([journalEntry, appleDay]);
    expect(shown()).toBe(true);
    expect(healthViewPaths()).toContain('/health/apple');
    renderWithRouter(<HealthTabBar />, { route: '/health/apple' });
    expect(screen.getByRole('button', { name: 'Apple Health' })).toHaveAttribute('aria-current', 'page');
  });

  it('shown inside Smith with Apple Health, before anything has synced', () => {
    smith = installFakeSmith({ features: ['health'] });
    expect(shown()).toBe(true);
    expect(healthViewPaths()).toContain('/health/apple');
  });

  it('hidden inside Smith on a Mac (no Apple Health) without Apple Health days', () => {
    smith = installFakeSmith({ platform: 'macos', features: ['biometric'] });
    expect(shown()).toBe(false);
  });
});
