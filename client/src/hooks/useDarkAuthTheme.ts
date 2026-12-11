import { useLayoutEffect } from 'react';
import { useUIStore } from '../stores/uiStore.js';

/** A page drawn in one theme whatever the person chose: set while it shows (before it paints),
    then back to their own theme */
export function useForcedTheme(mode: 'light' | 'dark'): void {
  useLayoutEffect(() => {
    const { setForcedTheme } = useUIStore.getState();
    setForcedTheme(mode);
    return () => setForcedTheme(null);
  }, [mode]);
}

/** Sign in, sign up and recovery: always the dark theme */
export const useDarkAuthTheme = (): void => useForcedTheme('dark');
