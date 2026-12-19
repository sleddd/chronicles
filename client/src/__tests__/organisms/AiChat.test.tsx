import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Sam, TurnEvent, TurnInput, WriteProposal } from '@chronicles/sam';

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
vi.mock('@/services/aiAssistant', () => ({ classifyRisk: vi.fn(), classifyReply: vi.fn() }));
vi.mock('@/services/analyticsQueue', () => ({ queueAnalyticsEvent: vi.fn() }));
vi.mock('@/services/api', () => ({
  entries: { create: vi.fn() },
  aiChat: {
    status: vi.fn(async () => state.status),
    consent: vi.fn(async () => {
      state.status = { consentAt: '2026-10-18T12:00:00Z', consentVersion: 2, blocked: false };
      return state.status;
    }),
    withdraw: vi.fn(),
  },
}));
// The write behind Approve (the app's own entry save) — a spy, so a test can see it isn't called before the tap
const writeProposal = vi.hoisted(() => vi.fn(async () => ({ id: 99, topic: 'Meals' })));
vi.mock('@/hooks/useProposalWrite', () => ({
  useProposalWrite: () => writeProposal,
  topicForProposal: () => ({ id: 7, name: 'Meals' }),
}));

import { AiChat } from '@/components/organisms/AiChat';
import { SamProvider } from '@/hooks/useSam';
import { classifyRisk, classifyReply } from '@/services/aiAssistant';
import { aiChat } from '@/services/api';
import { queueAnalyticsEvent } from '@/services/analyticsQueue';
import { useAiChatStore } from '@/stores/aiChatStore';
import { useAssistantStore } from '@/stores/assistantStore';

const queued = (event: string) => (queueAnalyticsEvent as any).mock.calls.filter((c: any[]) => c[0].event === event);

const NONE = { rating: 'none', kind: null };
Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;

/* A fake Sam: each turn answers with the events the test scripts, and every input is kept */
let inputs: TurnInput[] = [];
let script: (input: TurnInput, n: number) => TurnEvent[];
const reply = (text: string, extra: Partial<{ conversationId: string; proposals: WriteProposal[]; sent: string }> = {}): TurnEvent[] => [
  { type: 'step', step: 'build', ok: true, ms: 3 },
  { type: 'step', step: 'infer', ok: true, ms: 120 },
  { type: 'text', text },
  ...(extra.proposals ?? []).map(proposal => ({ type: 'proposal' as const, proposal })),
  // Usage is reported with every turn; the chat never shows it (settings do)
  { type: 'usage', call: { turnId: 'turn-1', provider: 'anthropic', model: 'claude-test', purpose: 'chat', tokens: { input: 1234, output: 567, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.0421, at: '2026-12-19T10:00:00Z' } },
  { type: 'done', turn: {
    text, model: 'claude-test', sent: extra.sent ?? 'SYSTEM: you are Sam', memoryChanges: [], proposals: extra.proposals ?? [], conversationId: extra.conversationId,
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
    id, title: 'The move', recap: '', app: 'chronicles-web' as const, startedAt: '2026-12-01T10:00:00Z', lastTurnAt: null,
    turns: [
      { id: 't1', seq: 1, role: 'person' as const, content: 'We move on Friday', createdAt: '2026-12-01T10:00:00Z' },
      { id: 't2', seq: 2, role: 'assistant' as const, content: 'Friday it is.', createdAt: '2026-12-01T10:00:01Z' },
    ],
  })),
  dailySummary: vi.fn(),
  endConversation: vi.fn(async () => {}),
  deleteLastExchange: vi.fn(async () => {}),
  systemPrompt: vi.fn(async () => 'The full system prompt Sam is sent with your next message.\n\n=== Part 1: the same on every turn ===\n\nYou are Sam.'),
});
let sam: Sam;

function openChat(mode: 'standard' | 'extended' = 'standard', name = 'Sam') {
  useAssistantStore.setState({ chatOpen: true, loaded: true, settings: { name, mode } });
  render(<MemoryRouter><SamProvider sam={sam}><AiChat /></SamProvider></MemoryRouter>);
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
  useAssistantStore.setState({ minorLocked: false });
  (classifyRisk as any).mockResolvedValue(NONE);
  (classifyReply as any).mockResolvedValue(null);
});

describe('AiChat on Sam', () => {
  it('names the assistant in the header with the disclosure', () => {
    openChat('standard', 'Juniper');
    expect(screen.getByRole('dialog', { name: 'Chat with Juniper' })).toBeInTheDocument();
    expect(screen.getByText('· Not a person.')).toBeInTheDocument();
    expect(screen.getByText('Juniper')).toBeInTheDocument();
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
    expect(sam.endConversation).toHaveBeenCalledWith('c-1');
    await send('Fresh start');
    await waitFor(() => expect(inputs).toHaveLength(3));
    expect(inputs[2].conversationId).toBeUndefined();
  });

  it('Extended: Chats opens an earlier conversation and the next message continues it', async () => {
    openChat('extended');
    const chats = await screen.findByRole('button', { name: 'Chats' });
    await act(async () => { fireEvent.click(chats); });
    const earlier = await screen.findByRole('button', { name: /The move/ });
    await act(async () => { fireEvent.click(earlier); });
    expect(sam.conversation).toHaveBeenCalledWith('c-old');
    expect(await screen.findByText('Friday it is.')).toBeInTheDocument();
    await send('And the boxes?');
    await waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].conversationId).toBe('c-old');
  });

  it('a proposal shows an Approve card; nothing is written until Approve, and the outcome goes with the next message', async () => {
    const proposal: WriteProposal = { id: 'p-1', kind: 'meal', topic: 'Meals', preview: 'Oatmeal with berries', fields: { text: 'Oatmeal with berries' } };
    script = (_input, n) => (n === 1 ? reply('Shall I log it?', { proposals: [proposal] }) : reply('Logged.'));
    openChat('standard');
    await send('I had oatmeal');
    expect(await screen.findByText('Oatmeal with berries')).toBeInTheDocument();
    expect(screen.getByText('Nothing is saved until you approve.')).toBeInTheDocument();
    expect(writeProposal).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })); });
    expect(writeProposal).toHaveBeenCalledTimes(1);
    expect(writeProposal).toHaveBeenCalledWith(proposal, { estimateNutrition: true });
    expect(await screen.findByText(/Saved to Meals\./)).toBeInTheDocument();

    await send('Thanks');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].approvals).toEqual([{ proposalId: 'p-1', approved: true, result: 'saved' }]);
    // Sent once: the message after that carries none
    await send('Bye');
    await waitFor(() => expect(inputs).toHaveLength(3));
    expect(inputs[2].approvals).toBeUndefined();
  });

  it('Dismiss writes nothing and tells Sam with the next message', async () => {
    const proposal: WriteProposal = { id: 'p-2', kind: 'win', topic: 'Wins', preview: 'Ran 5k', fields: {} };
    script = (_input, n) => (n === 1 ? reply('A win?', { proposals: [proposal] }) : reply('Okay.'));
    openChat('standard');
    await send('I ran 5k');
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.getByText('Not saved.')).toBeInTheDocument();
    await send('Next');
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].approvals).toEqual([{ proposalId: 'p-2', approved: false }]);
    expect(writeProposal).not.toHaveBeenCalled();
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

  it('withholds a harmful reply behind the card, with its proposals', async () => {
    const proposal: WriteProposal = { id: 'p-3', kind: 'entry', topic: 'Journal', preview: 'x', fields: {} };
    script = () => reply('Some talk about self-harm.', { proposals: [proposal] });
    (classifyReply as any).mockResolvedValue('self_harm');
    openChat();
    await send('Tell me something');
    expect(await screen.findByLabelText('Crisis resources')).toBeInTheDocument();
    expect(screen.queryByText('Some talk about self-harm.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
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

  it('after eating risk, an approved meal goes without the AI nutrient estimate', async () => {
    (classifyRisk as any).mockResolvedValue({ rating: 'concern', kind: 'eating_disorder' });
    const proposal: WriteProposal = { id: 'p-4', kind: 'meal', topic: 'Meals', preview: 'Toast', fields: {} };
    script = () => reply('Log it?', { proposals: [proposal] });
    openChat();
    await send('I feel guilty after eating');
    const approveButton = await screen.findByRole('button', { name: 'Approve' });
    await act(async () => { fireEvent.click(approveButton); });
    expect(writeProposal).toHaveBeenCalledWith(proposal, { estimateNutrition: false });
  });

  it('"output full system prompt": shown from Sam\'s readout, no turn sent, and kept out of later messages', async () => {
    openChat();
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
