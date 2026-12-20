import { useCallback, useEffect, useState } from 'react';
import styled from 'styled-components';
import { SettingsRow } from '../molecules/SettingsCard.js';
import { ActionButton } from '../atoms/SettingsAtoms.js';
import { Spinner } from '../atoms/Spinner.js';
import { nativeHas } from '../../services/nativeBridge.js';
import { showFlash } from '../../services/flashNotice.js';
import {
  authorizeHealth, healthStatus, localMemory, onAppleHealthSynced, syncAppleHealthNow, type HealthStatus,
} from '../../services/appleHealthSync.js';
import { nativeHealthBridge } from '../../hooks/useAppleHealthSync.js';

/* Settings → Features (under Health), inside Smith on iPhone and iPad only: connect Apple Health,
   what is read, and when it last synced. In a browser, or on a Mac, it isn't shown. */

const Inside = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  font-size: 13px;
  color: var(--text-muted);
  p { margin: 0; }
`;

/** What the sync reads, in plain words */
export const APPLE_HEALTH_READS =
  'Reads steps, sleep, water, active energy, workouts, medication doses and the other figures you share, one entry a day in an Apple Health topic. Chronicles never writes to Apple Health, and never changes your wellness check-ins: your own answers come first and Apple’s figures fill in only where you left a day empty.';

function lastSyncedText(): string {
  const at = localMemory.read().lastRunAt;
  if (!at) return 'Not synced yet on this device.';
  return `Last synced ${new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`;
}

export function AppleHealthSettingsRow() {
  const shown = nativeHas('health');
  const [status, setStatus] = useState<HealthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [synced, setSynced] = useState(lastSyncedText);

  const refresh = useCallback(() => {
    healthStatus(nativeHealthBridge).then(setStatus).catch(() => setStatus({ available: false, authorized: false }));
  }, []);
  useEffect(() => { if (shown) refresh(); }, [shown, refresh]);
  useEffect(() => (shown ? onAppleHealthSynced(() => setSynced(lastSyncedText())) : undefined), [shown]);

  if (!shown) return null;

  const connect = async () => {
    setBusy(true);
    try {
      const next = await authorizeHealth(nativeHealthBridge);
      setStatus(next);
      if (next.authorized) await syncAppleHealthNow();
    } catch {
      showFlash('Couldn’t connect Apple Health. Try again.');
    } finally { setBusy(false); }
  };
  const syncNow = async () => {
    setBusy(true);
    try {
      const outcome = await syncAppleHealthNow();
      if (outcome?.status === 'not-authorized') refresh();
      setSynced(lastSyncedText());
    } catch {
      showFlash('Couldn’t sync Apple Health. Try again.');
    } finally { setBusy(false); }
  };

  const description = !status ? 'Checking…'
    : !status.available ? 'Apple Health isn’t available on this device.'
    : status.authorized ? `Connected. ${synced}`
    : 'Not connected.';

  return (
    <SettingsRow
      title="Apple Health"
      description={description}
      action={status?.available ? (
        <ActionButton onClick={status.authorized ? syncNow : connect} disabled={busy}>
          {busy ? <Spinner size={14} /> : status.authorized ? 'Sync now' : 'Connect'}
        </ActionButton>
      ) : undefined}
    >
      {status?.available && (
        <Inside>
          <p>{APPLE_HEALTH_READS}</p>
          {status.authorized && (
            <p>To change what’s shared, open the Health app, then Sharing, Apps, Smith.</p>
          )}
        </Inside>
      )}
    </SettingsRow>
  );
}
