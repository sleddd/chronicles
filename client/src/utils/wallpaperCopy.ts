/* A copy of the person's own background photo for the Smith app (the sealed
   `wallpaperCopy` setting). Their photos live in their own storage bucket, whose
   keys the app is never given; this small copy, sealed with the account's key
   like every setting, lets it show the same background without them. It is made
   while the photo is the background, and cleared once it no longer is one. */

export const WALLPAPER_COPY_KEY = 'wallpaperCopy';

/** The copy: which photo it was made from (its object key), and the JPEG as base64 */
export interface WallpaperCopy {
  source: string;
  jpeg: string;
}

/** A setting is capped at 64 KB once sealed; the JPEG's base64 keeps well inside it */
export const MAX_COPY_BASE64 = 44_000;

/** Widths and qualities tried in turn, the first that fits being kept */
const ATTEMPTS: { width: number; quality: number }[] = [
  { width: 1280, quality: 0.72 }, { width: 1280, quality: 0.6 }, { width: 1100, quality: 0.55 },
  { width: 960, quality: 0.5 }, { width: 800, quality: 0.45 }, { width: 640, quality: 0.4 },
];

/** The copy's base64 JPEG, made from an opened photo's address, or null when it can't be made small enough */
export async function makeWallpaperCopy(photoUrl: string): Promise<string | null> {
  const photo = await loadImage(photoUrl);
  for (const attempt of ATTEMPTS) {
    const scale = Math.min(1, attempt.width / photo.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64.length <= MAX_COPY_BASE64) return base64;
  }
  return null;
}

/** Whether a saved copy is one made from this photo */
export function copyIsOf(copy: unknown, photoKey: string): boolean {
  return !!copy && typeof copy === 'object' && (copy as { source?: unknown }).source === photoKey;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The photo could not be opened'));
    image.src = url;
  });
}
