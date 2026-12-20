import { nativeHas, nativeInfo } from './nativeBridge.js';
import { NATIVE_FEATURE } from './nativeFeatures.js';

/*
 * Hooks for styling the client inside Smith. On start (main.tsx), inside Smith:
 * - `<html data-native="ios|ipados|macos">`
 * - `<html data-native-tabs>` when Smith draws its own tab bar
 * The CSS that reads them is in styles/GlobalStyle.ts. In a browser neither is set.
 */
export function applyNativePlatformAttributes(root: HTMLElement = document.documentElement): void {
  const info = nativeInfo();
  if (!info) return;
  root.dataset.native = info.platform;
  if (nativeHas(NATIVE_FEATURE.tabs)) root.dataset.nativeTabs = '';
}
