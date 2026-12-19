import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import { addUsage, EMPTY_USAGE, type ModelCallUsage, type UsageSetting } from '@chronicles/shared';

const server = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/services/api', () => ({
  settings: {
    getAll: vi.fn(async () => (server.value === undefined ? [] : [{ key: 'aiUsage', value: server.value, updatedAt: '' }])),
    getSome: vi.fn(async () => (server.value === undefined ? [] : [{ key: 'aiUsage', value: server.value, updatedAt: '' }])),
    upsert: vi.fn(async (_key: string, value: unknown) => { server.value = value; return {}; }),
  },
}));
vi.mock('@/services/privateSettings', () => ({
  isSealed: (v: unknown) => !!v && typeof v === 'object' && 'ciphertext' in (v as object),
  sealSetting: async (_key: string, value: unknown) => ({ ciphertext: JSON.stringify(value), iv: 'iv', v: 2 }),
  openSettingsMap: async (map: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(map)) if (v && typeof v === 'object' && 'ciphertext' in v) map[k] = JSON.parse((v as { ciphertext: string }).ciphertext);
    return { toReseal: [], migrated: true };
  },
}));
// One context value for every render, as the real provider gives
const encryption = vi.hoisted(() => ({ isUnlocked: true, encryptBytes: async () => ({ ciphertext: new ArrayBuffer(0), iv: '' }), decryptBytes: async () => new ArrayBuffer(0) }));
vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => encryption }));

import { UsageSection } from '@/components/organisms/UsageSection';
import { clearEncryptedSettings } from '@/hooks/useEncryptedSetting';
import { localMonth } from '@/services/aiUsage';
import { settings as settingsApi } from '@/services/api';

const now = new Date();
const thisMonth = localMonth(now);
const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
const call = (extra: Partial<ModelCallUsage>): ModelCallUsage => ({
  provider: 'anthropic', model: 'claude-haiku-4-5', purpose: 'chat',
  tokens: { input: 1000, output: 100, cacheWrite: 0, cacheRead: 500 }, costUsd: 0.5, at: at(1), ...extra,
});

function seed(calls: ModelCallUsage[]) {
  let usage: UsageSetting = EMPTY_USAGE;
  for (const c of [...calls].reverse()) usage = addUsage(usage, c, thisMonth);
  server.value = { ciphertext: JSON.stringify(usage), iv: 'iv', v: 2 };
}

const renderUsage = () => render(<ThemeProvider theme={lightTheme}><UsageSection /></ThemeProvider>);
const monthLabel = now.toLocaleDateString(undefined, { month: 'long' });

beforeEach(() => {
  localStorage.clear();
  clearEncryptedSettings();
  vi.clearAllMocks();
  seed([
    call({ turnId: 'a', at: at(1) }),
    call({ turnId: 'a', at: at(1), tokens: { input: 200, output: 50, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.25 }),
    call({ turnId: 'b', at: at(5), purpose: 'chat' }),
    call({ at: at(10), purpose: 'recap' }),
    call({ at: at(20), provider: 'openai', model: 'gpt-5-mini', purpose: 'letter', costUsd: null }),
  ]);
});

describe('the usage card', () => {
  it('starts folded to one line: this month’s estimated total', async () => {
    renderUsage();
    const toggle = await screen.findByRole('button', { name: `Usage · ${monthLabel}: $1.75` });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the totals per provider; a provider opens to its models, a model to its purposes', async () => {
    renderUsage();
    fireEvent.click(await screen.findByRole('button', { name: /^Usage · / }));
    const table = screen.getByRole('table', { name: /Usage by provider/ });
    const claude = within(table).getByRole('button', { name: 'Claude (Anthropic API)' });
    expect(claude.closest('tr')!.textContent).toContain('$1.75');
    expect(within(table).getByRole('button', { name: 'OpenAI' }).closest('tr')!.textContent).toContain('1'); // one call with no price
    expect(within(table).queryByRole('button', { name: 'claude-haiku-4-5' })).not.toBeInTheDocument();

    fireEvent.click(claude);
    const model = within(table).getByRole('button', { name: 'claude-haiku-4-5' });
    expect(within(table).queryByText('Recaps')).not.toBeInTheDocument();
    fireEvent.click(model);
    expect(within(table).getByText('Recaps')).toBeInTheDocument();
    expect(within(table).getByText('Chat')).toBeInTheDocument();
  });

  it('cost per turn: a turn’s calls together, the latest 20, then more', async () => {
    seed(Array.from({ length: 25 }, (_, i) => call({ turnId: `t${i}`, at: at(i + 1), costUsd: 0.01 })));
    renderUsage();
    fireEvent.click(await screen.findByRole('button', { name: /^Usage · / }));
    fireEvent.click(screen.getByRole('button', { name: 'Cost per turn' }));
    const table = screen.getByRole('table', { name: 'Cost per turn' });
    expect(within(table).getAllByRole('row')).toHaveLength(21); // the head and 20 turns
    expect(within(table).getAllByText('$0.0100')).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(within(screen.getByRole('table', { name: 'Cost per turn' })).getAllByRole('row')).toHaveLength(26);
  });

  it('groups one turn’s model calls into one row', async () => {
    renderUsage();
    fireEvent.click(await screen.findByRole('button', { name: /^Usage · / }));
    fireEvent.click(screen.getByRole('button', { name: 'Cost per turn' }));
    const rows = within(screen.getByRole('table', { name: 'Cost per turn' })).getAllByRole('row').slice(1);
    // Turn a (two calls), turn b, the recap, the letter
    expect(rows).toHaveLength(4);
    expect(rows[0].textContent).toContain('$0.7500');
    expect(rows[3].textContent).toContain('no price');
  });

  it('editing a price saves the person’s own over the default', async () => {
    renderUsage();
    fireEvent.click(await screen.findByRole('button', { name: /^Usage · / }));
    fireEvent.click(screen.getByRole('button', { name: 'Prices' }));
    const input = screen.getByLabelText('Input price, claude-haiku-4-5');
    fireEvent.change(input, { target: { value: '1.5' } });
    fireEvent.click(within(input.closest('tr')!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(settingsApi.upsert).toHaveBeenCalled());
    const saved = JSON.parse((server.value as { ciphertext: string }).ciphertext);
    expect(saved.priceOverrides['claude-haiku-4-5']).toMatchObject({ input: 1.5, output: 5 });
    // The usage itself is untouched by a price change
    expect(saved.recentCalls).toHaveLength(5);
  });
});
