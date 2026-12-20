import { useEffect, useState } from 'react';
import styled from 'styled-components';
import { useEncryption, type KeySource } from '../../contexts/EncryptionContext.js';
import { biometricName, biometricStatus, type BiometricKind } from '../../services/nativeFeatures.js';
import { Button } from '../atoms/Button.js';
import { Spinner } from '../atoms/Spinner.js';
import { ErrorBanner } from '../atoms/ErrorBanner.js';

/*
 * After a sign-in with the password (or the recovery key) inside Smith, the native
 * app: offer Face ID / Touch ID unlock for next time (services/deviceUnlock.ts).
 * The password just typed is the key source; it is read once, when Turn on is
 * pressed. "Not now" goes straight on; it is offered again at the next sign-in
 * with the password, and Settings → Security turns it off.
 */

const Wrap = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`;

const Text = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.55;
  color: var(--text-secondary);
`;

const Quiet = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-muted);
`;

interface DeviceUnlockOfferProps {
  /** The key source the sign-in used: read once, when Turn on is pressed */
  source: () => KeySource | null;
  /** Turned on, or skipped: on to the app */
  onDone: () => void;
}

export function DeviceUnlockOffer({ source, onDone }: DeviceUnlockOfferProps) {
  const { enableDeviceUnlock } = useEncryption();
  const [kind, setKind] = useState<BiometricKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = biometricName(kind);

  useEffect(() => { void biometricStatus().then(status => setKind(status.kind)).catch(() => {}); }, []);

  const turnOn = async () => {
    const keySource = source();
    if (!keySource) { onDone(); return; }
    setBusy(true);
    setError('');
    try {
      await enableDeviceUnlock(keySource);
      onDone();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : `Couldn’t turn on ${name}. You can sign in with your password as before.`);
      setBusy(false);
    }
  };

  return (
    <Wrap>
      <Text>Unlock with {name} next time, instead of typing your password.</Text>
      <Quiet>Your journal’s key is kept on this device, locked behind {name}. It is never sent anywhere. Your password and recovery key keep working.</Quiet>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <Button type="button" fullWidth variant="secondary" disabled={busy} onClick={() => void turnOn()}>
        {busy ? <Spinner size={18} /> : `Unlock with ${name} next time`}
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onDone}>Not now</Button>
      <Quiet>You can turn it off any time in Settings, under Security.</Quiet>
    </Wrap>
  );
}
