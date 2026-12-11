import { useEffect, useRef } from 'react';
import { useEncryption } from '../contexts/EncryptionContext.js';
import { useEncryptedSetting } from './useEncryptedSetting.js';
import { useAiAppInUse } from './useAiPrivacy.js';
import { getImageObjectUrl } from '../services/imageStorage.js';
import { resolveWallpaper, customWallpaperFrom, CUSTOM_WALLPAPER, type WallpaperSetting } from '../utils/wallpapers.js';
import { WALLPAPER_COPY_KEY, makeWallpaperCopy, copyIsOf, type WallpaperCopy } from '../utils/wallpaperCopy.js';

const errorText = (err: unknown) => (err instanceof Error ? err.message : err);

/**
 * The Smith app's copy of the person's own background photo (utils/wallpaperCopy): made
 * while their photo is the background, cleared once it isn't. A copy finished after the
 * background moved on to another photo is dropped, never saved over the newer one.
 * Only while the account uses the Smith app: nobody else needs the copy.
 */
export function useWallpaperCopy(saved: WallpaperSetting, loaded: boolean): void {
  const { decryptBytes } = useEncryption();
  const [copy, saveCopy, copyLoaded] = useEncryptedSetting<WallpaperCopy | null>(WALLPAPER_COPY_KEY, null);
  // The photo a copy is being made of (or was last tried), so it is made once
  const copying = useRef<string | null>(null);
  const inUse = useAiAppInUse();
  useEffect(() => {
    if (!inUse || !loaded || !copyLoaded) return;
    const custom = customWallpaperFrom(saved);
    const shown = custom && resolveWallpaper(saved) === CUSTOM_WALLPAPER ? custom : null;
    if (!shown) {
      copying.current = null;
      if (copy) saveCopy(null).catch(err => console.error('Clearing the background copy failed:', errorText(err)));
      return;
    }
    if (copyIsOf(copy, shown.key) || copying.current === shown.key) return;
    copying.current = shown.key;
    (async () => {
      const url = await getImageObjectUrl(shown.key, shown.iv, shown.mimeType, decryptBytes);
      const jpeg = await makeWallpaperCopy(url);
      // The background may have changed while the copy was made
      if (jpeg && copying.current === shown.key) await saveCopy({ source: shown.key, jpeg });
    })().catch(err => {
      // Photos not set up on this device, or offline: another device or visit makes it
      console.error('Making the background copy failed:', errorText(err));
      if (copying.current === shown.key) copying.current = null;
    });
  }, [inUse, loaded, saved, copyLoaded, copy, saveCopy, decryptBytes]);
}
