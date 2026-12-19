import { useEffect, useRef } from 'react';
import { useAssistantSettingsSync } from '../../hooks/useAssistantSettings.js';
import { useVoiceSettingSync } from '../../hooks/useSpeech.js';
import { useAiReady, useAiChatEnabled } from '../../hooks/useAiReady.js';
import { useSam } from '../../hooks/useSam.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { useAiChatStore, hasCurrentConsent } from '../../stores/aiChatStore.js';

/*
 * Mounted once while the journal is unlocked (App.tsx): keeps the app-wide copy of the assistant's
 * settings current (and the speech service's copy of its spoken voice, `aiVoice`), and — in Extended, with the chat on and set up — asks Sam for the daily summary
 * once this session, after the app has loaded. Sam decides whether one is due (once a day); a
 * failure is kept for the assistant's page to show quietly, never in the way.
 */
export function AssistantSync() {
  useAssistantSettingsSync();
  useVoiceSettingSync();
  return <DailySummaryOnce />;
}

/** How long after load to ask, so the first page's own requests go first */
const AFTER_LOAD_MS = 8_000;

function DailySummaryOnce() {
  const extended = useAssistantStore(s => s.loaded && s.settings.mode === 'extended');
  const chatOn = useAiChatEnabled();
  const ready = useAiReady();
  const consented = hasCurrentConsent(useAiChatStore(s => s.status));
  const asked = useRef(false);
  const go = extended && chatOn && ready && consented;
  if (!go) return null;
  return <Run asked={asked} />;
}

function Run({ asked }: { asked: { current: boolean } }) {
  const sam = useSam();
  const setRun = useAssistantStore(s => s.setDailySummary);
  useEffect(() => {
    if (asked.current) return;
    const timer = setTimeout(() => {
      if (asked.current) return;
      asked.current = true;
      sam.dailySummary()
        .then(result => { if (!result.ok) setRun({ ok: false, problem: result.problem, at: new Date().toISOString() }); })
        .catch(err => setRun({ ok: false, problem: err instanceof Error ? err.message : 'The daily summary didn’t run.', at: new Date().toISOString() }));
    }, AFTER_LOAD_MS);
    return () => clearTimeout(timer);
  }, [asked, sam, setRun]);
  return null;
}
