import { describe, expect, it } from 'vitest';
import { copyIsOf, MAX_COPY_BASE64 } from '../../utils/wallpaperCopy.js';

describe('wallpaperCopy', () => {
  it('knows a copy made from this photo', () => {
    expect(copyIsOf({ source: 'img/a', jpeg: 'x' }, 'img/a')).toBe(true);
  });
  it('treats a copy of another photo, or none, as missing', () => {
    expect(copyIsOf({ source: 'img/b', jpeg: 'x' }, 'img/a')).toBe(false);
    expect(copyIsOf(null, 'img/a')).toBe(false);
    expect(copyIsOf('img/a', 'img/a')).toBe(false);
  });
  it('keeps the copy inside the 64 KB a setting may hold once sealed', () => {
    // Sealing adds about a third again (base64 of the ciphertext) plus the iv and wrapping
    const sealedEstimate = Math.ceil((MAX_COPY_BASE64 + 100) * 4 / 3) + 200;
    expect(sealedEstimate).toBeLessThan(64 * 1024);
  });
});
