import { useEffect, useRef, useState } from 'react';
import { useAssistantSettingsSync } from '../../hooks/useAssistantSettings.js';
import { useVoiceSettingSync } from '../../hooks/useSpeech.js';
import { useAiReady, useAiChatEnabled } from '../../hooks/useAiReady.js';
import { useAiPrivacy } from '../../hooks/useAiPrivacy.js';
import { useSam } from '../../hooks/useSam.js';
import { useOptionalEncryption } from '../../contexts/EncryptionContext.js';
import { runAiKeyMoveOnce } from '../../services/aiStoreKey.js';
import { aiPrivacyLoaded, AI_HIDDEN_META } from '../../services/aiPrivacy.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { useAiChatStore, hasCurrentConsent } from '../../stores/aiChatStore.js';
import { useEntriesStore } from '../../stores/entriesStore.js';

/*
 * Mounted once while the journal is unlocked (App.tsx): keeps the app-wide copy of the assistant's
 * settings current (and the speech service's copy of its spoken voice, `aiVoice`), and — in Extended,
 * with the chat on and set up — asks Sam for the daily summary once each local day, after the app has
 * loaded (an app left open past midnight asks again the next day). Sam decides whether one is due.
 * When Hide from AI changes (a topic, a feature or an entry hidden or shared again), what Sam wrote of the
 * summary from Chronicles is dropped at once (`forgetChroniclesInSummary`, no model call; the person's own
 * sections stay), and the summary is written again (forced) a moment after the last change, at most once a
 * minute. Runs take a Web Lock, so tabs open side by side never write it at the same time. A failure is
 * kept for the assistant's page to show quietly, never in the way.
 * Also in Extended (chat set up or not: it makes no model call), once after unlock: the move of the AI store's
 * older records to the AI data key, when it isn't done yet (services/aiStoreKey.ts runAiKeyMoveOnce), in the
 * background. The chat carries on meanwhile (Sam holds a turn only while the move seals that conversation's turns).
 */
export function AssistantSync() {
  useAssistantSettingsSync();
  useVoiceSettingSync();
  return <><DailySummaryRuns /><AiKeyMoveRuns /></>;
}

/** In Extended: the move to the AI data key, once per unlock until it is done */
function AiKeyMoveRuns() {
  const extended = useAssistantStore(s => s.loaded && s.settings.mode === 'extended');
  return extended ? <AiKeyMoveRun /> : null;
}

function AiKeyMoveRun() {
  const sam = useSam();
  const encryption = useOptionalEncryption();
  const encryptBytes = encryption?.encryptBytes;
  const decryptBytes = encryption?.decryptBytes;
  useEffect(() => {
    if (!encryptBytes || !decryptBytes) return;
    let live = true;
    const timer = setTimeout(() => {
      if (!live) return;
      // Not alongside the daily summary (it writes the same records): one after the other, as the summary runs are
      oneAtATime(() => runAiKeyMoveOnce(sam, { encryptBytes, decryptBytes }))
        .then(result => { if (result && !result.complete) console.warn('The assistant’s records are partly moved to their own key; the rest move next time.'); })
        .catch(err => console.warn('The assistant’s records couldn’t be moved to their own key yet:', err instanceof Error ? err.message : 'unknown error'));
    }, AFTER_LOAD_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [sam, encryptBytes, decryptBytes]);
  return null;
}

/** How long after load to ask, so the first page's own requests go first */
const AFTER_LOAD_MS = 8_000;
/** After a Hide from AI change: how long to wait for more changes before the summary is written again */
export const HIDDEN_SETTLE_MS = 5_000;
/** At most one forced summary for Hide from AI changes in this long */
export const HIDDEN_REFRESH_GAP_MS = 60_000;

/** The local day of a moment, yyyy-MM-dd */
export function localDay(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** Today, as a local day: moves on at midnight (and is checked again when the page is shown, as a sleeping tab's timers lag). */
function useLocalDay(): string {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    const timer = setTimeout(() => setToday(localDay(new Date())), nextMidnight.getTime() - now.getTime());
    const recheck = () => { if (document.visibilityState === 'visible') setToday(localDay(new Date())); };
    document.addEventListener('visibilitychange', recheck);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', recheck); };
  }, [today]);
  return today;
}

/** What Hide from AI hides now, as one string (null until the choices and the entries have been read) */
function useHiddenFromAiKey(): string | null {
  const privacy = useAiPrivacy();
  const entriesRead = useEntriesStore(s => s.isInitialized);
  const hiddenEntries = useEntriesStore(s => s.decryptedEntries
    .filter(entry => (entry.metadata as Record<string, unknown> | null)?.[AI_HIDDEN_META] === true)
    .map(entry => entry.id).sort((first, second) => first - second).join(','));
  if (!entriesRead || !aiPrivacyLoaded(privacy)) return null;
  const topics = [...privacy.hiddenTopicIds].sort((first, second) => first - second).join(',');
  const features = [...privacy.hiddenFeatures].sort().join(',');
  return `topics:${topics}|features:${features}|entries:${hiddenEntries}`;
}

/** One summary run at a time across this browser's tabs (where the browser has Web Locks) */
function oneAtATime<Result>(run: () => Promise<Result>): Promise<Result> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks?.request ? locks.request('sam-daily-summary', run) as Promise<Result> : run();
}

function DailySummaryRuns() {
  const extended = useAssistantStore(s => s.loaded && s.settings.mode === 'extended');
  const chatOn = useAiChatEnabled();
  const ready = useAiReady();
  const consented = hasCurrentConsent(useAiChatStore(s => s.status));
  // Kept here, outside the part that runs, so turning the chat off and on doesn't ask twice in a day
  const askedDay = useRef<string | null>(null);
  const lastHiddenRefresh = useRef(0);
  const go = extended && chatOn && ready && consented;
  if (!go) return null;
  return <Run askedDay={askedDay} lastHiddenRefresh={lastHiddenRefresh} />;
}

function Run({ askedDay, lastHiddenRefresh }: { askedDay: { current: string | null }; lastHiddenRefresh: { current: number } }) {
  const sam = useSam();
  const setRun = useAssistantStore(s => s.setDailySummary);
  const today = useLocalDay();
  const report = (result: { ok: boolean; problem?: string }) => {
    if (!result.ok) setRun({ ok: false, problem: result.problem, at: new Date().toISOString() });
  };
  const reportFailure = (err: unknown) =>
    setRun({ ok: false, problem: err instanceof Error ? err.message : 'The daily summary didn’t run.', at: new Date().toISOString() });
  const hiddenKey = useHiddenFromAiKey();
  const seenHiddenKey = useRef<string | null>(null);
  const hiddenRefreshDue = useRef(false);

  // Once each local day
  useEffect(() => {
    if (askedDay.current === today) return;
    const timer = setTimeout(() => {
      if (askedDay.current === today) return;
      askedDay.current = today;
      oneAtATime(() => sam.dailySummary()).then(report).catch(reportFailure);
    }, AFTER_LOAD_MS);
    return () => clearTimeout(timer);
  }, [askedDay, today, sam]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hide from AI changed: written again (forced), once the changes settle and at most once a minute.
  // The first reading (the choices and entries just read) is only noted.
  useEffect(() => {
    if (hiddenKey === null) return;
    if (seenHiddenKey.current === null) seenHiddenKey.current = hiddenKey;
    if (hiddenKey !== seenHiddenKey.current) {
      seenHiddenKey.current = hiddenKey;
      hiddenRefreshDue.current = true;
      // What Sam wrote from Chronicles leaves the summary now; it is written again below
      void oneAtATime(() => sam.forgetChroniclesInSummary()).catch(reportFailure);
    }
    if (!hiddenRefreshDue.current) return;
    const wait = Math.max(HIDDEN_SETTLE_MS, lastHiddenRefresh.current + HIDDEN_REFRESH_GAP_MS - Date.now());
    const timer = setTimeout(() => {
      hiddenRefreshDue.current = false;
      lastHiddenRefresh.current = Date.now();
      oneAtATime(() => sam.dailySummary({ force: true })).then(report).catch(reportFailure);
    }, wait);
    return () => clearTimeout(timer);
  }, [hiddenKey, lastHiddenRefresh, sam]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
