import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, act, waitFor } from '@testing-library/react';
import { SettingsView } from '@/views/SettingsView';
import { renderWithTheme } from '../testUtils';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', () => ({
  useNavigate: vi.fn(() => mockNavigate),
  useLocation: vi.fn(() => ({ pathname: '/settings', search: '' })),
  Link: ({ children, to, ...props }: any) => <a href={to} {...props}>{children}</a>,
}));

vi.mock('@/hooks/useInitializeData', () => ({
  useInitializeData: vi.fn(() => ({
    isReady: true,
    isLoading: false,
  })),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { email: 'test@example.com' },
    logout: vi.fn(),
  })),
  useOptionalAuth: vi.fn(() => null),
}));

// The password change: the key work is stood in for; what matters here is which path is taken
const encryption = vi.hoisted(() => ({
  clearKey: () => {},
  passwordSource: vi.fn(async () => ({ kind: 'password', confirmToken: 'token' })),
  rewrapWith: vi.fn(async () => ({ salt: 's', wrappedMK: 'w', wrapIv: 'iv' })),
  prepareRekey: vi.fn(),
  commitRekey: vi.fn(),
  encryptPost: () => {},
}));
vi.mock('@/contexts/EncryptionContext', () => ({
  useEncryption: () => encryption,
}));
vi.mock('@chronicles/shared', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deriveAuthSecret: async () => 'new-auth-secret',
}));

vi.mock('@/stores/uiStore', () => ({
  useUIStore: vi.fn((selector: (s: any) => any) =>
    selector({
      headerColor: '#2d2c2a',
      setHeaderColor: vi.fn(),
      themeMode: 'light',
      setThemeMode: vi.fn(),
    })
  ),
}));

vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: Object.assign((selector: (s: any) => any) =>
    selector({
      clearAll: vi.fn(),
      addDecryptedEntry: vi.fn(),
      decryptedEntries: [],
      allTopics: [],
      setTopics: vi.fn(),
      topics: [],
      setFeatureFlags: vi.fn(),
    }), { getState: () => ({ decryptedEntries: [] }) }),
}));

const aiStoreStatus = vi.hoisted(() => vi.fn());
const changePassword = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/services/api', () => ({
  aiStore: { status: aiStoreStatus },
  auth: { changePassword, passkeys: vi.fn().mockResolvedValue([]), trustedBrowsers: vi.fn().mockResolvedValue([]) },
  settings: { getAll: vi.fn().mockResolvedValue([]), upsert: vi.fn() },
  sessions: { getAll: vi.fn().mockResolvedValue([]), revoke: vi.fn() },
  topics: { getAll: vi.fn().mockResolvedValue([]) },
  calendar: {
    getStatus: vi.fn().mockResolvedValue({ googleConnected: false, googleEmail: null, icsEnabled: false, icsToken: null }),
    getAuthUrl: vi.fn(),
    getAccessToken: vi.fn(),
    disconnectGoogle: vi.fn(),
    enableIcs: vi.fn(),
    regenerateIcs: vi.fn(),
    disableIcs: vi.fn(),
    uploadIcs: vi.fn(),
  },
}));

vi.mock('@/components/templates/SettingsTemplate', () => ({
  SettingsTemplate: ({ title, children }: any) => (
    <div data-testid="settings-template">
      {title && <h1>{title}</h1>}
      {children}
    </div>
  ),
}));

vi.mock('@/components/molecules/SettingsCard', () => ({
  SettingsCard: ({ children }: any) => <div data-testid="settings-card">{children}</div>,
  SettingsRow: ({ title, description, action }: any) => (
    <div data-testid="settings-row">
      <span>{title}</span>
      <span>{description}</span>
      {action}
    </div>
  ),
}));

vi.mock('@/components/molecules/SettingsSection', () => ({
  HeaderRow: ({ children }: any) => <div data-testid="header-row">{children}</div>,
  Title: ({ children }: any) => <h1 data-testid="settings-title">{children}</h1>,
  SectionTitle: ({ children }: any) => <h2 data-testid="section-title">{children}</h2>,
  SectionDescription: ({ children }: any) => <p>{children}</p>,
  DangerTitle: ({ children }: any) => <h2 data-testid="danger-title">{children}</h2>,
  CollapsibleHeader: ({ children, onClick }: any) => <div onClick={onClick}>{children}</div>,
  CollapsibleTitle: ({ children }: any) => <span>{children}</span>,
  CollapsibleDesc: ({ children }: any) => <span>{children}</span>,
  CollapsibleBody: ({ children }: any) => <div>{children}</div>,
  PrivacyCard: ({ children }: any) => <div data-testid="privacy-card">{children}</div>,
  DangerCard: ({ children }: any) => <div data-testid="danger-card">{children}</div>,
  PasswordForm: ({ children }: any) => <div>{children}</div>,
  SessionsList: ({ children }: any) => <div>{children}</div>,
  SessionItem: ({ children }: any) => <div>{children}</div>,
  ColorSection: ({ children }: any) => <div>{children}</div>,
  ColorSectionTitle: ({ children }: any) => <span>{children}</span>,
  ColorSectionDesc: ({ children }: any) => <span>{children}</span>,
}));

vi.mock('@/components/atoms/SettingsAtoms', () => ({
  ActionButton: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  SignOutButton: ({ children, ...props }: any) => <button data-testid="sign-out-btn" {...props}>{children}</button>,
  SelectedColorLabel: ({ children }: any) => <span>{children}</span>,
  BackLink: ({ children, to }: any) => <a href={to}>{children}</a>,
  RowLink: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  OutlinedSection: ({ children }: any) => <div>{children}</div>,
}));

vi.mock('@/components/atoms/Toggle', () => ({
  Toggle: ({ checked, onChange }: any) => (
    <input type="checkbox" checked={checked} onChange={(e: any) => onChange(e.target.checked)} data-testid="toggle" />
  ),
}));

vi.mock('@/components/atoms/Select', () => ({
  Select: ({ children, ...props }: any) => <select {...props}>{children}</select>,
}));

vi.mock('@/components/atoms/PasswordInput', () => ({
  PasswordInput: (props: any) => <input type="password" {...props} />,
}));

vi.mock('@/components/atoms/Button', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
}));

vi.mock('@/components/atoms/Spinner', () => ({
  Spinner: () => <span data-testid="spinner">Loading...</span>,
}));

vi.mock('@/components/molecules/FormField', () => ({
  FormField: ({ label, children }: any) => <div><label>{label}</label>{children}</div>,
}));

vi.mock('@/components/molecules/ColorPicker', () => ({
  ColorPicker: () => <div data-testid="color-picker" />,
}));

vi.mock('@/components/molecules/SessionRow', () => ({
  SessionRow: () => <div data-testid="session-row" />,
}));

vi.mock('@shared/theme/accentColors', () => ({
  HEADER_COLORS: [
    { value: '#2d2c2a', label: 'Dark' },
    { value: '#1e3a5f', label: 'Navy' },
  ],
}));

vi.mock('@/utils/seedTestData', () => ({
  seedTestData: vi.fn(),
}));

vi.mock('@/utils/stripHtml', () => ({
  builtinEntryName: (cf: Record<string, unknown> | undefined | null) => { if (!cf) return ''; for (const k of ['eventName','meetingName','goalObjective','milestoneObjective','taskDescription','mealDescription']) { const v = cf[k]; if (typeof v === 'string' && v.trim()) return v.trim(); } return ''; },
  stripHtml: vi.fn((html: string) => html.replace(/<[^>]*>/g, '')),
}));

import { useAssistantStore } from '@/stores/assistantStore';
import { ACCOUNT_PASSWORD_LABEL } from '@/components/molecules/ConfirmIdentity';

const PASSWORD = 'Quiet-Harbour-Lantern-48291!';

async function openPasswordChange() {
  renderWithTheme(<SettingsView />);
  fireEvent.click(screen.getByRole('button', { name: 'Security' }));
  const changes = screen.getAllByRole('button', { name: 'Change' });
  // The password's Change (the email's comes first, under Account)
  await act(async () => { fireEvent.click(changes[changes.length - 1]); });
  expect(screen.getByLabelText('New password')).toBeInTheDocument();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  useAssistantStore.setState({ loaded: true, settings: { ...useAssistantStore.getState().settings, name: 'Juniper', mode: 'standard' } });
});

describe('re-encrypting with a password change while the account has an AI store', () => {
  // The assistant's records have their own key now (re-sealed with the settings; anything still under the master key
  // moves first, inside the job), so the choice is never taken away for them
  const fillIn = () => {
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByLabelText(ACCOUNT_PASSWORD_LABEL), { target: { value: 'the-current-password' } });
  };

  it('the choice is there with Extended on and its data saved, with no note against it', async () => {
    useAssistantStore.setState({ settings: { ...useAssistantStore.getState().settings, mode: 'extended', extendedSince: '2026-12-01T00:00:00Z' } });
    aiStoreStatus.mockResolvedValue({ enabled: true, exists: true });
    await openPasswordChange();
    const choice = screen.getByRole('checkbox', { name: 'Also re-encrypt my journal with a new key' });
    expect(choice).toBeEnabled();
    fireEvent.click(choice);
    expect(choice).toBeChecked();
    expect(screen.queryByText(/isn’t available yet while Extended/)).not.toBeInTheDocument();
    // Nothing about the store is asked here: the re-encryption itself sees to it
    expect(aiStoreStatus).not.toHaveBeenCalled();
  });

  it('with Extended data, re-encrypting goes ahead: the new key and its recovery key are made, the password isn’t changed on its own', async () => {
    useAssistantStore.setState({ settings: { ...useAssistantStore.getState().settings, mode: 'extended', extendedSince: '2026-12-01T00:00:00Z' } });
    aiStoreStatus.mockResolvedValue({ enabled: true, exists: true });
    encryption.prepareRekey.mockResolvedValue({ rekeyId: 'r1', recoveryKey: 'RECOVERY-KEY' });
    await openPasswordChange();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also re-encrypt my journal with a new key' }));
    fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    await waitFor(() => expect(encryption.prepareRekey).toHaveBeenCalledWith(PASSWORD));
    expect(changePassword).not.toHaveBeenCalled();
    expect(screen.queryByText(/re-encryption step is skipped/)).not.toBeInTheDocument();
  });

  it('without a store the re-encryption goes ahead as before', async () => {
    aiStoreStatus.mockResolvedValue({ enabled: false, exists: false });
    encryption.prepareRekey.mockResolvedValue({ rekeyId: 'r1', recoveryKey: 'RECOVERY-KEY' });
    await openPasswordChange();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also re-encrypt my journal with a new key' }));
    fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    await waitFor(() => expect(encryption.prepareRekey).toHaveBeenCalledWith(PASSWORD));
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('without re-encrypting, only the password changes', async () => {
    useAssistantStore.setState({ settings: { ...useAssistantStore.getState().settings, mode: 'extended' } });
    await openPasswordChange();
    fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update password' })); });
    await waitFor(() => expect(changePassword).toHaveBeenCalledTimes(1));
    expect(encryption.prepareRekey).not.toHaveBeenCalled();
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
  });
});
