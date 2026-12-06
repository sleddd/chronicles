import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { WALLPAPERS, wallpaperById, wallpaperLink, wallpaperSrc, wallpaperThumb, startingWallpaper, rememberWallpaper, resolveWallpaper, DEFAULT_WALLPAPER, DEFAULT_WALLPAPERS, DEFAULT_CHOICE, shownWallpaper } from '../../utils/wallpapers.js';

const PUBLIC = path.resolve(__dirname, '../../../public');

describe('wallpapers', () => {
  it('has a photo and a thumbnail on disk for every entry, ids unique', () => {
    expect(new Set(WALLPAPERS.map(w => w.id)).size).toBe(WALLPAPERS.length);
    for (const w of WALLPAPERS) {
      expect(fs.existsSync(path.join(PUBLIC, wallpaperSrc(w.id).split('?')[0]))).toBe(true);
      expect(fs.existsSync(path.join(PUBLIC, wallpaperThumb(w.id).split('?')[0]))).toBe(true);
    }
  });

  it('links an Unsplash photo to its page with the referral tags', () => {
    // No Unsplash photos are in the list at the moment (they come and go with the folder)
    const w = { id: 'benjamin-voros-phIFdC6lA4E', by: 'Benjamin Voros', url: 'https://unsplash.com/photos/phIFdC6lA4E' };
    expect(wallpaperLink(w)).toBe('https://unsplash.com/photos/phIFdC6lA4E?utm_source=chronicles&utm_medium=referral');
  });

  it('lists our own photos with no credit or link', () => {
    // There may be none at the moment (they come and go with the folder)
    const own = WALLPAPERS.filter(w => w.id.startsWith('own-'));
    for (const w of own) expect(w.by ?? w.url).toBeUndefined();
    for (const w of WALLPAPERS.filter(x => !x.id.startsWith('own-'))) expect(w.by && w.url).toBeTruthy();
  });

  it('starts on the default photo, keeps None as None, and falls back from a removed photo', () => {
    expect(wallpaperById(DEFAULT_WALLPAPER)).toBeDefined();
    expect(resolveWallpaper(null)).toBe(DEFAULT_CHOICE);
    expect(resolveWallpaper(undefined)).toBe(DEFAULT_CHOICE);
    expect(resolveWallpaper('none')).toBeNull();
    expect(resolveWallpaper('a-photo-since-removed')).toBe(DEFAULT_CHOICE);
    expect(resolveWallpaper('own-12-sunset-dock')).toBe('own-12-sunset-dock');
  });

  it('remembers the choice per browser, None included', () => {
    localStorage.removeItem('chronicles.wallpaper-v1');
    expect(startingWallpaper()).toBe(DEFAULT_CHOICE);
    rememberWallpaper('own-12-sunset-dock');
    expect(startingWallpaper()).toBe('own-12-sunset-dock');
    rememberWallpaper(null);
    expect(startingWallpaper()).toBeNull();
  });
});

describe('a default for each theme', () => {
  it('shows the theme\'s default to someone who never picked one, and a pick in both', () => {
    expect(wallpaperById(DEFAULT_WALLPAPERS.light)).toBeDefined();
    expect(DEFAULT_WALLPAPERS.dark).toBe('own-4d55c7f5-19c5-4921-9dad-be2b7720b1ac'); // both themes start on it
    expect(DEFAULT_WALLPAPERS.light).toBe('own-4d55c7f5-19c5-4921-9dad-be2b7720b1ac');
    expect(shownWallpaper(DEFAULT_CHOICE, 'light')).toBe(DEFAULT_WALLPAPERS.light);
    expect(shownWallpaper(DEFAULT_CHOICE, 'dark')).toBe(DEFAULT_WALLPAPERS.dark);
    expect(shownWallpaper('own-12-sunset-dock', 'light')).toBe('own-12-sunset-dock');
    expect(shownWallpaper(null, 'dark')).toBeNull();
  });
});
