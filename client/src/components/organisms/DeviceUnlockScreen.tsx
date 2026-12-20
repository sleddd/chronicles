import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { useAuth } from '../../contexts/AuthContext.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useDarkAuthTheme } from '../../hooks/useDarkAuthTheme.js';
import { biometricName, biometricStatus, type BiometricKind } from '../../services/nativeFeatures.js';
import { AuthTemplate } from '../templates/AuthTemplate.js';
import { Button } from '../atoms/Button.js';
import { Spinner } from '../atoms/Spinner.js';
import { ErrorBanner } from '../atoms/ErrorBanner.js';

/*
 * The lock screen inside Smith, the native app (services/deviceUnlock.ts): the
 * session is still open and the journal opens with Face ID / Touch ID. It asks
 * once as it opens; the button asks again. "Use your password" ends the session
 * and goes to sign-in. Shown by ProtectedRoute while the key is put away.
 */

const Text = styled.p`
  margin: 0 0 16px;
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.55;
  color: var(--text-secondary);
`;

const Stack = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
`;

export function DeviceUnlockScreen() {
  useDarkAuthTheme();
  const navigate = useNavigate();
  const { user, endSession } = useAuth();
  const { unlockWithDevice, clearKey } = useEncryption();
  const [kind, setKind] = useState<BiometricKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const askedOnOpen = useRef(false);
  const name = biometricName(kind);

  useEffect(() => { void biometricStatus().then(status => setKind(status.kind)).catch(() => {}); }, []);

  const unlock = async () => {
    setBusy(true);
    setError('');
    try {
      await unlockWithDevice();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Not unlocked. Try again, or use your password.');
      setBusy(false);
    }
  };

  // Asked once as the screen opens, as the system's own lock screens do
  useEffect(() => {
    if (askedOnOpen.current) return;
    askedOnOpen.current = true;
    void unlock();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const usePassword = async () => {
    setBusy(true);
    clearKey();
    await endSession().catch(() => {});
    navigate('/login', { replace: true });
  };

  return (
    <AuthTemplate title="Chronicles" brand srTitle="Unlock Chronicles">
      <Text>{user?.email ? `Signed in as ${user.email}.` : 'Your journal is locked.'}</Text>
      <Stack>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Button type="button" variant="secondary" fullWidth disabled={busy} onClick={() => void unlock()}>
          {busy ? <Spinner size={18} /> : `Unlock with ${name}`}
        </Button>
        <Button type="button" variant="ghost" fullWidth disabled={busy} onClick={() => void usePassword()}>
          Use your password
        </Button>
      </Stack>
    </AuthTemplate>
  );
}
