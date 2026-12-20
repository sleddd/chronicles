import { useCallback, useEffect, useState } from 'react';
import { nativeHas } from '../services/nativeBridge.js';
import { showFlash } from '../services/flashNotice.js';
import {
  authorizeHealth, healthStatus, localMemory, onAppleHealthSynced, syncAppleHealthNow,
  type HealthStatus, type SyncOutcome,
} from '../services/appleHealthSync.js';
import { nativeHealthBridge } from './useAppleHealthSync.js';

/** What a sync that didn't run says */
function problemFor(outcome: SyncOutcome | null): string | null {
  if (outcome === null) return 'The sync isn’t running yet. Try again in a moment.';
  if (outcome.status === 'not-authorized') return 'Chronicles can’t read Apple Health. Connect again, or open the Health app, then Sharing, Apps, Smith.';
  if (outcome.status === 'unavailable') return 'Apple Health isn’t available on this device.';
  return null;
}

export interface AppleHealthConnection {
  /** Inside Smith with Apple Health; false in a browser and on a Mac (nothing else here applies) */
  canConnect: boolean;
  /** Smith's answer: available on this device, and allowed; null while asking */
  status: HealthStatus | null;
  /** Connecting or syncing */
  busy: boolean;
  /** When the last sync on this device ran (ms), if ever */
  lastSyncedAt: number | undefined;
  /** What went wrong with the last connect or sync, in plain words; null when nothing did */
  problem: string | null;
  /** Shows Apple's permission sheet, then syncs once allowed */
  connect: () => Promise<void>;
  /** Syncs now, whatever the gap since the last run */
  syncNow: () => Promise<void>;
}

/**
 * Connecting Apple Health and syncing it on demand, inside Smith: the one path Settings' Apple
 * Health row and Health → Apple Health both use. Reads Smith's status on mount, and the last
 * sync's time from this device's sync memory, kept current as runs finish.
 */
export function useAppleHealthConnection(): AppleHealthConnection {
  const canConnect = nativeHas('health');
  const [status, setStatus] = useState<HealthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(() => localMemory.read().lastRunAt);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(() => {
    healthStatus(nativeHealthBridge).then(setStatus).catch(() => setStatus({ available: false, authorized: false }));
  }, []);
  useEffect(() => { if (canConnect) refresh(); }, [canConnect, refresh]);
  useEffect(() => (canConnect ? onAppleHealthSynced(() => setLastSyncedAt(localMemory.read().lastRunAt)) : undefined), [canConnect]);

  const syncNow = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await syncAppleHealthNow();
      setProblem(problemFor(outcome));
      if (outcome?.status === 'not-authorized') refresh();
      setLastSyncedAt(localMemory.read().lastRunAt);
    } catch {
      setProblem('Couldn’t sync Apple Health. Try again.');
      showFlash('Couldn’t sync Apple Health. Try again.');
    } finally { setBusy(false); }
  }, [refresh]);

  const connect = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await authorizeHealth(nativeHealthBridge);
      setStatus(next);
      if (next.authorized) {
        const outcome = await syncAppleHealthNow();
        setProblem(problemFor(outcome));
        setLastSyncedAt(localMemory.read().lastRunAt);
      }
    } catch {
      setProblem('Couldn’t connect Apple Health. Try again.');
      showFlash('Couldn’t connect Apple Health. Try again.');
    } finally { setBusy(false); }
  }, []);

  return { canConnect, status, busy, lastSyncedAt, problem, connect, syncNow };
}
