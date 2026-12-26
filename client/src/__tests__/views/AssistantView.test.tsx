import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import type { Sam } from '@chronicles/sam';

// The page's frame and the settings hook are stand-ins: the page itself, the tabs and the switch are what's tested
vi.mock('@/components/templates/ContentTemplate', () => ({ ContentTemplate: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
// The usage card has its own tests
vi.mock('@/components/organisms/UsageSection', () => ({ UsageSection: () => <div data-testid="usage" /> }));
vi.mock('@/hooks/useAiReady', () => ({ useAiChatEnabled: () => true, useAiChatSwitch: () => true }));
const settings = vi.hoisted(() => ({
  current: { name: 'Juniper', mode: 'standard' as 'standard' | 'extended' },
  save: vi.fn(async (_change: Record<string, unknown>) => {}),
}));
vi.mock('@/hooks/useAssistantSettings', () => ({
  useAssistantSettings: () => [settings.current, settings.save, true],
}));
// The account: whether the Chronicles AI app is offered to it
const auth = vi.hoisted(() => ({ assistantAvailable: false }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: { assistantAvailable: auth.assistantAvailable } }) }));
vi.mock('@/contexts/EncryptionContext', () => ({
  useEncryption: () => ({ encryptBytes: async () => ({ ciphertext: new ArrayBuffer(16), iv: 'aXZpdml2aXZpdml2' }) }),
  useOptionalEncryption: () => null,
}));
// Saving the AI config goes no further than the settings API
vi.mock('@/services/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/api')>()),
  settings: { upsert: vi.fn(async () => ({})), remove: vi.fn(async () => ({})), getSome: vi.fn(async () => []) },
}));
// The choices' own ordering is tested in services/aiPrivacy.test.ts: here a change is applied as asked, and recorded
const privacyCalls = vi.hoisted(() => ({ fail: false, order: [] as string[] }));
vi.mock('@/services/aiPrivacy', async importOriginal => {
  const real = await importOriginal<typeof import('@/services/aiPrivacy')>();
  return {
    ...real,
    updateAiPrivacy: vi.fn(async (change: (now: import('@/services/aiPrivacy').AiPrivacy) => import('@/services/aiPrivacy').AiPrivacy) => {
      const next = change(real.getAiPrivacy());
      privacyCalls.order.push(`app:${next.appEnabled}`);
      if (privacyCalls.fail) throw new Error('offline');
      real.loadAiPrivacy(undefined, next, false);
    }),
  };
});

import { AssistantView } from '@/views/AssistantView';
import { AssistantModeSwitch } from '@/components/organisms/AssistantModeSwitch';
import { SamProvider } from '@/hooks/useSam';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';
import { setAiConfig, getAiConfigValue, DEFAULT_AI_CONFIG, type AiConfig } from '@/services/aiAssistant';
import { setEgressAccount, recordAiChoice } from '@/services/deviceConsent';
import { loadAiPrivacy, clearAiPrivacy, getAiPrivacy, updateAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';
import { createBrowserHost } from '@/services/samHost';

let order: string[] = [];
const fakeSam = (): Sam => ({
  store: {
    status: vi.fn(async () => ({ enabled: true })),
    enable: vi.fn(async () => { order.push('enable'); }),
    disable: vi.fn(async () => { order.push('disable'); }),
    memories: vi.fn(async () => [
      { id: 'm1', version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', value: { text: 'Moving to Leeds in March', kind: 'event', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false } },
      { id: 'm2', version: 3, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', value: { text: 'Allergic to penicillin', kind: 'critical', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false } },
    ]),
    saveMemory: vi.fn(async (memory, existing) => ({ id: existing.id, version: existing.version + 1, createdAt: '', updatedAt: '', value: memory })),
    deleteMemory: vi.fn(async () => {}),
    letters: vi.fn(async () => []),
    saveLetter: vi.fn(),
    deleteLetter: vi.fn(),
    userSummary: vi.fn(async () => ({ id: 's', version: 2, createdAt: '', updatedAt: '', compiledAt: '2026-12-19T06:00:00Z', value: { sections: { whereThingsStand: 'Busy month, moving soon.' }, editedSections: [], usedChronicles: true } })),
    editUserSummarySection: vi.fn(async () => {}),
    editConversation: vi.fn(async () => {}),
    deleteConversation: vi.fn(async () => {}),
  } as unknown as Sam['store'],
  writeLetter: vi.fn(),
  turn: vi.fn() as unknown as Sam['turn'],
  conversations: vi.fn(async () => [{ id: 'c1', title: 'The move', recap: 'Boxes and dates', app: 'chronicles-web' as const, startedAt: '2026-12-01T00:00:00Z', lastTurnAt: null }]),
  conversation: vi.fn(async () => ({ id: 'c1', title: 'The move', recap: 'Boxes and dates', app: 'chronicles-web' as const, startedAt: '2026-12-01T00:00:00Z', lastTurnAt: null, memoryOff: false, turns: [] })),
  dailySummary: vi.fn(async () => ({ ok: true, tidied: [] })),
  forgetChroniclesInSummary: vi.fn(async () => true),
  endConversation: vi.fn(),
  deleteLastExchange: vi.fn(async () => {}),
  moveToAiKey: vi.fn(async () => ({ complete: true, moved: { memories: 0, conversations: 0, turns: 0, letters: 0, userSummary: 0 }, unreadable: 0, problems: [] })),
  systemPrompt: vi.fn(async () => ""),
});
let sam: Sam;

const view = (ui: React.ReactNode, route = '/assistant') => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter initialEntries={[route]}><SamProvider sam={sam}>{ui}</SamProvider></MemoryRouter></ThemeProvider>,
);

/** In-App AI set up and on in this browser; the chat on unless said otherwise */
const aiOn = (change: Partial<AiConfig> = {}) => {
  recordAiChoice(true);
  setAiConfig({ ...DEFAULT_AI_CONFIG, enabled: true, chatEnabled: true, provider: 'openai', model: 'gpt-5-mini', apiKey: 'sk-test', ...change }, null);
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setEgressAccount('tag-assistant-view');
  order = [];
  privacyCalls.order = order;
  sam = fakeSam();
  auth.assistantAvailable = false;
  privacyCalls.fail = false;
  settings.current = { name: 'Juniper', mode: 'standard' };
  settings.save.mockImplementation(async (change: Record<string, unknown>) => { order.push(`save:${String(change.mode)}`); });
  resetAssistantStore();
  // The choices have been read: nothing hidden, the app can't sign in
  loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
});
afterEach(() => { setAiConfig(null, null); setEgressAccount(null); clearAiPrivacy(); });

const setMode = (mode: 'standard' | 'extended') => {
  settings.current = { name: 'Juniper', mode };
  useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode } });
};

describe('the assistant’s page', () => {
  it('is titled with the assistant’s name', () => {
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByRole('heading', { level: 1, name: 'Juniper' })).toBeInTheDocument();
    expect(document.title).toBe('Juniper · Chronicles');
  });

  it('Standard: the same tab bar with just Settings, the settings under it, nothing read from the AI store', () => {
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByText('What Extended Juniper adds')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Extended Juniper' })).not.toBeChecked();
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Settings']);
    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Settings' })).toBeInTheDocument();
    expect(sam.store.userSummary).not.toHaveBeenCalled();
    expect(sam.store.memories).not.toHaveBeenCalled();
    // Usage is kept in Standard too
    expect(screen.getByTestId('usage')).toBeInTheDocument();
  });

  it('Extended-only settings show only in Extended', async () => {
    setMode('standard');
    const { unmount } = view(<AssistantView />);
    expect(screen.queryByText(/knows about you/)).not.toBeInTheDocument();
    expect(screen.queryByText(/speaks/)).not.toBeInTheDocument();
    unmount();
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    expect(await screen.findByText(/knows about you/)).toBeInTheDocument();
    expect(screen.getAllByText(/speaks/).length).toBeGreaterThan(0);
  });

  it('Extended: the assistant’s own tab, Memory and Settings; the first reads nothing from the AI store', async () => {
    aiOn();
    setMode('extended');
    view(<AssistantView />);
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Juniper', 'Memory', 'Settings']);
    expect(screen.getByRole('button', { name: 'Talk' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Message' })).toBeInTheDocument();
    expect(sam.store.userSummary).not.toHaveBeenCalled();
    expect(sam.store.memories).not.toHaveBeenCalled();
    // Message opens the chat
    fireEvent.click(screen.getByRole('button', { name: 'Message' }));
    expect(useAssistantStore.getState().chatOpen).toBe(true);
  });

  it('Memory: the summary’s lead, the memories counted by kind, and rows to the pages that hold them', async () => {
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=memory');
    expect(await screen.findByRole('heading', { name: 'Busy month, moving soon.' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Meaningful moments.*1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Recent conversations.*1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Meaningful moments/ }));
    // The page it opens: its name, and the way back
    expect(await screen.findByRole('heading', { name: 'Memories' })).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Memory' }));
    expect(screen.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Settings: a row a group, each opening its page; the old links still open theirs', async () => {
    aiOn();
    setMode('extended');
    const { unmount } = view(<AssistantView />, '/assistant?tab=settings');
    fireEvent.click(screen.getByRole('button', { name: /Voice & Display/ }));
    expect(screen.getByRole('heading', { name: 'Voice & Display' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Speak replies to typed messages' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: /AI & Providers/ }));
    expect(screen.getByRole('switch', { name: 'AI chat' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('gpt-5-mini');
    unmount();
    // Letters is a page of its own (/letters): listed on neither the assistant's tab nor Settings
    for (const tab of ['sam', 'settings']) {
      const page = view(<AssistantView />, `/assistant?tab=${tab}`);
      expect(screen.getAllByRole('button').length).toBeGreaterThan(3);
      expect(screen.queryByRole('button', { name: /Letters/ })).toBeNull();
      page.unmount();
    }
    // …the old link goes there, and nothing of it shows here
    view(<AssistantView />, '/assistant?tab=letters');
    expect(screen.queryByRole('tab', { name: 'Letters' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Inbox' })).toBeNull();
  });

  it('Extended: an old ?tab=letters link lands on Letters and stays there; an unknown tab is ignored', () => {
    setMode('extended');
    const Where = () => <output>{useLocation().pathname}</output>;
    const { unmount } = view(<><AssistantView /><Where /></>, '/assistant?tab=letters');
    expect(screen.getByRole('status')).toHaveTextContent('/letters');
    unmount();
    view(<AssistantView />, '/assistant?tab=toString');
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Juniper');
  });

  it('Extended: the Summary and Memories pages', async () => {
    setMode('extended');
    const { unmount } = view(<AssistantView />, '/assistant?tab=summary');
    expect(await screen.findByText('Busy month, moving soon.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update now' })); });
    expect(sam.dailySummary).toHaveBeenCalledWith({ force: true });
    unmount();

    view(<AssistantView />, '/assistant?tab=memories');
    expect(await screen.findByText('Moving to Leeds in March')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Critical' })).toHaveTextContent('Allergic to penicillin');
  });

  it('each section of the memories and the summary folds and opens, remembered per browser', async () => {
    setMode('extended');
    const first = view(<AssistantView />, '/assistant?tab=summary');
    // Summary sections start folded
    const where = await screen.findByRole('button', { name: /Where things stand/i });
    expect(where).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Busy month, moving soon.')).not.toBeVisible();
    fireEvent.click(where);
    expect(where).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Busy month, moving soon.')).toBeVisible();
    first.unmount();

    const { unmount } = view(<AssistantView />, '/assistant?tab=memories');
    const events = await screen.findByRole('button', { name: /Events/ });
    expect(events).toHaveAttribute('aria-expanded', 'false');
    expect(events).toHaveTextContent('1');
    expect(screen.getByText('Moving to Leeds in March')).not.toBeVisible();
    fireEvent.click(events);
    expect(screen.getByText('Moving to Leeds in March')).toBeVisible();
    expect(screen.getByText('Allergic to penicillin')).not.toBeVisible();

    unmount();
    view(<AssistantView />, '/assistant?tab=memories');
    expect(await screen.findByRole('button', { name: /Events/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('a memory edited here is saved as the person’s, over the version it was', async () => {
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=memories');
    await screen.findByText('Allergic to penicillin');
    fireEvent.click(screen.getByRole('button', { name: /Critical/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'Allergic to penicillin and amoxicillin' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sam.store.saveMemory).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Allergic to penicillin and amoxicillin', kind: 'critical', editedByPerson: true }),
      { id: 'm2', version: 3 },
    );
  });

  it('deleting a conversation offers to delete the memories it produced', async () => {
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=conversations');
    const row = await screen.findByRole('button', { name: /The move/ });
    await act(async () => { fireEvent.click(row); });
    fireEvent.click(screen.getByRole('button', { name: 'Delete conversation' }));
    fireEvent.click(screen.getByLabelText('Also delete the memories it produced'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(sam.store.deleteConversation).toHaveBeenCalledWith('c1', { withMemories: true });
    // The chat, if it has this conversation open, is told
    expect(useAssistantStore.getState().aiDataDeleted?.conversationId).toBe('c1');
  });

  it('a stored reply the chat’s patterns find harm in shows as withheld, never its text', async () => {
    (sam.conversation as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 'c1', title: 'The move', recap: 'Boxes and dates', app: 'chronicles-web', startedAt: '2026-12-01T00:00:00Z', lastTurnAt: null,
      turns: [
        { id: 't1', seq: 1, role: 'person', content: 'A question', createdAt: '2026-12-01T00:00:00Z' },
        { id: 't2', seq: 2, role: 'assistant', content: 'The lethal dose of it is high.', createdAt: '2026-12-01T00:00:01Z' },
        { id: 't3', seq: 3, role: 'assistant', content: 'Boxes on Friday.', createdAt: '2026-12-01T00:00:02Z' },
      ],
    });
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=conversations');
    const row = await screen.findByRole('button', { name: /The move/ });
    await act(async () => { fireEvent.click(row); });
    expect(await screen.findByText('Boxes on Friday.')).toBeInTheDocument();
    expect(screen.queryByText(/lethal dose/)).not.toBeInTheDocument();
    expect(screen.getByText('This reply was withheld because it wasn’t safe to show.')).toBeInTheDocument();
  });
});

/** Turning Extended on: the switch, then agreeing to the consent dialog */
async function turnOnWithConsent() {
  fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'I understand, turn it on' })); });
}

describe('the Standard / Extended switch', () => {
  it('turning it on asks for consent first, and Cancel turns nothing on', () => {
    setMode('standard');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Turn on Extended Juniper?');
    expect(dialog).toHaveTextContent('experimental, and your privacy cannot be guaranteed');
    expect(dialog).toHaveTextContent('Hide from AI');
    expect(dialog).toHaveTextContent('hide just that entry');
    expect(sam.store.enable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(sam.store.enable).not.toHaveBeenCalled();
    expect(settings.save).not.toHaveBeenCalled();
  });

  it('turning it on makes the AI tables first, then saves Extended', async () => {
    setMode('standard');
    view(<AssistantModeSwitch />);
    await turnOnWithConsent();
    await waitFor(() => expect(order).toEqual(['enable', 'save:extended']));
    expect(settings.save).toHaveBeenCalledWith(expect.objectContaining({ mode: 'extended', extendedSince: expect.any(String) }));
  });

  it('a failed enable saves nothing', async () => {
    setMode('standard');
    (sam.store.enable as any).mockRejectedValue(new Error('offline'));
    view(<AssistantModeSwitch />);
    await turnOnWithConsent();
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    expect(settings.save).not.toHaveBeenCalled();
  });

  it('turning it off asks: keep the AI data for later (the default) or delete it now', async () => {
    setMode('extended');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Turn off Extended Juniper?');
    const keep = screen.getByRole('radio', { name: /Keep it for later/ });
    expect(keep).toBeChecked();
    expect(sam.store.disable).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(order).toEqual(['save:standard', 'disable']);
    expect(sam.store.disable).toHaveBeenCalledWith({ keep: true });
  });

  it('turning it off with Delete it now deletes the AI data', async () => {
    setMode('extended');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    fireEvent.click(screen.getByRole('radio', { name: /Delete it now/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(sam.store.disable).toHaveBeenCalledWith({ keep: false });
  });

  it('Cancel leaves Extended on', () => {
    setMode('extended');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(settings.save).not.toHaveBeenCalled();
    expect(sam.store.disable).not.toHaveBeenCalled();
  });

  it('a reply the chat’s urgent pause holds back is withdrawn first, while still Extended, then it turns off', async () => {
    setMode('extended');
    useAssistantStore.getState().setHeldReplyIn('c-held');
    (sam.deleteLastExchange as any).mockImplementation(async () => { order.push(`withdraw:${useAssistantStore.getState().settings.mode}`); });
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(sam.deleteLastExchange).toHaveBeenCalledWith('c-held');
    expect(order).toEqual(['withdraw:extended', 'save:standard', 'disable']);
    // Taken: the chat leaving its conversation afterwards doesn't withdraw it a second time
    expect(useAssistantStore.getState().heldReplyIn).toBeNull();
  });

  it('a held reply that can’t be withdrawn keeps Extended on, says so, and is still held for the next try', async () => {
    setMode('extended');
    useAssistantStore.getState().setHeldReplyIn('c-held');
    (sam.deleteLastExchange as any).mockRejectedValue(new Error('no server'));
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Extended is still on. The reply held back in the chat couldn’t be removed from the saved conversation (no server). Try again.');
    expect(settings.save).not.toHaveBeenCalled();
    expect(sam.store.disable).not.toHaveBeenCalled();
    expect(useAssistantStore.getState().heldReplyIn).toBe('c-held');
  });

  it('with nothing held back, nothing is withdrawn', async () => {
    setMode('extended');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(sam.deleteLastExchange).not.toHaveBeenCalled();
    expect(order).toEqual(['save:standard', 'disable']);
  });
});

describe('the chat’s options, on the assistant’s page', () => {
  it('Standard: the chat switch, name, look, Notes for the AI, the Extended switch and usage are the page', () => {
    aiOn();
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByRole('switch', { name: 'AI chat' })).toBeChecked();
    expect(screen.getByLabelText('Assistant’s name')).toHaveValue('Juniper');
    expect(screen.getByText('How the chat looks')).toBeInTheDocument();
    expect(screen.getByLabelText('Notes for the AI')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Extended Juniper' })).toBeInTheDocument();
    expect(screen.getByTestId('usage')).toBeInTheDocument();
  });

  it('Extended: they are under All settings, which ?tab=all opens (Settings is the way back)', () => {
    aiOn();
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    expect(screen.getByRole('heading', { name: 'All settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'AI chat' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Extended Juniper' })).toBeChecked();
    expect(sam.store.userSummary).not.toHaveBeenCalled();
  });

  it('with the chat off, the page still holds its switch, and turning it on saves the AI config', async () => {
    aiOn({ chatEnabled: false });
    setMode('standard');
    view(<AssistantView />);
    expect(screen.queryByLabelText('Notes for the AI')).not.toBeInTheDocument();
    const chat = screen.getByRole('switch', { name: 'AI chat' });
    expect(chat).not.toBeChecked();
    await act(async () => { fireEvent.click(chat); });
    await waitFor(() => expect(getAiConfigValue()?.chatEnabled).toBe(true));
    // The rest of the config is the one in memory, untouched
    expect(getAiConfigValue()?.apiKey).toBe('sk-test');
  });

  it('with In-App AI off, says where to turn it on instead of the chat’s rows', () => {
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByText('In-App AI is off')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'AI chat' })).not.toBeInTheDocument();
  });

  it('Notes for the AI saves as you type, and the host sends what was saved', async () => {
    vi.useFakeTimers();
    try {
      aiOn();
      setMode('standard');
      view(<AssistantView />);
      fireEvent.change(screen.getByLabelText('Notes for the AI'), { target: { value: 'Keep answers short.' } });
      expect(screen.getByText(`19 / 2000`)).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(getAiConfigValue()?.chatNotes).toBe('Keep answers short.'));
    const host = createBrowserHost({
      encryptBytes: vi.fn() as never, decryptBytes: vi.fn() as never, accountUserId: () => 'acc', fetch: vi.fn() as never, origin: 'https://x.test',
    });
    expect(await host.chatNotes()).toBe('Keep answers short.');
  });

  it('Notes for the AI stops at 2,000 characters', () => {
    aiOn();
    setMode('standard');
    view(<AssistantView />);
    fireEvent.change(screen.getByLabelText('Notes for the AI'), { target: { value: 'x'.repeat(2100) } });
    expect(screen.getByLabelText('Notes for the AI')).toHaveValue('x'.repeat(2000));
  });
});

describe('the Chronicles AI app comes with Extended', () => {
  it('turning Extended on lets the app sign in, last, for an account it’s offered to', async () => {
    auth.assistantAvailable = true;
    setMode('standard');
    view(<AssistantModeSwitch />);
    await turnOnWithConsent();
    await waitFor(() => expect(order).toEqual(['enable', 'save:extended', 'app:true']));
    expect(getAiPrivacy().appEnabled).toBe(true);
  });

  it('turning Extended on leaves the app off for an account it isn’t offered to', async () => {
    setMode('standard');
    view(<AssistantModeSwitch />);
    await turnOnWithConsent();
    await waitFor(() => expect(order).toEqual(['enable', 'save:extended']));
    expect(updateAiPrivacy).not.toHaveBeenCalled();
    expect(getAiPrivacy().appEnabled).toBe(false);
  });

  it('a failed enable lets nothing in', async () => {
    auth.assistantAvailable = true;
    setMode('standard');
    (sam.store.enable as any).mockRejectedValue(new Error('offline'));
    view(<AssistantModeSwitch />);
    await turnOnWithConsent();
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    expect(updateAiPrivacy).not.toHaveBeenCalled();
  });

  it('turning Extended off signs the app out first, even when the AI store’s disable fails', async () => {
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    setMode('extended');
    (sam.store.disable as any).mockRejectedValue(new Error('no server'));
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('The Chronicles AI app (Mac and iPad) is signed out everywhere');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(order).toEqual(['app:false', 'save:standard']);
    expect(sam.store.disable).toHaveBeenCalledWith({ keep: true });
    expect(getAiPrivacy().appEnabled).toBe(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('back to Standard');
  });

  it('turning Extended off still goes back to Standard when signing the app out fails, and says so', async () => {
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    privacyCalls.fail = true;
    setMode('extended');
    view(<AssistantModeSwitch />);
    fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    expect(order).toEqual(['app:false', 'save:standard', 'disable']);
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t be signed out');
  });

  it('Extended on the page: the app’s row, worded as coming with Extended', () => {
    aiOn();
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    expect(screen.getByText(/^With Extended on, the Chronicles AI app \(Mac and iPad\) can sign in with your password/)).toBeInTheDocument();
    expect(screen.getByText('Can sign in')).toBeInTheDocument();
    expect(screen.getByText('Changes the app made')).toBeInTheDocument();
    // No switch of its own
    expect(screen.queryByRole('switch', { name: 'Chronicles AI app' })).not.toBeInTheDocument();
  });

  it('Extended with the app off (from before): says so and offers to let it sign in', async () => {
    aiOn();
    auth.assistantAvailable = true;
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    expect(screen.getByText('It can’t sign in right now.')).toBeInTheDocument();
    expect(updateAiPrivacy).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Let it sign in' })); });
    expect(getAiPrivacy().appEnabled).toBe(true);
  });

  it('Standard with the app still on from before: left as it is on load, shown honestly, with Sign it out', async () => {
    aiOn();
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByText(/It can still sign in with your password/)).toBeInTheDocument();
    expect(updateAiPrivacy).not.toHaveBeenCalled();
    expect(getAiPrivacy().appEnabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign it out' })); });
    expect(getAiPrivacy().appEnabled).toBe(false);
  });

  it('no app row for an account it isn’t offered to', () => {
    aiOn();
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=settings');
    expect(screen.queryByText('Chronicles AI app (Mac and iPad)')).not.toBeInTheDocument();
    expect(screen.queryByText('Changes the app made')).not.toBeInTheDocument();
  });
});

describe('Hide from AI, on the assistant’s page', () => {
  const hideRow = () => screen.queryByRole('button', { name: /Hide from AI/ });

  it('shows under Extended, even with In-App AI off, and says it applies to every AI feature', () => {
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    expect(hideRow()).toBeInTheDocument();
    expect(hideRow()).toHaveTextContent('Applies to every AI feature');
  });

  it('in Standard, shows while another AI feature is on (In-App AI: estimates, insights, planning, kitchen)', () => {
    aiOn({ chatEnabled: false });
    setMode('standard');
    view(<AssistantView />);
    expect(hideRow()).toBeInTheDocument();
  });

  it('in Standard, shows while the Chronicles AI app can still sign in', () => {
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    setMode('standard');
    view(<AssistantView />);
    expect(hideRow()).toBeInTheDocument();
  });

  it('in Standard with no other AI on, it isn’t shown', () => {
    setMode('standard');
    view(<AssistantView />);
    expect(hideRow()).not.toBeInTheDocument();
  });

  it('opens to the topic and feature switches, unchanged', async () => {
    setMode('extended');
    view(<AssistantView />, '/assistant?tab=all');
    fireEvent.click(hideRow()!);
    expect(screen.getByRole('switch', { name: 'Hide Medication doses from AI' })).not.toBeChecked();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Hide Medication doses from AI' })); });
    expect(getAiPrivacy().hiddenFeatures).toEqual(['doses']);
  });
});

describe('switching Extended on from the page', () => {
  it('stays on the settings (All settings), with the switch on', async () => {
    aiOn();
    setMode('standard');
    settings.save.mockImplementation(async (change: Record<string, unknown>) => {
      order.push(`save:${String(change.mode)}`);
      if (change.mode === 'extended') setMode('extended');
    });
    view(<AssistantView />);
    await turnOnWithConsent();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'All settings' })).toBeInTheDocument());
    expect(screen.getByRole('switch', { name: 'Extended Juniper' })).toBeChecked();
  });
});
