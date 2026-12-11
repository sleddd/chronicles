/* A small JPEG copy of an opened photo, as base64, for the copies the Smith app is
   given (utils/photoCopy, utils/wallpaperCopy). Sizes and qualities are tried in
   turn and the first that fits is kept. */

export interface ShrinkAttempt {
  /** Longest side (`fit: 'longest'`) or width (`fit: 'width'`), in pixels */
  size: number;
  quality: number;
}

/** The JPEG's base64, or null when none of the attempts is small enough */
export async function shrinkToJpeg(
  photoUrl: string, attempts: ShrinkAttempt[], maxBase64: number, fit: 'longest' | 'width',
): Promise<string | null> {
  const photo = await loadImage(photoUrl);
  const measured = fit === 'width' ? photo.naturalWidth : Math.max(photo.naturalWidth, photo.naturalHeight);
  for (const attempt of attempts) {
    const scale = Math.min(1, attempt.size / measured);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64.length <= maxBase64) return base64;
  }
  return null;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The photo could not be opened'));
    image.src = url;
  });
}
