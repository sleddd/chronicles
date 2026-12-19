import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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

import { AssistantView } from '@/views/AssistantView';
import { AssistantModeSwitch } from '@/components/organisms/AssistantModeSwitch';
import { SamProvider } from '@/hooks/useSam';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';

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
  conversation: vi.fn(async () => ({ id: 'c1', title: 'The move', recap: 'Boxes and dates', app: 'chronicles-web' as const, startedAt: '2026-12-01T00:00:00Z', lastTurnAt: null, turns: [] })),
  dailySummary: vi.fn(async () => ({ ok: true, tidied: [] })),
  endConversation: vi.fn(),
  systemPrompt: vi.fn(async () => ""),
});
let sam: Sam;

const view = (ui: React.ReactNode) => render(
  <ThemeProvider theme={lightTheme}><MemoryRouter><SamProvider sam={sam}>{ui}</SamProvider></MemoryRouter></ThemeProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  order = [];
  sam = fakeSam();
  settings.current = { name: 'Juniper', mode: 'standard' };
  settings.save.mockImplementation(async (change: Record<string, unknown>) => { order.push(`save:${String(change.mode)}`); });
  resetAssistantStore();
});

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

  it('Standard: only what Extended adds and the switch — no tabs, nothing read from the AI store', () => {
    setMode('standard');
    view(<AssistantView />);
    expect(screen.getByText('What Extended Juniper adds')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Extended Juniper' })).not.toBeChecked();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(sam.store.userSummary).not.toHaveBeenCalled();
    expect(sam.store.memories).not.toHaveBeenCalled();
    // Usage is kept in Standard too
    expect(screen.getByTestId('usage')).toBeInTheDocument();
  });

  it('Extended: Summary, Memories, Conversations and Letters', async () => {
    setMode('extended');
    view(<AssistantView />);
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Summary', 'Memories', 'Conversations', 'Letters']);
    expect(await screen.findByText('Busy month, moving soon.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update now' })); });
    expect(sam.dailySummary).toHaveBeenCalledWith({ force: true });

    fireEvent.click(screen.getByRole('tab', { name: 'Memories' }));
    expect(await screen.findByText('Moving to Leeds in March')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Critical' })).toHaveTextContent('Allergic to penicillin');
  });

  it('a memory edited here is saved as the person’s, over the version it was', async () => {
    setMode('extended');
    view(<AssistantView />);
    fireEvent.click(screen.getByRole('tab', { name: 'Memories' }));
    await screen.findByText('Allergic to penicillin');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'Allergic to penicillin and amoxicillin' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sam.store.saveMemory).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Allergic to penicillin and amoxicillin', kind: 'critical', editedByPerson: true }),
      { id: 'm2', version: 3 },
    );
  });

  it('deleting a conversation offers to delete the memories it produced', async () => {
    setMode('extended');
    view(<AssistantView />);
    fireEvent.click(screen.getByRole('tab', { name: 'Conversations' }));
    const row = await screen.findByRole('button', { name: /The move/ });
    await act(async () => { fireEvent.click(row); });
    fireEvent.click(screen.getByRole('button', { name: 'Delete conversation' }));
    fireEvent.click(screen.getByLabelText('Also delete the memories it produced'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(sam.store.deleteConversation).toHaveBeenCalledWith('c1', { withMemories: true });
  });
});

describe('the Standard / Extended switch', () => {
  it('turning it on makes the AI tables first, then saves Extended', async () => {
    setMode('standard');
    view(<AssistantModeSwitch />);
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' })); });
    await waitFor(() => expect(order).toEqual(['enable', 'save:extended']));
    expect(settings.save).toHaveBeenCalledWith(expect.objectContaining({ mode: 'extended', extendedSince: expect.any(String) }));
  });

  it('a failed enable saves nothing', async () => {
    setMode('standard');
    (sam.store.enable as any).mockRejectedValue(new Error('offline'));
    view(<AssistantModeSwitch />);
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Extended Juniper' })); });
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
});
