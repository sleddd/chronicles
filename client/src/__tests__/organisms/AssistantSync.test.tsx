import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import type { Sam } from '@chronicles/sam';

vi.mock('@/hooks/useAssistantSettings', () => ({ useAssistantSettingsSync: () => {} }));
vi.mock('@/hooks/useSpeech', () => ({ useVoiceSettingSync: () => {} }));
vi.mock('@/hooks/useAiReady', () => ({ useAiReady: () => true, useAiChatEnabled: () => true }));

import { AssistantSync, HIDDEN_REFRESH_GAP_MS } from '@/components/organisms/AssistantSync';
import { SamProvider } from '@/hooks/useSam';
import { useAssistantStore } from '@/stores/assistantStore';
import { useAiChatStore } from '@/stores/aiChatStore';
import { useEntriesStore } from '@/stores/entriesStore';
import { clearAiPrivacy, loadAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';

let dailySummary: ReturnType<typeof vi.fn>;
let forgetChroniclesInSummary: ReturnType<typeof vi.fn>;
const fakeSam = () => ({ dailySummary, forgetChroniclesInSummary } as unknown as Sam);

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const forcedRuns = () => dailySummary.mock.calls.filter(call => (call[0] as { force?: boolean } | undefined)?.force === true).length;
const dailyRuns = () => dailySummary.mock.calls.filter(call => !(call[0] as { force?: boolean } | undefined)?.force).length;

beforeEach(() => {
  vi.useFakeTimers();
  dailySummary = vi.fn(async () => ({ ok: true, tidied: [] }));
  forgetChroniclesInSummary = vi.fn(async () => true);
  useAssistantStore.setState({ loaded: true, settings: { ...useAssistantStore.getState().settings, mode: 'extended' } });
  useAiChatStore.setState({ status: { consentAt: '2026-10-18T12:00:00Z', consentVersion: 99, blocked: false } as never });
  useEntriesStore.setState({ decryptedEntries: [], isInitialized: true });
  loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
});
afterEach(() => {
  vi.useRealTimers();
  clearAiPrivacy();
});

describe('the daily summary', () => {
  it('is asked for once a local day: an app left open past midnight asks again the next day', async () => {
    vi.setSystemTime(new Date(2026, 11, 19, 23, 58, 0));
    render(<SamProvider sam={fakeSam()}><AssistantSync /></SamProvider>);
    await advance(10_000);
    expect(dailyRuns()).toBe(1);
    // Later the same day: not again
    await advance(60_000);
    expect(dailyRuns()).toBe(1);
    // Past midnight
    await advance(2 * 60_000);
    await advance(10_000);
    expect(dailyRuns()).toBe(2);
  });

  it('is written again (forced) when Hide from AI changes, after it settles and at most once a minute', async () => {
    vi.setSystemTime(new Date(2026, 11, 19, 10, 0, 0));
    render(<SamProvider sam={fakeSam()}><AssistantSync /></SamProvider>);
    await advance(10_000);
    expect(forcedRuns()).toBe(0);
    // A topic hidden: what Sam wrote from Chronicles leaves the summary at once
    await act(async () => { loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, hiddenTopicIds: [3] }, false); });
    expect(forgetChroniclesInSummary).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(forcedRuns()).toBe(0);
    await advance(4_000);
    expect(forcedRuns()).toBe(1);
    // An entry hidden right after: it waits for the minute to pass
    await act(async () => {
      useEntriesStore.setState({ decryptedEntries: [{ id: 12, content: '', metadata: { _aiHidden: true }, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() }] as never });
    });
    await advance(10_000);
    expect(forcedRuns()).toBe(1);
    expect(forgetChroniclesInSummary).toHaveBeenCalledTimes(2);
    await advance(HIDDEN_REFRESH_GAP_MS);
    expect(forcedRuns()).toBe(2);
  });

  it('the choices and entries being read at load are not a change', async () => {
    vi.setSystemTime(new Date(2026, 11, 19, 10, 0, 0));
    clearAiPrivacy();
    useEntriesStore.setState({ decryptedEntries: [], isInitialized: false });
    render(<SamProvider sam={fakeSam()}><AssistantSync /></SamProvider>);
    await act(async () => {
      loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, hiddenTopicIds: [3] }, false);
      useEntriesStore.setState({ isInitialized: true });
    });
    await advance(2 * HIDDEN_REFRESH_GAP_MS);
    expect(forcedRuns()).toBe(0);
    expect(forgetChroniclesInSummary).not.toHaveBeenCalled();
  });
});
