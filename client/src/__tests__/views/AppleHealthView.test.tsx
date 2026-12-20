import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { renderWithRouter } from '../testUtils';
import { installFakeSmith, type FakeSmith } from '@/test/fakeSmith';
import { useEntriesStore } from '@/stores/entriesStore';
import { registerAppleHealthRunner, localMemory } from '@/services/appleHealthSync';
import { toDateStr } from '@/utils/dateUtils';
import { AppleHealthView } from '@/views/AppleHealthView';
import { AppleHealthToday } from '@/components/organisms/AppleHealthCard';
import { readAppleHealthDay } from '@/utils/appleHealthDays';

vi.mock('@/hooks/useInitializeData', () => ({ useInitializeData: () => ({ isReady: true, isLoading: false }) }));
vi.mock('@/components/templates/ContentTemplate', () => ({ ContentTemplate: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/molecules/HealthTabBar', () => ({ HealthTabBar: () => <nav aria-label="Health sections" /> }));

const today = toDateStr(new Date());
const record = (id: number, fields: Record<string, unknown>) => ({
  id, content: '', isEncrypted: true, createdAt: new Date(), updatedAt: new Date(),
  metadata: { _widgetType: 'apple-health-day', _taxonomyId: 7, _customFields: fields },
});
const setEntries = (entries: unknown[]) => useEntriesStore.setState({ decryptedEntries: entries, allTopics: [], featureFlags: {} } as never);
const withData = () => setEntries([record(1, {
  date: today, steps: 8412, sleepMinutes: 450, waterMl: 1500, activeEnergyKcal: 420,
  workouts: [{ kind: 'other', name: 'Pilates', minutes: 45, kcal: 180 }],
  appleHealth: { 'Resting heart rate': '58 bpm', 'Respiratory rate': '14 count/min' },
})]);

const longDate = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const daysBefore = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return toDateStr(d); };

const tileValue = (name: string) => {
  const tiles = screen.getByRole('region', { name: 'Day' });
  const label = within(tiles).getByText(name);
  return label.closest('div')?.textContent ?? '';
};

let smith: FakeSmith | null = null;

beforeEach(() => { localStorage.clear(); setEntries([]); });
afterEach(() => { smith?.remove(); smith = null; registerAppleHealthRunner(null); });

describe('Health → Apple Health inside Smith', () => {
  it('not connected: says what is read and the rules, and Connect asks Apple then syncs', async () => {
    let authorized = false;
    smith = installFakeSmith({
      features: ['health'],
      handlers: {
        'health.status': () => ({ available: true, authorized }),
        'health.authorize': () => { authorized = true; return { available: true, authorized: true }; },
      },
    });
    const run = vi.fn(async () => {
      localMemory.write({ lastRunAt: Date.now(), written: {} });
      return { status: 'done' as const, created: 1, updated: 0, removed: 0, days: 1 };
    });
    registerAppleHealthRunner(run);
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });

    expect(await screen.findByText('Bring Apple Health into Chronicles')).toBeInTheDocument();
    expect(screen.getByText(/nothing is ever written to Apple Health/)).toBeInTheDocument();
    expect(screen.getByText(/one entry in the Apple Health topic/)).toBeInTheDocument();
    expect(screen.getByText(/Your own values come first/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Connect Apple Health' }));
    await waitFor(() => expect(smith!.calls('health.authorize')).toHaveLength(1));
    await waitFor(() => expect(run).toHaveBeenCalledWith(true));
    expect(await screen.findByText('Synced just now')).toBeInTheDocument();
    expect(screen.queryByText('Bring Apple Health into Chronicles')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
  });

  it('connected with data: the status line, Sync now, the tiles, charts, workouts and other figures', async () => {
    withData();
    localMemory.write({ lastRunAt: Date.now() - 5 * 60_000, written: {} });
    smith = installFakeSmith({ features: ['health'], handlers: { 'health.status': () => ({ available: true, authorized: true }) } });
    const run = vi.fn(async () => ({ status: 'done' as const, created: 0, updated: 1, removed: 0, days: 1 }));
    registerAppleHealthRunner(run);
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });

    expect(await screen.findByText('Synced 5 minutes ago')).toBeInTheDocument();
    expect(screen.queryByText('Bring Apple Health into Chronicles')).toBeNull();
    expect(screen.getByRole('heading', { name: longDate(today) })).toBeInTheDocument();
    expect(tileValue('Steps')).toContain('8,412');
    expect(tileValue('Resting heart rate')).toContain('58');
    expect(tileValue('Weight')).toContain('—');
    expect(screen.getByRole('img', { name: 'Steps, last 7 days' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Hours asleep, last 7 days' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Recent workouts' })).getByText('Pilates')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Other figures' })).getByText('Respiratory rate')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(run).toHaveBeenCalledWith(true));
  });

  it('a sync Apple refuses says so', async () => {
    smith = installFakeSmith({ features: ['health'], handlers: { 'health.status': () => ({ available: true, authorized: true }) } });
    registerAppleHealthRunner(async () => ({ status: 'not-authorized' as const }));
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText(/Chronicles can’t read Apple Health/)).toBeInTheDocument();
  });
});

describe('Health → Apple Health in a browser (or on a Mac)', () => {
  it('with data: says the figures came from the iPhone or iPad, with no Connect or Sync now', () => {
    withData();
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });
    expect(screen.getByText(/figures synced from Apple Health on your iPhone or iPad/)).toBeInTheDocument();
    expect(tileValue('Steps')).toContain('8,412');
    expect(screen.queryByRole('button', { name: /Connect|Sync now/ })).toBeNull();
  });

  it('‹ › step through the days: the tiles, charts and other figures follow the day shown, never past today', () => {
    const yesterday = daysBefore(1);
    setEntries([
      record(1, { date: today, steps: 8412, appleHealth: { 'Respiratory rate': '14 count/min' } }),
      record(2, { date: yesterday, steps: 5120, workouts: [{ kind: 'other', name: 'Yoga', minutes: 30 }], appleHealth: { 'Blood oxygen': '97 %' } }),
    ]);
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });
    expect(tileValue('Steps')).toContain('8,412');
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getByRole('heading', { name: longDate(yesterday) })).toBeInTheDocument();
    expect(tileValue('Steps')).toContain('5,120');
    expect(within(screen.getByRole('region', { name: 'Other figures' })).getByText('Blood oxygen')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Steps, 7 days to yesterday' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next day' })).not.toBeDisabled();

    // A day with nothing synced says so, its tiles all unknown
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getByText('Nothing came in from Apple Health this day.')).toBeInTheDocument();
    expect(tileValue('Steps')).toContain('—');
    expect(screen.queryByRole('region', { name: 'Other figures' })).toBeNull();

    // The date box picks any day too
    fireEvent.change(screen.getByLabelText('Day to show'), { target: { value: today } });
    expect(tileValue('Steps')).toContain('8,412');
  });

  it('without data: a plain empty state pointing to the Smith app', () => {
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });
    expect(screen.getByText('Nothing has come in from Apple Health yet.')).toBeInTheDocument();
    expect(screen.getByText(/syncs from the Smith app on iPhone or iPad/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Day' })).toBeNull();
  });

  it('on a Mac (Smith without Apple Health) it reads like a browser', () => {
    withData();
    smith = installFakeSmith({ platform: 'macos', features: ['biometric', 'speech'] });
    renderWithRouter(<AppleHealthView />, { route: '/health/apple' });
    expect(screen.getByText(/figures synced from Apple Health on your iPhone or iPad/)).toBeInTheDocument();
    expect(smith.calls('health.status')).toHaveLength(0);
  });
});

describe('the Health dashboard’s Apple Health panel', () => {
  it('its title opens Health → Apple Health', () => {
    const day = readAppleHealthDay({ id: 1, metadata: { _widgetType: 'apple-health-day', _customFields: { date: today, steps: 500 } } })!;
    renderWithRouter(<AppleHealthToday day={day} />, { route: '/health' });
    expect(screen.getByRole('link', { name: 'Apple Health' })).toHaveAttribute('href', '/health/apple');
  });
});
