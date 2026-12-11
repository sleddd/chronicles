/* A copy of a media entry's own photo for the Smith app (the entry's `_photoCopy`). The
   photo lives in the person's storage bucket, whose keys the app is never given; this
   small JPEG, inside the entry (so sealed with it), lets it show the same picture without
   them. It is made from the photo the shelf shows (the featured one, else the first), and
   records which photo that was, so a changed photo gets a fresh copy and a removed one
   takes its copy with it. Kept out of the entry's fields, so nothing that shares fields
   (the public shelf) ever carries it. */

export const PHOTO_COPY_KEY = '_photoCopy';

/** The copy: which photo it was made from (its object key), and the JPEG as base64 */
export interface PhotoCopy {
  source: string;
  jpeg: string;
}

/** Small enough to sit in an entry's metadata many times over (it is capped at 200 KB sealed) */
export const MAX_PHOTO_COPY_BASE64 = 60_000;

/** Longest sides and qualities tried in turn, the first that fits being kept */
const ATTEMPTS: { edge: number; quality: number }[] = [
  { edge: 480, quality: 0.82 }, { edge: 480, quality: 0.7 }, { edge: 400, quality: 0.65 }, { edge: 320, quality: 0.6 },
];

/** The copy's base64 JPEG, made from an opened photo's address, or null when it can't be made small enough */
export async function makePhotoCopy(photoUrl: string): Promise<string | null> {
  const photo = await loadImage(photoUrl);
  for (const attempt of ATTEMPTS) {
    const scale = Math.min(1, attempt.edge / Math.max(photo.naturalWidth, photo.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64.length <= MAX_PHOTO_COPY_BASE64) return base64;
  }
  return null;
}

/** Whether an entry's copy was made from this photo */
export function photoCopyIsOf(copy: unknown, photoKey: string): boolean {
  return !!copy && typeof copy === 'object' && (copy as { source?: unknown }).source === photoKey;
}

/** What an entry's copy needs: made (or made again) from this photo, taken off (no photo now), or nothing */
export function photoCopyNeed(metadata: Record<string, unknown> | undefined, photoKey: string | undefined): 'make' | 'remove' | 'none' {
  const copy = metadata?.[PHOTO_COPY_KEY];
  if (!photoKey) return copy ? 'remove' : 'none';
  return photoCopyIsOf(copy, photoKey) ? 'none' : 'make';
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The photo could not be opened'));
    image.src = url;
  });
}
