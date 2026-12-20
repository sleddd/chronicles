import { useMemo } from 'react';
import { useEntriesStore } from '../stores/entriesStore.js';
import { nativeHas } from '../services/nativeBridge.js';
import { hasAppleHealthDays } from '../utils/appleHealthDays.js';

/**
 * Whether Health shows its Apple Health page (the tab, the nav's view, the page's link):
 * inside Smith where Apple Health can be connected, or wherever the account already has
 * Apple Health days. Everyone else sees Health exactly as before.
 */
export function useHasAppleHealth(): boolean {
  const canConnect = nativeHas('health');
  const entries = useEntriesStore(s => s.decryptedEntries);
  const hasDays = useMemo(() => hasAppleHealthDays(entries), [entries]);
  return canConnect || hasDays;
}
