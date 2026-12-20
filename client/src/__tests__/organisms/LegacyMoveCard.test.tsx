import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import type { DecryptedPost } from '@shared/crypto/types';
import type { LegacyImportBatch, LegacyImportResult, Sam } from '@chronicles/sam';

const api = vi.hoisted(() => ({ deleteMany: vi.fn(), deleteTopic: vi.fn() }));
vi.mock('@/services/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/api')>()),
  entries: { delete: vi.fn(), deleteMany: (ids: number[]) => api.deleteMany(ids) },
  topics: { delete: (id: number) => api.deleteTopic(id) },
}));
vi.mock('@/services/imageStorage', () => ({ collectImageKeys: () => [], bestEffortDeleteImages: vi.fn() }));
vi.mock('@/contexts/EncryptionContext', () => ({ useOptionalEncryption: () => null, useEncryption: () => ({}) }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => null }));
// The whole plan is worked out only once the card is opened: counted
const planCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/services/legacyAiMove', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/legacyAiMove')>();
  return { ...actual, planLegacyMove: (...args: Parameters<typeof actual.planLegacyMove>) => { planCalls.count++; return actual.planLegacyMove(...args); } };
});

import { LegacyMoveCard } from '@/components/organisms/assistant/LegacyMoveCard';
import { SamProvider } from '@/hooks/useSam';
import { useEntriesStore } from '@/stores/entriesStore';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';
import { loadAiPrivacy, clearAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';

// Synthetic entries and topics only

const TOPICS = [
  { id: 1, name: 'Journal', icon: null, color: null },
  { id: 2, name: 'AI Memory', icon: 'brain', color: null },
  { id: 3, name: 'Smith letters', icon: null, color: null },
  { id: 5, name: 'Saved Chats', icon: 'comments', color: null },
];
const AT = new Date('2026-06-01T18:00:00.000Z');
const post = (id: number, topicId: number, content: string, customFields?: Record<string, unknown>, extra: Record<string, unknown> = {}): DecryptedPost => ({
  id, content, isEncrypted: true, createdAt: AT, updatedAt: AT,
  metadata: { _taxonomyId: topicId, ...(customFields ? { _customFields: customFields } : {}), ...extra },
});
const ENTRIES = [
  post(10, 2, '<p>Plays chess</p>', { smithKind: 'fact', smithId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', category: 'likes' }),
  post(11, 2, '<p>Has a sister</p>'),
  post(13, 2, '<p>Call the vet</p>', { smithKind: 'reminder', smithId: '6c7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a' }),
  post(14, 2, '<p>Moved the run</p>', { smithKind: 'planChange', smithId: '7c7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a' }),
  post(15, 3, '<p>Dear you</p>', { smithKind: 'letter', smithId: '9c858901-8a57-4791-81fe-4c455b099bc9' }),
  post(20, 5, '<p>Me: Morning.</p><p>Sam: Good morning.</p>', undefined, { _widgetType: 'saved-chat' }),
  post(30, 1, '<p>An ordinary day</p>'),
];

let sam: Sam;
let importLegacy: ReturnType<typeof vi.fn>;
const fakeSam = (enabled = true): Sam => {
  importLegacy = vi.fn(async (batch: LegacyImportBatch): Promise<LegacyImportResult> => ({
    memories: { added: batch.memories.length, alreadyThere: 0, failed: [] },
    letters: { added: 0, alreadyThere: 0, failed: batch.letters.map(item => ({ id: item.id, entryId: item.entryId, problem: 'The AI store answered 500' })) },
    conversations: { added: batch.conversations.length, alreadyThere: 0, failed: [] },
  }));
  return { store: { status: vi.fn(async () => ({ enabled })), importLegacy } } as unknown as Sam;
};

/** The card, opened (Show what moves) when it shows */
const view = (extended = true) => {
  const rendered = render(
    <ThemeProvider theme={lightTheme}><SamProvider sam={sam}><LegacyMoveCard extended={extended} /></SamProvider></ThemeProvider>,
  );
  const show = screen.queryByRole('button', { name: 'Show what moves' });
  if (show) fireEvent.click(show);
  return rendered;
};

beforeEach(() => {
  api.deleteMany.mockReset();
  api.deleteTopic.mockReset();
  api.deleteMany.mockImplementation(async (ids: number[]) => ({ deleted: ids }));
  api.deleteTopic.mockResolvedValue({ success: true });
  sam = fakeSam();
  resetAssistantStore();
  useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode: 'extended' } });
  useEntriesStore.setState({ decryptedEntries: [...ENTRIES], rawEntries: [], allTopics: [...TOPICS], topics: [...TOPICS], isInitialized: true });
  loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
});
afterEach(() => { clearAiPrivacy(); });

describe('Move Smith’s AI Memory here', () => {
  it('closed, it only counts what may move: the move is worked out once it is opened', () => {
    planCalls.count = 0;
    render(<ThemeProvider theme={lightTheme}><SamProvider sam={sam}><LegacyMoveCard extended /></SamProvider></ThemeProvider>);
    const card = screen.getByRole('region', { name: 'Move Smith’s AI Memory here' });
    // Two memories, a letter and a saved chat (the reminder and the change record never move)
    expect(card).toHaveTextContent('4 entries from Smith’s AI Memory or saved chats may move into Juniper’s memory.');
    expect(card).not.toHaveTextContent('Found in Chronicles');
    // Entries changing while it's closed work nothing out
    useEntriesStore.setState({ decryptedEntries: [...ENTRIES, post(31, 1, '<p>Another day</p>')] });
    expect(planCalls.count).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show what moves' }));
    expect(planCalls.count).toBe(1);
    expect(card).toHaveTextContent('Found in Chronicles: 2 memories, 1 letter and 1 saved chat.');
  });

  it('says what it found and what stays; nothing moves before the tap', async () => {
    view();
    const card = screen.getByRole('region', { name: 'Move Smith’s AI Memory here' });
    expect(card).toHaveTextContent('Found in Chronicles: 2 memories, 1 letter and 1 saved chat.');
    expect(card).toHaveTextContent('1 reminder and 1 change record stay in Chronicles.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move' })).toBeEnabled());
    expect(importLegacy).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Remove the old topics' })).not.toBeInTheDocument();
  });

  it('Standard: says to turn Extended on first, and offers no Move', () => {
    useAssistantStore.setState({ settings: { name: 'Juniper', mode: 'standard' } });
    view(false);
    expect(screen.getByText(/Turn Extended Juniper on first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument();
    expect(sam.store.status).not.toHaveBeenCalled();
  });

  it('no AI tables yet: says so, and offers no Move', async () => {
    sam = fakeSam(false);
    view();
    expect(await screen.findByText(/memory isn’t set up for this account yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument();
  });

  it('nothing of Smith’s: no card', () => {
    useEntriesStore.setState({ decryptedEntries: [post(30, 1, '<p>An ordinary day</p>')] });
    const { container } = view();
    expect(container).toBeEmptyDOMElement();
  });

  it('Move hands the parsed plan to importLegacy and shows what moved, and what didn’t by entry', async () => {
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
    await waitFor(() => expect(importLegacy).toHaveBeenCalledTimes(1));
    const batch = importLegacy.mock.calls[0][0] as LegacyImportBatch;
    expect(batch.memories.map(item => item.entryId).sort()).toEqual([10, 11]);
    expect(batch.letters.map(item => item.entryId)).toEqual([15]);
    expect(batch.conversations).toMatchObject([{ entryId: 20, turns: [{ role: 'person', content: 'Morning.' }, { role: 'assistant', content: 'Good morning.' }] }]);
    expect(await screen.findByText('Moved 2 memories and 1 conversation.')).toBeInTheDocument();
    const notMoved = screen.getByRole('list', { name: 'Not moved' });
    expect(within(notMoved).getByText(/“Dear you”: The AI store answered 500/)).toBeInTheDocument();
    // Nothing in Chronicles has changed
    expect(api.deleteMany).not.toHaveBeenCalled();
    expect(api.deleteTopic).not.toHaveBeenCalled();
  });

  it('Remove asks first, then deletes only the moved entries and only the topics left empty', async () => {
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the old topics' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove the old topics?' });
    expect(dialog).toHaveTextContent('Deletes the 3 moved entries from Chronicles and the topics that are left empty. Reminders and change records stay.');
    expect(api.deleteMany).not.toHaveBeenCalled();

    // Cancel: nothing deleted
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.deleteMany).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove the old topics' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteMany).toHaveBeenCalledTimes(1));
    // The letter didn't move, so it stays; so do the reminder and the change record
    expect((api.deleteMany.mock.calls[0][0] as number[]).sort()).toEqual([10, 11, 20]);
    // Saved Chats is empty now; AI Memory still holds the reminder and the change record; Smith letters the letter
    await waitFor(() => expect(api.deleteTopic).toHaveBeenCalledWith(5));
    expect(api.deleteTopic).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Removed 3 entries from Chronicles and the Saved Chats topic\./)).toBeInTheDocument();
    expect(screen.getByText(/Kept AI Memory and Smith letters: something is still in them\./)).toBeInTheDocument();
  });
});
