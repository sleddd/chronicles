import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { biometricName, biometricStatus, type BiometricKind } from '../../services/nativeFeatures.js';
import { deviceAccountId, deviceWrapFor } from '../../services/deviceUnlock.js';
import { SettingsActionRow, RowNote } from '../molecules/SettingsGroup.js';
import { Toggle } from '../atoms/Toggle.js';

/*
 * Settings → Security inside Smith, the native app, in place of Passkeys: whether
 * Face ID / Touch ID opens the journal on this device (services/deviceUnlock.ts).
 * The switch turns it off (the wrap and Smith's secret are deleted). Turning it on
 * needs the password, so it is offered after the next sign-in with it.
 */
export function DeviceUnlockSettings() {
  const { user } = useAuth();
  const { disableDeviceUnlock } = useEncryption();
  const [kind, setKind] = useState<BiometricKind | null>(null);
  const [isOn, setIsOn] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const name = biometricName(kind);

  useEffect(() => { void biometricStatus().then(status => setKind(status.kind)).catch(() => {}); }, []);
  useEffect(() => {
    let current = true;
    if (!user?.email) { setIsOn(false); return; }
    void deviceAccountId(user.email).then(account => { if (current) setIsOn(deviceWrapFor(account) !== null); });
    return () => { current = false; };
  }, [user?.email]);

  const turnOff = async () => {
    setError('');
    try {
      await disableDeviceUnlock();
      setIsOn(false);
    } catch {
      setError(`Couldn’t turn off ${name}. Try again.`);
    }
  };

  return (
    <SettingsActionRow
      title={`${name} unlock`}
      description={isOn === null ? undefined : isOn
        ? `On. ${name} opens your journal on this device.`
        : `Off. After your next sign-in with your password, you can turn it on.`}
      action={isOn ? <Toggle aria-label={`${name} unlock`} checked onChange={on => { if (!on) void turnOff(); }} /> : null}
    >
      {error && <RowNote $error role="alert">{error}</RowNote>}
    </SettingsActionRow>
  );
}
