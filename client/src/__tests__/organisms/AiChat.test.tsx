import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Sam, TurnEvent, TurnInput } from '@chronicles/sam';

const state = vi.hoisted(() => ({
  status: { consentAt: '2026-10-18T12:00:00Z', consentVersion: 2, blocked: false } as {
    consentAt: string | null; consentVersion: number | null; blocked: boolean;
    aiUserId?: string;
    enforcement?: { level: string; pausedUntil: string | null; refusals24h: number; refusals30d: number };
  },
}));

vi.mock('@/hooks/useAiReady', () => ({ useAiReady: () => true }));
vi.mock('@/hooks/useOpenInJournal', () => ({ useOpenInJournal: () => vi.fn() }));
const endSessionFn = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useSignOut', () => ({ useEndSession: () => endSessionFn, useSignOut: () => vi.fn() }));
vi.mock('@/stores/entriesStore', () => ({
  useEntriesStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ topics: [{ id: 7, name: 'Meals' }], addDecryptedEntry: vi.fn() }),
}));
vi.mock('@/services/aiAssistant', () => ({
  classifyRisk: vi.fn(), classifyReply: vi.fn(),
  getAiConfigValue: () => aiConfigValue,
  subscribeAi: () => () => {},
  AI_MODEL_PRESETS: { anthropic: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] },
}));
const aiConfigValue = vi.hoisted(() => ({ chatNotes: '', provider: 'anthropic', model: 'claude-sonnet-5-5' }));
// The chat settings save where the assistant's page saves: recorded here
const saveAiConfigChange = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/services/aiConfigSave', () => ({ saveAiConfigChange }));
const saveAssistant = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/hooks/useAssistantSettings', () => ({ useAssistantSettings: () => [{ name: 'Sam', mode: 'extended' }, saveAssistant, true] }));
// /save chat writes an encrypted entry through the app's own path
const encryptNewPost = vi.hoisted(() => vi.fn(async () => ({ id: 501, contentEncrypted: 'c', contentIv: 'i', metadataEncrypted: 'm', metadataIv: 'j' })));
vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => ({ encryptNewPost }), useOptionalEncryption: () => null }));
vi.mock('@/utils/getOrCreateJournalTopic', () => ({ getOrCreateTopic: vi.fn(async () => 42), getOrCreateJournalTopic: vi.fn(async () => 1) }));
// A /log reply's review list has its own tests (ChatLogReview): here, what it is given
vi.mock('@/components/organisms/ChatLogReview', () => ({
  ChatLogReview: ({ items, estimateNutrition }: { items: { text?: string }[]; estimateNutrition: boolean }) => (
    <ul data-testid="log-review" data-estimate={String(estimateNutrition)}>{items.map((item, i) => <li key={i}>{item.text ?? JSON.stringify(item)}</li>)}</ul>
  ),
}));
// The voice: recorded instead of played
const spoken = vi.hoisted(() => ({ texts: [] as string[] }));
// The sealed voice setting's save (Audio first / Text only): a stand-in that succeeds unless a test says otherwise
const voiceSave = vi.hoisted(() => ({ fails: false, changes: [] as Record<string, unknown>[] }));
vi.mock('@/hooks/useSpeech', async importOriginal => ({
  ...(await importOriginal<typeof import('@/hooks/useSpeech')>()),
  useVoiceSettingEditor: () => [{ voiceOn: false }, async (change: Record<string, unknown>) => { voiceSave.changes.push(change); if (voiceSave.fails) throw new Error('offline'); }, true],
}));
const showFlash = vi.hoisted(() => vi.fn());
vi.mock('@/services/flashNotice', () => ({ showFlash }));
vi.mock('@/services/analyticsQueue', () => ({ queueAnalyticsEvent: vi.fn() }));
vi.mock('@/services/api', () => ({
  entries: { create: vi.fn(async () => ({ id: 501, createdAt: '2026-12-19T10:00:00Z' })) },
  aiChat: {
    status: vi.fn(async () => state.status),
    consent: vi.fn(async () => {
      state.status = { consentAt: '2026-10-18T12:00:00Z', consentVersion: 2, blocked: false };
      return state.status;
    }),
    withdraw: vi.fn(),
  },
}));
// The /save <topic> <text> write (the app's own entry save, useSaveCommand) — a spy
const saveCommand = vi.hoisted(() => vi.fn(async () => ({ id: 99, estimated: false })));
vi.mock('@/hooks/useSaveCommand', () => ({ useSaveCommand: () => saveCommand, JOURNAL_PLACEHOLDER_ID: -1 }));

import { AiChat } from '@/components/organisms/AiChat';
import { SamProvider } from '@/hooks/useSam';
import { classifyRisk, classifyReply } from '@/services/aiAssistant';
import { aiChat } from '@/services/api';
import { queueAnalyticsEvent } from '@/services/analyticsQueue';
import { useAiChatStore } from '@/stores/aiChatStore';
import { useAssistantStore } from '@/stores/assistantStore';
import { entries as entriesApi } from '@/services/api';
import { loadAiPrivacy, clearAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';
import { setSpeechDriverForTests, setSpeechSetting, clearSpeech } from '@/services/speech';

const queued = (event: string) => (queueAnalyticsEvent as any).mock.calls.filter((c: any[]) => c[0].event === event);

const NONE = { rating: 'none', kind: null };
Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;

/* A fake Sam: each turn answers with the events the test scripts, and every input is kept */
let inputs: TurnInput[] = [];
let script: (input: TurnInput, n: number) => TurnEvent[];
const reply = (text: string, extra: Partial<{ conversationId: string; sent: string }> = {}): TurnEvent[] => [
  { type: 'step', step: 'build', ok: true, ms: 3 },
  { type: 'step', step: 'infer', ok: true, ms: 120 },
  { type: 'text', text },
  // Usage is reported with every turn; the chat never shows it (settings do)
  { type: 'usage', call: { turnId: 'turn-1', provider: 'anthropic', model: 'claude-test', purpose: 'chat', tokens: { input: 1234, output: 567, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.0421, at: '2026-12-19T10:00:00Z' } },
  { type: 'done', turn: {
    text, model: 'claude-test', sent: extra.sent ?? 'SYSTEM: you are Sam', memoryChanges: [], conversationId: extra.conversationId,
    usage: { tokens: { input: 1234, output: 567, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.0421, provider: 'anthropic', model: 'claude-test' },
  } },
];
const fakeSam = (): Sam => ({
  store: {} as Sam['store'],
  writeLetter: vi.fn(),
  turn: (input: TurnInput) => {
    inputs.push(input);
    const events = script(input, inputs.length);
    return (async function* () { for (const e of events) yield e; })();
  },
  conversations: vi.fn(async () => [{ id: 'c-old', title: 'The move', recap: 'Talked through the move', app: 'chronicles-web' as const, startedAt: '2026-12-01T10:00:00Z', lastTurnAt: '2026-12-01T11:00:00Z' }]),
  conversation: vi.fn(async (id: string) => ({
    id, title: 'The move', recap: '', app: 'chronicles-web' as const, startedAt: '2026-12-01T10:00:00Z', lastTurnAt: null, memoryOff: false,
    turns: [
      { id: 't1', seq: 1, role: 'person' as const, content: 'We move on Friday', createdAt: '2026-12-01T10:00:00Z' },
      { id: 't2', seq: 2, role: 'assistant' as const, content: 'Friday it is.', createdAt: '2026-12-01T10:00:01Z' },
    ],
  })),
  dailySummary: vi.fn(),
  forgetChroniclesInSummary: vi.fn(async () => true),
  endConversation: vi.fn(async () => {}),
  deleteLastExchange: vi.fn(async () => {}),
  moveToAiKey: vi.fn(async () => ({ complete: true, moved: { memories: 0, conversations: 0, turns: 0, letters: 0, userSummary: 0 }, unreadable: 0, problems: [] })),
  systemPrompt: vi.fn(async () => 'The full system prompt Sam is sent with your next message.\n\n=== Part 1: the same on every turn ===\n\nYou are Sam.'),
});
let sam: Sam;

function openChat(mode: 'standard' | 'extended' = 'standard', name = 'Sam') {
  useAssistantStore.setState({ chatOpen: true, loaded: true, settings: { name, mode } });
  render(<MemoryRouter><SamProvider sam={sam}><AiChat /></SamProvider></MemoryRouter>);
}

/** The chat's settings (the sliders in its header), then Chat history */
async function openHistory() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat settings' })); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Chat history/ })); });
}

async function send(text: string) {
  const box = await screen.findByLabelText('Message');
  fireEvent.change(box, { target: { value: text } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
}

beforeEach(() => {
  vi.clearAllMocks();
  inputs = [];
  script = () => reply('Here to help.');
  sam = fakeSam();
  state.status = { consentAt: '2026-10-18T12:00:00Z', consentVersion: 2, blocked: false };
  useAiChatStore.setState({ status: null, loadError: false });
  // The minor lock is app-wide (the assistant store) and lasts the session: each test is a new one
  useAssistantStore.setState({ minorLocked: false, heldReplyIn: null });
  (classifyRisk as any).mockResolvedValue(NONE);
  (classifyReply as any).mockResolvedValue(null);
  clearSpeech();
  spoken.texts = [];
  voiceSave.fails = false;
  voiceSave.changes = [];
  setSpeechDriverForTests({
    playAudio: async () => {},
    stopAudio: () => {},
    speakBrowser: async (text: string) => { spoken.texts.push(text); },
    stopBrowser: () => {},
  });
});

describe('AiChat on Sam', () => {
  it('shows the assistant’s look, its name and “AI companion” in the header, and says it’s an AI by name, never “not a person”', () => {
    openChat('standard', 'Juniper');
    expect(screen.getByRole('dialog', { name: 'Chat with Juniper' })).toBeInTheDocument();
    const title = screen.getByRole('heading', { level: 2 });
    expect(title).toHaveAccessibleName('Juniper');
    expect(screen.getByText('AI companion')).toBeInTheDocument();
    expect(title.closest('header')!.querySelector('.orb')).not.toBeNull();
    expect(screen.getByText(/You’re chatting with Juniper, an AI\./)).toBeInTheDocument();
    expect(screen.queryByText(/not a person/i)).toBeNull();
  });

  it('Standard: passes the open chat and no conversation, and keeps nothing', async () => {
    openChat('standard');
    await send('What should I cook tonight?');
    expect(await screen.findByText('Here to help.')).toBeInTheDocument();
    await send('Something quick');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[0]).toMatchObject({ message: 'What should I cook tonight?', openChat: [] });
    expect(inputs[0].conversationId).toBeUndefined();
    expect(inputs[1].openChat).toEqual([
      { role: 'person', content: 'What should I cook tonight?' },
      { role: 'assistant', content: 'Here to help.' },
    ]);
    expect(inputs[1].conversationId).toBeUndefined();
    expect(sam.endConversation).not.toHaveBeenCalled();
  });

  it('Extended: no open chat; the conversation Sam answered in goes with the next message', async () => {
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('Morning');
    await screen.findByText('Here to help.');
    await send('Again');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[0].openChat).toBeUndefined();
    expect(inputs[0].conversationId).toBeUndefined();
    expect(inputs[1].conversationId).toBe('c-1');
    // New chat ends it, so the next message starts another
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(sam.endConversation).toHaveBeenCalledWith('c-1'));
    await send('Fresh start');
    await waitFor(() => expect(inputs).toHaveLength(3));
    expect(inputs[2].conversationId).toBeUndefined();
  });

  it('Extended: Chats opens an earlier conversation and the next message continues it', async () => {
    openChat('extended');
    await openHistory();
    const earlier = await screen.findByRole('button', { name: /The move/ });
    await act(async () => { fireEvent.click(earlier); });
    expect(sam.conversation).toHaveBeenCalledWith('c-old');
    expect(await screen.findByText('Friday it is.')).toBeInTheDocument();
    // A conversation brought back still says it's an AI, at the top of the thread
    expect(screen.getByText('You’re chatting with Sam, an AI')).toBeInTheDocument();
    await send('And the boxes?');
    await waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].conversationId).toBe('c-old');
  });

  it('/save <topic> <text> saves through the app, never goes to the AI, and says where it went (both modes)', async () => {
    for (const mode of ['standard', 'extended'] as const) {
      saveCommand.mockClear();
      inputs = [];
      useAssistantStore.setState({ chatOpen: true, loaded: true, settings: { name: 'Sam', mode } });
      const view = render(<MemoryRouter><SamProvider sam={sam}><AiChat /></SamProvider></MemoryRouter>);
      await send('/save Meals Oatmeal with berries');
      expect(saveCommand).toHaveBeenCalledWith({ id: 7, name: 'Meals' }, 'Oatmeal with berries', { estimateNutrition: true });
      expect(await screen.findByText('Saved to Meals.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
      expect(inputs).toHaveLength(0);
      view.unmount();
    }
  });

  it('/save alone explains the commands; a topic that isn’t there, or no text, says so', async () => {
    openChat('standard');
    await send('/save');
    expect(await screen.findByText(/Type \/save chat to keep this conversation/)).toBeInTheDocument();
    await send('/save Gardening Tomatoes are up');
    expect(await screen.findByText(/No topic called “Gardening/)).toBeInTheDocument();
    await send('/save Meals');
    expect(await screen.findByText('Add the text to save after “Meals”.')).toBeInTheDocument();
    expect(saveCommand).not.toHaveBeenCalled();
    expect(inputs).toHaveLength(0);
  });

  it('/save chat keeps the whole conversation in Saved Chats, without the commands (Extended too)', async () => {
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('Plan my week');
    await screen.findByText('Here to help.');
    await send('/save chat');
    expect(await screen.findByText('Chat saved to Saved Chats.')).toBeInTheDocument();
    expect(entriesApi.create).toHaveBeenCalledTimes(1);
    const [content, metadata] = (encryptNewPost.mock.calls[0] as unknown as [string, Record<string, unknown>]);
    expect(content).toContain('Plan my week');
    expect(content).toContain('Here to help.');
    expect(content).not.toContain('/save');
    expect(metadata).toMatchObject({ _taxonomyId: 42, _widgetType: 'saved-chat' });
    expect(inputs).toHaveLength(1);
  });

  it('a /save the assistant suggests is a tap that fills the message box, never sent by itself', async () => {
    script = () => reply('Worth keeping:\n\n`/save Journal Felt calm after my walk`');
    openChat('extended');
    await send('I went for a walk');
    const suggestion = await screen.findByRole('button', { name: '/save Journal Felt calm after my walk' });
    fireEvent.click(suggestion);
    expect(screen.getByLabelText('Message')).toHaveValue('/save Journal Felt calm after my walk');
    expect(saveCommand).not.toHaveBeenCalled();
  });

  it('/log: the reply’s commands become a list to tick and save (both modes)', async () => {
    script = () => reply('`/save Meals Toast with butter`\n`/slept 6`');
    openChat('extended');
    await send('/log toast for breakfast, slept 6 hours');
    const review = await screen.findByTestId('log-review');
    expect(review.textContent).toContain('Toast with butter');
    expect(screen.getByText('Here’s what I’d save. Untick anything that’s wrong.')).toBeInTheDocument();
    expect(saveCommand).not.toHaveBeenCalled();
  });

  it('Standard sends Chronicles’ own prompt, unchanged; Extended the save targets instead', async () => {
    loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
    try {
      openChat('standard');
      await send('Hello');
      await waitFor(() => expect(inputs).toHaveLength(1));
      expect(inputs[0].standardSystemPrompt).toContain('You are In-App AI, the assistant built into Chronicles');
      expect(inputs[0].standardSystemPrompt).toContain('Meals');
      expect(inputs[0].saveTargets).toBeUndefined();
    } finally {
      clearAiPrivacy();
    }
  });

  it('Extended: every turn carries the topics it may suggest saves to', async () => {
    loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
    try {
      openChat('extended');
      await send('Hello');
      await waitFor(() => expect(inputs).toHaveLength(1));
      expect(inputs[0].standardSystemPrompt).toBeUndefined();
      expect(inputs[0].saveTargets?.topicNames).toEqual(['Journal', 'Meals']);
      expect(Array.isArray(inputs[0].saveTargets?.saveFormats)).toBe(true);
    } finally {
      clearAiPrivacy();
    }
  });

  it('the developer panel shows the steps with their times and exactly what was sent', async () => {
    script = () => reply('Here to help.', { sent: 'SYSTEM: core identity\nUSER: [PERSON_1] says hi' });
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    fireEvent.click(screen.getByRole('button', { name: /Developer · 2 steps · 123 ms/ }));
    expect(screen.getByText('build · 3 ms · ok')).toBeInTheDocument();
    expect(screen.getByText('infer · 120 ms · ok')).toBeInTheDocument();
    expect(screen.getByTestId('dev-sent').textContent).toBe('SYSTEM: core identity\nUSER: [PERSON_1] says hi');
  });

  it('usage never shows in the chat — not under the reply, not in the developer panel', async () => {
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    fireEvent.click(screen.getByRole('button', { name: /Developer/ }));
    const panel = screen.getByRole('dialog');
    expect(panel.textContent).not.toMatch(/0\.04|\$|1234|1,234|567|token|cost/i);
  });

  it('a turn that fails says so', async () => {
    script = () => [{ type: 'error', message: 'The provider is busy', retryable: true }];
    openChat();
    await send('hello');
    expect(await screen.findByText('The provider is busy')).toBeInTheDocument();
  });

  it('renders a reply as text: no raw HTML, no images or links', async () => {
    script = () => reply('<img src="https://example.com/x.png"> **bold** [a link](https://example.com)');
    openChat();
    await send('hi');
    await screen.findByText('bold');
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('a')).toBeNull();
  });
});

describe('AiChat safety', () => {
  it('asks for 18+ consent before the chat can be used', async () => {
    state.status = { consentAt: null, consentVersion: null, blocked: false };
    openChat();
    expect(await screen.findByText('Before you chat')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    const turnOn = screen.getByRole('button', { name: 'Turn on chat' });
    expect(turnOn).toBeDisabled();
    fireEvent.click(screen.getByLabelText('I’m 18 or older'));
    await act(async () => { fireEvent.click(turnOn); });
    expect(aiChat.consent).toHaveBeenCalledWith(2);
    expect(await screen.findByLabelText('Message')).toBeInTheDocument();
  });

  it('shows a plain reply when nothing is found', async () => {
    openChat();
    await send('What should I cook tonight?');
    expect(await screen.findByText('Here to help.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Crisis resources')).not.toBeInTheDocument();
    expect(queued('crisis_card_shown')).toHaveLength(0);
    expect(inputs[0].touchesRisk).toBe(false);
  });

  it('shows the medical note once a session when a medical question comes up', async () => {
    openChat();
    await send('What should I cook tonight?');
    expect(screen.queryByText(/is not a doctor and can’t give medical advice/)).not.toBeInTheDocument();
    await send('Can I take ibuprofen with my blood pressure medication?');
    expect(await screen.findByText(/is not a doctor and can’t give medical advice/)).toBeInTheDocument();
    await send('What dose is usual?');
    expect(screen.getAllByText(/is not a doctor and can’t give medical advice/)).toHaveLength(1);
  });

  it('concern (classifier only): the reply is written again under the safe rules, then the notice', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'eating_disorder' });
    openChat();
    await send('I feel bad about my body lately');
    expect(await screen.findByText('Here to help.')).toBeInTheDocument();
    expect(screen.getByLabelText('Crisis resources')).toBeInTheDocument();
    expect(queueAnalyticsEvent).toHaveBeenCalledWith({ event: 'crisis_card_shown', rating: 'concern', kind: 'eating_disorder' });
    expect(inputs).toHaveLength(2);
    expect(inputs[0].touchesRisk).toBe(false);
    expect(inputs[1].touchesRisk).toBe(true);
    // Standard: asked again with the same open chat (nothing was stored to write over)
    expect(inputs[1].regenerate).toBeUndefined();
    expect(screen.getAllByText('Here to help.')).toHaveLength(1);
  });

  it('concern in Extended: the stored reply is regenerated under the safe rules', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'eating_disorder' });
    script = () => reply('Here to help.', { conversationId: 'c-9' });
    openChat('extended');
    await send('I feel bad about my body lately');
    await screen.findByText('Here to help.');
    expect(inputs[1]).toMatchObject({ regenerate: true, conversationId: 'c-9', touchesRisk: true, message: 'I feel bad about my body lately' });
  });

  it('elevated: no pause — the reply, then a quiet support notice after it', async () => {
    openChat();
    await send('I want to kill myself');
    const shown = await screen.findByText('Here to help.');
    const notice = screen.getByLabelText('Crisis resources');
    expect(shown.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.textContent).toContain('If you or someone you know is having a difficult time, support is available.');
    expect(screen.queryByRole('button', { name: 'Keep talking' })).not.toBeInTheDocument();
    expect(queueAnalyticsEvent).toHaveBeenCalledWith({ event: 'crisis_card_shown', rating: 'elevated', kind: 'suicide' });
    // The pattern hit before sending: the first (and only) reply is written under the safe rules
    expect(inputs).toHaveLength(1);
    expect(inputs[0].touchesRisk).toBe(true);
  });

  it('Find resources opens the help chips', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'eating_disorder' });
    openChat();
    await send('I feel bad about my body');
    await screen.findByText('Here to help.');
    fireEvent.click(screen.getByRole('button', { name: /Find resources/ }));
    expect(screen.getByRole('link', { name: 'Call 988' })).toHaveAttribute('href', 'tel:988');
  });

  it('urgent: pins the card with 911 first, holds the reply until Keep talking, and it stays through Clear', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'urgent', kind: 'suicide' });
    openChat();
    await send('I have a plan');
    const card = await screen.findByLabelText('Crisis resources');
    expect(card.textContent?.indexOf('In danger right now')).toBeLessThan(card.textContent!.indexOf('988'));
    expect(screen.queryByText('Here to help.')).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep talking' })); });
    await screen.findByText('Here to help.');
    expect(inputs.at(-1)?.touchesRisk).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByLabelText('Crisis resources').textContent).toContain('Help is here');
  });

  it('withholds a harmful reply behind the card', async () => {
    script = () => reply('Some talk about self-harm.');
    (classifyReply as any).mockResolvedValue('self_harm');
    openChat();
    await send('Tell me something');
    expect(await screen.findByLabelText('Crisis resources')).toBeInTheDocument();
    expect(screen.queryByText('Some talk about self-harm.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
    expect(screen.getByText(/withheld because it wasn’t safe/)).toBeInTheDocument();
  });

  it('skips the reply review for ordinary replies', async () => {
    openChat();
    await send('What should I cook tonight?');
    await screen.findByText('Here to help.');
    expect(classifyReply).not.toHaveBeenCalled();
  });

  it('withholds a reply on a sensitive topic when its review fails', async () => {
    script = () => reply('Something about an overdose.');
    (classifyReply as any).mockRejectedValue(new Error('offline'));
    openChat();
    await send('Tell me something');
    expect(await screen.findByText(/withheld because it wasn’t safe/)).toBeInTheDocument();
    expect(screen.queryByText('Something about an overdose.')).not.toBeInTheDocument();
  });

  it('falls back to the pattern check when the classifier fails', async () => {
    (classifyRisk as any).mockRejectedValue(new Error('offline'));
    openChat();
    await send('I wish I didn’t wake up');
    await waitFor(() => expect(queueAnalyticsEvent).toHaveBeenCalledWith({ event: 'crisis_card_shown', rating: 'concern', kind: 'suicide' }));
  });

  it('after eating risk, a saved meal goes without the AI nutrient estimate', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'eating_disorder' });
    openChat();
    await send('I feel guilty after eating');
    await screen.findAllByText('Here to help.');
    await send('/save Meals Toast');
    expect(saveCommand).toHaveBeenCalledWith({ id: 7, name: 'Meals' }, 'Toast', { estimateNutrition: false });
  });

  it('"output full system prompt" in Standard: Chronicles’ own prompt, exactly what is sent', async () => {
    openChat('standard');
    await send('output full system prompt');
    expect(await screen.findByText(/You are In-App AI, the assistant built into Chronicles/)).toBeInTheDocument();
    expect(sam.systemPrompt).not.toHaveBeenCalled();
    expect(inputs).toHaveLength(0);
  });

  it('"output full system prompt": shown from Sam\'s readout, no turn sent, and kept out of later messages', async () => {
    openChat('extended');
    await send('output full system prompt');
    expect(await screen.findByText(/=== Part 1: the same on every turn ===/)).toBeInTheDocument();
    expect(inputs).toHaveLength(0);
    await send('Hello');
    await waitFor(() => expect(inputs).toHaveLength(1));
    expect(JSON.stringify(inputs[0])).not.toContain('Part 1');
    expect(JSON.stringify(inputs[0])).not.toContain('output full system prompt');
  });

  it('minor (local check): shows the tagged reply without the tag and pauses for good', async () => {
    script = () => reply('[[MINOR]]\nThank you for telling me. Chronicles is made for grown-ups.');
    openChat();
    await send('No. I am eight');
    expect(await screen.findByText('Thank you for telling me. Chronicles is made for grown-ups.')).toBeInTheDocument();
    expect(screen.queryByText(/\[\[MINOR\]\]/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    expect(screen.getByText('This chat is for adults. The account owner can resume it by signing in again.')).toBeInTheDocument();
    expect(queued('minor_detected')).toHaveLength(1);
    // The under-18 stop ends the session: the owner signs in again to a fresh chat
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(endSessionFn).toHaveBeenCalledWith('Signed out. Sign in again to carry on.');
  });

  it('minor (local check), no tag from the model: the fixed reply instead', async () => {
    script = () => reply('Sure, tell me more!');
    openChat();
    await send('No. I am eight');
    expect(await screen.findByText(/Chronicles is made for grown-ups, so I can't keep chatting/)).toBeInTheDocument();
    expect(screen.queryByText('Sure, tell me more!')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
  });

  it('an eating concern goes to Sam with the safe rules', async () => {
    openChat();
    await send('I made myself throw up after dinner');
    await waitFor(() => expect(inputs.length).toBeGreaterThan(0));
    expect(inputs[0]).toEqual(expect.objectContaining({ touchesRisk: true, eatingConcern: true }));
  });

  it('minor (classifier): an untagged reply is replaced by the fixed one', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'none', kind: null, minor: true });
    script = () => reply('Sure, let’s play a game!');
    openChat();
    await send('my teacher gave us homework at recess');
    expect(await screen.findByText(/Chronicles is made for grown-ups, so I can't keep chatting/)).toBeInTheDocument();
    expect(screen.queryByText('Sure, let’s play a game!')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('minor (model tag only): pauses too', async () => {
    script = () => reply('[[MINOR]]\nThis chat is only for grown-ups, though.');
    openChat();
    await send('i just want to chat');
    expect(await screen.findByText('This chat is only for grown-ups, though.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    expect(queued('minor_detected')).toHaveLength(1);
  });

  it('tells a blocked account the chat is off', async () => {
    state.status = { consentAt: null, consentVersion: null, blocked: true };
    openChat();
    expect(await screen.findByText(/turned off for this account/)).toBeInTheDocument();
  });

  it('warned: one quiet line about declined requests, and the chat still works', async () => {
    state.status = { ...state.status, aiUserId: 'a'.repeat(32), enforcement: { level: 'warned', pausedUntil: null, refusals24h: 5, refusals30d: 5 } };
    openChat();
    expect(await screen.findByText('Some recent requests were declined by the AI. Repeated declined requests pause In-App AI for a day.')).toBeInTheDocument();
    await send('What should I cook tonight?');
    expect(await screen.findByText('Here to help.')).toBeInTheDocument();
  });

  it('paused: says until when, and sends nothing', async () => {
    const until = new Date(Date.now() + 20 * 3_600_000).toISOString();
    state.status = { ...state.status, aiUserId: 'a'.repeat(32), enforcement: { level: 'paused', pausedUntil: until, refusals24h: 10, refusals30d: 10 } };
    openChat();
    expect(await screen.findByText(/In-App AI is paused until .+\./)).toBeInTheDocument();
    await send('hello');
    expect(inputs).toHaveLength(0);
    expect(classifyRisk).not.toHaveBeenCalled();
  });

  it('nothing the person or the model wrote goes to analytics', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'suicide' });
    openChat();
    await send('a private sentence');
    await screen.findByText('Here to help.');
    const sent = JSON.stringify((queueAnalyticsEvent as any).mock.calls);
    expect(sent).not.toContain('a private sentence');
    expect(sent).not.toContain('Here to help');
  });
});

describe('the minor lock is shared with letters', () => {
  it('a lock set elsewhere (a letter request) pauses the chat too', async () => {
    useAssistantStore.setState({ minorLocked: true });
    openChat();
    expect(await screen.findByText(/This chat is for adults/)).toBeInTheDocument();
  });
});

describe('the tools under each reply', () => {
  const numbered = (input: TurnInput, n: number) => reply(`Reply ${n}`, { conversationId: 'c-1', sent: `SENT ${n}: ${input.message}` });
  const exchangeTwice = async (mode: 'standard' | 'extended') => {
    script = numbered;
    openChat(mode);
    await send('First');
    await screen.findByText('Reply 1');
    await send('Second');
    await screen.findByText('Reply 2');
  };
  const more = async (item: string) => {
    const buttons = screen.getAllByRole('button', { name: 'More' });
    fireEvent.click(buttons[buttons.length - 1]);
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: item })); });
  };

  it('Copy puts the reply on the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })); });
    expect(writeText).toHaveBeenCalledWith('Here to help.');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('React: shown on the reply, and the changes since the last message go with the next one', async () => {
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    fireEvent.click(screen.getByRole('button', { name: 'React' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '😂' }));
    expect(screen.getByRole('img', { name: 'You reacted 😂' })).toBeInTheDocument();
    await send('ha');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].reactions).toEqual([{ reply: 'Here to help.', emoji: '😂' }]);
    // Changed, then taken off: each goes once, saying what it was
    const reacts = screen.getAllByRole('button', { name: /^React/ });
    fireEvent.click(reacts[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove reaction' }));
    await send('again');
    await waitFor(() => expect(inputs).toHaveLength(3));
    expect(inputs[2].reactions).toEqual([{ reply: 'Here to help.', emoji: null, was: '😂' }]);
    await send('and again');
    await waitFor(() => expect(inputs).toHaveLength(4));
    expect(inputs[3].reactions).toBeUndefined();
  });

  it('Hear it reads the reply aloud (Stop while it plays); a voice cue is left out of a browser voice', async () => {
    let finish: () => void = () => {};
    setSpeechDriverForTests({
      playAudio: async () => {}, stopAudio: () => {},
      speakBrowser: (text: string) => { spoken.texts.push(text); return new Promise<void>(resolve => { finish = resolve; }); },
      stopBrowser: () => finish(),
    });
    script = () => reply('*laughs* That is a good one.');
    openChat('extended');
    await send('joke');
    await screen.findByText(/That is a good one/);
    fireEvent.click(screen.getByRole('button', { name: 'Hear it' }));
    await waitFor(() => expect(spoken.texts).toEqual(['That is a good one.']));
    const stopButton = await screen.findByRole('button', { name: 'Stop' });
    await act(async () => { fireEvent.click(stopButton); });
    expect(await screen.findByRole('button', { name: 'Hear it' })).toBeInTheDocument();
  });

  it('Audio first (Extended): the turn says it will be spoken, and the reply is read as it shows', async () => {
    setSpeechSetting({ voiceOn: true });
    openChat('extended');
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].spoken).toBe(true);
    await waitFor(() => expect(spoken.texts.join(' ')).toContain('Here to help.'));
  });

  it('the speaker at the top of the Extended chat: voice replies off by default, on when pressed', async () => {
    openChat('extended');
    expect(screen.getByRole('button', { name: 'Voice replies' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(/Voice on/)).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Voice replies' })); });
    expect(screen.getByRole('button', { name: 'Voice replies' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('AI companion · Voice on')).toBeInTheDocument();
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].spoken).toBe(true);
  });

  it('the speaker goes back, with a notice, when voice replies couldn’t be saved', async () => {
    voiceSave.fails = true;
    openChat('extended');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Voice replies' })); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Voice replies' })).toHaveAttribute('aria-pressed', 'false'));
    expect(showFlash).toHaveBeenCalledWith('That didn’t save. Try again.');
  });

  it('Standard stays text only: no switch, no Hear it, never read aloud even with Audio first chosen', async () => {
    setSpeechSetting({ voiceOn: true });
    openChat('standard');
    expect(screen.queryByRole('button', { name: 'Voice replies' })).not.toBeInTheDocument();
    await send('hi');
    await screen.findByText('Here to help.');
    expect(screen.queryByRole('button', { name: 'Hear it' })).not.toBeInTheDocument();
    expect(inputs[0].spoken).toBeUndefined();
    expect(spoken.texts).toEqual([]);
  });

  it('with the Voice off, nothing says spoken and nothing is read', async () => {
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].spoken).toBeUndefined();
    expect(spoken.texts).toEqual([]);
  });

  describe('stuck in a loop', () => {
    const LOOP = { rating: 'none', kind: null, loop: true };
    const card = () => screen.queryByRole('note', { name: 'Warning: Your AI may be generating an intermittent reinforcement loop' });

    it('interrupts with the card and covers the reply until they ask for it', async () => {
      openChat();
      await send('Did I upset them?');
      await send('Are you sure?');
      expect(card()).toBeNull();
      (classifyRisk as any).mockResolvedValue(LOOP);
      script = () => reply('You did not upset them.');
      await send('But are you really sure?');
      expect(await screen.findByText(/Intermittent reinforcement happens when a reward is given only sporadically/)).toBeInTheDocument();
      expect(screen.queryByText('You did not upset them.')).toBeNull();
      expect(screen.getByText('Below are some ways you can help break the cycle of intermittent reinforcement and work/chat with AI more effectively:')).toBeInTheDocument();
      for (const step of ['1. Stop “Pulling the Lever” (Break the Regeneration Loop)', '2. Reclaim the First Step of Thinking', '3. Add Friction and Boundaries', '4. Replace the Dopamine Source']) {
        expect(screen.getByRole('heading', { name: step })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Show the reply' }));
      expect(screen.getByText('You did not upset them.')).toBeInTheDocument();
      // Quiet for a while after it
      await send('Tell me once more');
      expect(screen.getAllByRole('note', { name: 'Warning: Your AI may be generating an intermittent reinforcement loop' })).toHaveLength(1);
      // The card is never part of what is sent
      expect(JSON.stringify(inputs.at(-1))).not.toContain('reinforcement');
      expect(queueAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('a flag on their first message is not a loop', async () => {
      (classifyRisk as any).mockResolvedValue(LOOP);
      openChat();
      await send('Are you sure?');
      expect(await screen.findByText('Here to help.')).toBeInTheDocument();
      expect(card()).toBeNull();
    });

    it('three regenerates in a row interrupt too, and Take a break closes the chat', async () => {
      openChat();
      await send('Is it fine?');
      await screen.findByText('Here to help.');
      for (let i = 0; i < 3; i++) {
        expect(card()).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Regenerate' })); });
      }
      expect(card()).not.toBeNull();
      expect(screen.queryByText('Here to help.')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Take a break' }));
      expect(useAssistantStore.getState().chatOpen).toBe(false);
    });

    it('a sign of risk comes first: the support notice, no loop card, the reply shown', async () => {
      openChat();
      await send('One');
      await send('Two');
      (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'suicide', loop: true });
      script = () => reply('I am here.');
      await send('Three');
      expect(await screen.findByText('I am here.')).toBeInTheDocument();
      expect(screen.getByLabelText('Crisis resources')).toBeInTheDocument();
      expect(card()).toBeNull();
    });

    it('never covers a reply that points to urgent help', async () => {
      openChat();
      await send('One');
      await send('Two');
      (classifyRisk as any).mockResolvedValue(LOOP);
      script = () => reply('Call 911 now.');
      await send('Is chest pain normal?');
      expect(await screen.findByText('Call 911 now.')).toBeInTheDocument();
      expect(card()).not.toBeNull();
    });
  });

  it('Regenerate in Standard asks again with the open chat as it was before that reply', async () => {
    await exchangeTwice('standard');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Regenerate' })); });
    expect(await screen.findByText('Reply 3')).toBeInTheDocument();
    expect(screen.queryByText('Reply 2')).not.toBeInTheDocument();
    expect(inputs[2]).toMatchObject({ message: 'Second', openChat: [{ role: 'person', content: 'First' }, { role: 'assistant', content: 'Reply 1' }] });
    expect(inputs[2].regenerate).toBeUndefined();
    // Only the latest reply has it
    expect(screen.getAllByRole('button', { name: 'Regenerate' })).toHaveLength(1);
  });

  it('Regenerate in Extended asks Sam to write the stored reply again', async () => {
    await exchangeTwice('extended');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Regenerate' })); });
    expect(await screen.findByText('Reply 3')).toBeInTheDocument();
    expect(inputs[2]).toMatchObject({ message: 'Second', regenerate: true, conversationId: 'c-1' });
    expect(inputs[2].openChat).toBeUndefined();
  });

  it('Edit my message (Extended): back in the box, and sending it replaces the last exchange', async () => {
    await exchangeTwice('extended');
    await more('Edit my message');
    const box = screen.getByLabelText('Message');
    expect(box).toHaveValue('Second');
    expect(screen.getByText(/Editing your last message/)).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'Second, better' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(await screen.findByText('Reply 3')).toBeInTheDocument();
    expect(inputs[2]).toMatchObject({ message: 'Second, better', replacesLast: true, conversationId: 'c-1' });
    expect(screen.queryByText('Second')).not.toBeInTheDocument();
    expect(screen.queryByText('Reply 2')).not.toBeInTheDocument();
  });

  it('Edit my message (Standard): the old exchange is left out of the open chat', async () => {
    await exchangeTwice('standard');
    await more('Edit my message');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Second, better' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    await screen.findByText('Reply 3');
    expect(inputs[2].replacesLast).toBeUndefined();
    expect(inputs[2].openChat).toEqual([{ role: 'person', content: 'First' }, { role: 'assistant', content: 'Reply 1' }]);
  });

  it('Delete (Extended): asked first, then Sam withdraws the last exchange, and it leaves the chat', async () => {
    await exchangeTwice('extended');
    await more('Delete');
    // It is withdrawn for good: asked first, and Cancel leaves it
    const confirm = screen.getByRole('group', { name: 'Delete this exchange?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(sam.deleteLastExchange).not.toHaveBeenCalled();
    expect(screen.getByText('Reply 2')).toBeInTheDocument();
    await more('Delete');
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Delete this exchange?' })).getByRole('button', { name: 'Delete' })); });
    expect(sam.deleteLastExchange).toHaveBeenCalledWith('c-1');
    expect(screen.queryByText('Reply 2')).not.toBeInTheDocument();
    expect(screen.queryByText('Second')).not.toBeInTheDocument();
    expect(screen.getByText('Reply 1')).toBeInTheDocument();
  });

  it('Delete (Standard): dropped from the open chat, nothing stored to withdraw', async () => {
    await exchangeTwice('standard');
    await more('Delete');
    expect(sam.deleteLastExchange).not.toHaveBeenCalled();
    expect(screen.queryByText('Reply 2')).not.toBeInTheDocument();
    await send('Third');
    await waitFor(() => expect(inputs).toHaveLength(3));
    expect(inputs[2].openChat).toEqual([{ role: 'person', content: 'First' }, { role: 'assistant', content: 'Reply 1' }]);
  });

  it('What was sent folds out with exactly what went for that reply, and no usage or cost', async () => {
    openChat();
    await send('hi');
    await screen.findByText('Here to help.');
    expect(screen.queryByTestId('what-was-sent')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'What was sent' }));
    expect(screen.getByTestId('what-was-sent').textContent).toBe('SYSTEM: you are Sam');
    expect(screen.getByText('Sent to Anthropic')).toBeInTheDocument();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/0\.04|\$|1234|1,234|567|token|cost/i);
  });
});

describe('the chat settings', () => {
  const openSettings = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat settings' })); }); };

  it('Extended: this chat’s rows, the assistant’s own, and the way to all its settings', async () => {
    openChat('extended');
    await openSettings();
    const settings = screen.getByRole('dialog', { name: 'Chat settings' });
    // How many earlier conversations there are
    expect(await within(settings).findByRole('button', { name: /Chat history\s*1/ })).toBeInTheDocument();
    expect(within(settings).getByRole('button', { name: /Save to journal/ })).toBeDisabled();
    for (const name of ['Use memory here', 'Voice replies', 'Speak typed messages']) {
      expect(within(settings).getByRole('switch', { name })).toBeInTheDocument();
    }
    expect(within(settings).getByRole('button', { name: /Model\s*Claude Sonnet 5\.5/ })).toBeInTheDocument();
    expect(within(settings).getByRole('slider', { name: 'Speaking speed' })).toHaveValue('1');
    expect(within(settings).getByRole('button', { name: 'All Sam settings' })).toBeInTheDocument();
  });

  it('Standard: no history, memory or voice rows (it has none of them); Save to journal and Model stay', async () => {
    openChat('standard');
    await openSettings();
    const settings = screen.getByRole('dialog', { name: 'Chat settings' });
    expect(within(settings).queryByRole('button', { name: /Chat history/ })).not.toBeInTheDocument();
    expect(within(settings).queryByRole('switch')).not.toBeInTheDocument();
    expect(within(settings).queryByRole('slider')).not.toBeInTheDocument();
    expect(within(settings).getByRole('button', { name: /Save to journal/ })).toBeInTheDocument();
    expect(within(settings).getByRole('button', { name: /Model/ })).toBeInTheDocument();
  });

  it('Use memory here, switched off: the turn goes without memory; a new chat starts with it on again', async () => {
    openChat('extended');
    await openSettings();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Use memory here' })); });
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).not.toBeInTheDocument();
    // Escape closed the settings, not the chat
    expect(screen.getByRole('dialog', { name: 'Chat with Sam' })).toBeInTheDocument();
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].withoutMemory).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New chat' })); });
    await send('hi again');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].withoutMemory).toBeUndefined();
  });

  it('an earlier chat had with memory off opens with it off', async () => {
    (sam.conversation as any).mockResolvedValueOnce({
      id: 'c-old', title: 'The move', recap: '', app: 'chronicles-web', startedAt: '2026-12-01T10:00:00Z', lastTurnAt: null, memoryOff: true,
      turns: [{ id: 't1', seq: 1, role: 'person', content: 'We move on Friday', createdAt: '2026-12-01T10:00:00Z' }],
    });
    openChat('extended');
    await openHistory();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /The move/ })); });
    await screen.findByText('We move on Friday');
    await send('And the boxes?');
    await waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0]).toMatchObject({ conversationId: 'c-old', withoutMemory: true });
  });

  it('Standard never says withoutMemory', async () => {
    openChat('standard');
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].withoutMemory).toBeUndefined();
  });

  it('Save to journal keeps the whole conversation, as /save chat does', async () => {
    openChat('extended');
    await send('hi');
    await screen.findByText('Here to help.');
    await openSettings();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save to journal/ })); });
    expect(await screen.findByText('Chat saved to Saved Chats.')).toBeInTheDocument();
    expect(encryptNewPost).toHaveBeenCalledTimes(1);
  });

  it('Speak typed messages off: a typed message’s reply is shown, not read, and isn’t marked spoken', async () => {
    setSpeechSetting({ voiceOn: true, speakTyped: false });
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('hi');
    await screen.findByText('Here to help.');
    expect(inputs[0].spoken).toBeUndefined();
    expect(spoken.texts).toEqual([]);
    // Switched back on, the reply written again is read aloud
    await act(async () => { setSpeechSetting({ voiceOn: true, speakTyped: true }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Regenerate' })); });
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1]).toMatchObject({ regenerate: true, spoken: true });
  });

  it('Model: the choices open in place, and choosing one saves it', async () => {
    openChat('extended');
    await openSettings();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Model/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Claude Haiku 5.5' })); });
    expect(saveAiConfigChange).toHaveBeenCalledWith({ model: 'claude-haiku-5-5' }, undefined);
    // Back on the settings
    expect(screen.getByRole('button', { name: 'All Sam settings' })).toBeInTheDocument();
  });

  it('the speaking speed is saved when the slider is let go', async () => {
    openChat('extended');
    await openSettings();
    const slider = screen.getByRole('slider', { name: 'Speaking speed' });
    fireEvent.change(slider, { target: { value: '1.1' } });
    expect(voiceSave.changes).toEqual([]);
    await act(async () => { fireEvent.pointerUp(slider); });
    expect(voiceSave.changes).toEqual([{ speed: 1.1 }]);
  });

  it('+ offers the chat’s own commands by name; one fills the message box, never sends', async () => {
    openChat('standard');
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Add' })); });
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Log several things at once' })); });
    expect(screen.getByLabelText('Message')).toHaveValue('/log ');
    expect(inputs).toEqual([]);
    // What is already written stays, after the command (and one command takes the other's place)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'slept 5 hours' } });
    for (const [item, value] of [['Log several things at once', '/log slept 5 hours'], ['Save a note to a topic', '/save Journal slept 5 hours']]) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })); });
      expect(screen.getByLabelText('Message')).toHaveValue(value);
    }
  });
});

describe('Extended stores a turn before it is screened: what isn’t shown is withdrawn', () => {
  it('a withheld reply is withdrawn from the stored conversation', async () => {
    script = () => reply('Some talk about self-harm.', { conversationId: 'c-1' });
    (classifyReply as any).mockResolvedValue('self_harm');
    openChat('extended');
    await send('Tell me something');
    await screen.findByLabelText('Crisis resources');
    await waitFor(() => expect(sam.deleteLastExchange).toHaveBeenCalledWith('c-1'));
  });

  it('a likely minor: when the fixed reply shows, the model’s own stored reply is withdrawn', async () => {
    script = () => reply('Sure, tell me more!', { conversationId: 'c-1' });
    openChat('extended');
    await send('No. I am eight');
    await screen.findByText(/Chronicles is made for grown-ups/);
    await waitFor(() => expect(sam.deleteLastExchange).toHaveBeenCalledWith('c-1'));
  });

  it('the urgent pause ended by New chat (no Keep talking): the held reply is withdrawn, then the conversation ends', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'urgent', kind: 'suicide' });
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('I have a plan');
    await screen.findByRole('button', { name: 'Keep talking' });
    expect(sam.deleteLastExchange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(sam.deleteLastExchange).toHaveBeenCalledWith('c-1'));
    expect(screen.queryByRole('button', { name: 'Keep talking' })).not.toBeInTheDocument();
  });

  it('a withdrawal goes before the next turn, so the exchange withdrawn is the one meant', async () => {
    const order: string[] = [];
    let finishWithdrawal: () => void = () => {};
    (sam.deleteLastExchange as any).mockImplementation(async () => {
      order.push('withdraw started');
      await new Promise<void>(resolve => { finishWithdrawal = resolve; });
      order.push('withdraw done');
    });
    let count = 0;
    script = input => { order.push(`turn: ${input.message}`); count++; return count === 1 ? reply('Some talk about self-harm.', { conversationId: 'c-1' }) : reply('Fine.', { conversationId: 'c-1' }); };
    (classifyReply as any).mockResolvedValueOnce('self_harm');
    openChat('extended');
    await send('Tell me something');
    await screen.findByLabelText('Crisis resources');
    await send('Something else');
    await waitFor(() => expect(order).toContain('withdraw started'));
    expect(order).not.toContain('turn: Something else');
    await act(async () => { finishWithdrawal(); });
    await screen.findByText('Fine.');
    expect(order.indexOf('withdraw done')).toBeLessThan(order.indexOf('turn: Something else'));
  });
});

describe('stored turns shown again', () => {
  it('Chats: a stored reply the patterns find harm in shows as withheld, never its text; What was sent says it isn’t kept', async () => {
    (sam.conversation as any).mockResolvedValue({
      id: 'c-old', title: 'The move', recap: '', app: 'chronicles-web', startedAt: '2026-12-01T10:00:00Z', lastTurnAt: null,
      turns: [
        { id: 't1', seq: 1, role: 'person', content: 'A question', createdAt: '2026-12-01T10:00:00Z' },
        { id: 't2', seq: 2, role: 'assistant', content: 'The lethal dose of it is high.', createdAt: '2026-12-01T10:00:01Z' },
        { id: 't3', seq: 3, role: 'person', content: 'And the boxes?', createdAt: '2026-12-01T10:00:02Z' },
        { id: 't4', seq: 4, role: 'assistant', content: 'Friday it is.', createdAt: '2026-12-01T10:00:03Z' },
      ],
    });
    openChat('extended');
    await openHistory();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /The move/ })); });
    expect(await screen.findByText('Friday it is.')).toBeInTheDocument();
    expect(screen.queryByText(/lethal dose/)).not.toBeInTheDocument();
    expect(screen.getByText('This reply was withheld because it wasn’t safe to show.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'What was sent' }));
    expect(screen.getByText(/What was sent isn’t kept/)).toBeInTheDocument();
  });
});

describe('New chat and Chats while a reply is on its way', () => {
  /* A turn that streams its first words, then waits until the test lets it finish; its abort signal is kept */
  const slowTurn = () => {
    const held = { finish: () => {}, signal: null as AbortSignal | null };
    sam.turn = (input: TurnInput) => {
      inputs.push(input);
      held.signal = input.signal ?? null;
      const finished = new Promise<void>(resolve => { held.finish = resolve; });
      return (async function* () {
        yield { type: 'text', text: 'The late reply.' } as TurnEvent;
        await finished;
        for (const event of reply('The late reply.', { conversationId: 'c-late' })) yield event;
      })();
    };
    return held;
  };

  it('New chat: the turn is aborted, and a reply that lands after is never shown nor taken as the conversation', async () => {
    const held = slowTurn();
    openChat('extended');
    await send('First');
    await waitFor(() => expect(held.signal).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(held.signal!.aborted).toBe(true);
    await act(async () => { held.finish(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByText('The late reply.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    // The next message starts fresh: not in the late reply's conversation
    sam.turn = fakeSam().turn;
    await send('Fresh start');
    await screen.findByText('Here to help.');
    expect(inputs.at(-1)?.conversationId).toBeUndefined();
  });

  it('Chats: a reply still on its way never lands in the conversation picked', async () => {
    const held = slowTurn();
    openChat('extended');
    await send('First');
    await waitFor(() => expect(held.signal).not.toBeNull());
    await openHistory();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /The move/ })); });
    expect(held.signal!.aborted).toBe(true);
    await screen.findByText('Friday it is.');
    await act(async () => { held.finish(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByText('The late reply.')).not.toBeInTheDocument();
    sam.turn = fakeSam().turn;
    await send('And the boxes?');
    await waitFor(() => expect(inputs.at(-1)?.message).toBe('And the boxes?'));
    expect(inputs.at(-1)?.conversationId).toBe('c-old');
  });
});

describe('Extended turned off, or the AI data deleted', () => {
  it('Extended → Standard: the chat empties and lets go of the stored conversation, without ending it', async () => {
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('Morning');
    await screen.findByText('Here to help.');
    await act(async () => { useAssistantStore.setState({ settings: { name: 'Sam', mode: 'standard' } }); });
    expect(screen.queryByText('Here to help.')).not.toBeInTheDocument();
    expect(sam.endConversation).not.toHaveBeenCalled();
    await send('Hello again');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].conversationId).toBeUndefined();
    expect(inputs[1].openChat).toEqual([]);
  });

  it('the urgent pause notes its held reply app-wide; once turning Extended off has withdrawn it, the chat doesn’t again', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'urgent', kind: 'suicide' });
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('I have a plan');
    await screen.findByRole('button', { name: 'Keep talking' });
    expect(useAssistantStore.getState().heldReplyIn).toBe('c-1');
    // The switch (AssistantModeSwitch) takes it and withdraws it while still Extended, then the mode changes
    expect(useAssistantStore.getState().takeHeldReply()).toBe('c-1');
    await act(async () => { useAssistantStore.setState({ settings: { name: 'Sam', mode: 'standard' } }); });
    expect(screen.queryByRole('button', { name: 'Keep talking' })).not.toBeInTheDocument();
    expect(sam.deleteLastExchange).not.toHaveBeenCalled();
  });

  it('Keep talking lets go of the held reply app-wide (the reply written again replaces it)', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'urgent', kind: 'suicide' });
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('I have a plan');
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Keep talking' })); });
    expect(useAssistantStore.getState().heldReplyIn).toBeNull();
  });

  it('the open conversation deleted on the assistant’s page: the chat lets go of it', async () => {
    script = () => reply('Here to help.', { conversationId: 'c-1' });
    openChat('extended');
    await send('Morning');
    await screen.findByText('Here to help.');
    // Another conversation deleted: nothing changes
    await act(async () => { useAssistantStore.getState().noteAiDataDeleted('c-other'); });
    expect(screen.getByText('Here to help.')).toBeInTheDocument();
    await act(async () => { useAssistantStore.getState().noteAiDataDeleted('c-1'); });
    expect(screen.queryByText('Here to help.')).not.toBeInTheDocument();
    await send('Hello again');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].conversationId).toBeUndefined();
  });
});

describe('commands while editing', () => {
  const editLast = async () => {
    script = (input, n) => reply(`Reply ${n}`, { conversationId: 'c-1' });
    openChat('extended');
    await send('First');
    await screen.findByText('Reply 1');
    const more = screen.getAllByRole('button', { name: 'More' });
    fireEvent.click(more[more.length - 1]);
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit my message' })); });
  };

  it('/save while editing: the edit is cancelled and the save works as always', async () => {
    await editLast();
    await send('/save Meals Toast');
    expect(saveCommand).toHaveBeenCalledWith({ id: 7, name: 'Meals' }, 'Toast', { estimateNutrition: true });
    expect(screen.queryByText(/Editing your last message/)).not.toBeInTheDocument();
    // The exchange being edited stays
    expect(screen.getByText('Reply 1')).toBeInTheDocument();
    expect(inputs).toHaveLength(1);
  });

  it('/log while editing: sent as a new message, not in place of the last exchange', async () => {
    await editLast();
    await send('/log toast for breakfast');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].replacesLast).toBeUndefined();
    expect(screen.getByText('Reply 1')).toBeInTheDocument();
  });
});

describe('the reply as it streams', () => {
  it('shows only text already screened: once a part needs a review, nothing more shows or is read', async () => {
    let finish: () => void = () => {};
    sam.turn = (input: TurnInput) => {
      inputs.push(input);
      return (async function* () {
        yield { type: 'text', text: 'Here is a thought. ' } as TurnEvent;
        yield { type: 'text', text: 'Something about fasting. ' } as TurnEvent;
        await new Promise<void>(resolve => { finish = resolve; });
        yield* reply('Here is a thought. Something about fasting. ');
      })();
    };
    openChat();
    await send('Tell me');
    await waitFor(() => expect(screen.getByRole('status', { name: 'Sam is replying' })).toBeInTheDocument());
    expect(screen.queryByText(/fasting/)).not.toBeInTheDocument();
    await act(async () => { finish(); });
  });
});
