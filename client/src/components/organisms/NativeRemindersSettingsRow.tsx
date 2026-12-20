import { useEffect, useState } from 'react';
import { SettingsRow } from '../molecules/SettingsCard.js';
import { ActionButton } from '../atoms/SettingsAtoms.js';
import { Spinner } from '../atoms/Spinner.js';
import { reminderPermission, remindersAvailable, requestReminderPermission, type NotificationPermission } from '../../services/nativeFeatures.js';

/* Settings → Features, inside Smith only: reminders as notifications on this device. iOS is
   asked for permission only when the person taps Allow, never on its own. In a browser it
   isn't shown. */

export function NativeRemindersSettingsRow() {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [asking, setAsking] = useState(false);
  const offered = remindersAvailable();

  useEffect(() => {
    if (!offered) return;
    let current = true;
    reminderPermission().then(value => { if (current) setPermission(value); }).catch(() => { if (current) setPermission('notDetermined'); });
    return () => { current = false; };
  }, [offered]);

  if (!offered) return null;

  const allow = async () => {
    setAsking(true);
    try {
      setPermission(await requestReminderPermission());
    } catch {
      setPermission(await reminderPermission().catch(() => 'notDetermined' as const));
    } finally {
      setAsking(false);
    }
  };

  const description = permission === null ? 'Checking…'
    : permission === 'granted' ? 'On. Medication doses, exercise sessions, events, bills and tasks for the next 7 days arrive as notifications, with their text hidden on the lock screen.'
    : permission === 'denied' ? 'Turned off for Smith. To turn them on, open the Settings app, then Smith, then Notifications.'
    : 'Get medication doses, exercise sessions, events, bills and tasks as notifications on this device.';

  return (
    <SettingsRow
      title="Reminders as notifications"
      description={description}
      action={permission === 'notDetermined' ? (
        <ActionButton onClick={() => void allow()} disabled={asking}>
          {asking ? <Spinner size={14} /> : 'Allow'}
        </ActionButton>
      ) : undefined}
    />
  );
}
