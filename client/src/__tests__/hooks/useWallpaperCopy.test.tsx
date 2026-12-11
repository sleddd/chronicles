import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => ({ decryptBytes: vi.fn() }) }));
let stored: unknown = null;
const saveCopy = vi.fn(async (v: unknown) => { stored = v; });
vi.mock('@/hooks/useEncryptedSetting', () => ({ useEncryptedSetting: () => [stored, saveCopy, true] }));
let appInUse = true;
vi.mock('@/hooks/useAiPrivacy', () => ({ useAiAppInUse: () => appInUse }));
let release: () => void = () => {};
const openPhoto = vi.fn(() => new Promise<string>(resolve => { release = () => resolve('blob:bg'); }));
vi.mock('@/services/imageStorage', () => ({ getImageObjectUrl: () => openPhoto() }));
vi.mock('@/utils/wallpaperCopy', async importOriginal => ({
  ...(await importOriginal<typeof import('@/utils/wallpaperCopy')>()),
  makeWallpaperCopy: async () => 'JPEG',
}));

import { useWallpaperCopy } from '@/hooks/useWallpaperCopy';

const photo = (n: string) => ({ key: `img/0000000${n}-0000-4000-8000-000000000000`, iv: 'aXY=', thumbKey: `img/0000000${n}-0000-4000-8000-000000000000-t`, thumbIv: 'aXY=' });
const own = (n: string) => ({ choice: 'custom', custom: photo(n) });

describe('useWallpaperCopy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored = null;
    appInUse = true;
  });

  it('copies the person’s own background photo', async () => {
    renderHook(() => useWallpaperCopy(own('1') as never, true));
    release();
    await waitFor(() => expect(saveCopy).toHaveBeenCalledWith({ source: photo('1').key, jpeg: 'JPEG' }));
  });

  it('drops a copy finished after the background moved on to another photo', async () => {
    const { rerender } = renderHook(({ s }) => useWallpaperCopy(s as never, true), { initialProps: { s: own('1') } });
    const first = release;
    rerender({ s: own('2') });
    first();
    release();
    await waitFor(() => expect(saveCopy).toHaveBeenCalled());
    expect(saveCopy.mock.calls.every(([v]) => (v as { source: string }).source === photo('2').key)).toBe(true);
  });

  it('clears the copy once a stock background is chosen', async () => {
    stored = { source: photo('1').key, jpeg: 'JPEG' };
    renderHook(() => useWallpaperCopy('own-misty' as never, true));
    await waitFor(() => expect(saveCopy).toHaveBeenCalledWith(null));
  });

  it('does nothing for an account that doesn’t use the Smith app', async () => {
    appInUse = false;
    renderHook(() => useWallpaperCopy(own('1') as never, true));
    await new Promise(r => setTimeout(r, 20));
    expect(openPhoto).not.toHaveBeenCalled();
    expect(saveCopy).not.toHaveBeenCalled();
  });
});
