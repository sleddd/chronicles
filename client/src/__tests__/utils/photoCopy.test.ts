import { describe, it, expect } from 'vitest';
import { photoCopyIsOf, photoCopyNeed, PHOTO_COPY_KEY } from '../../utils/photoCopy.js';

describe('photoCopy', () => {
  it('knows which photo a copy was made from', () => {
    expect(photoCopyIsOf({ source: 'img/a', jpeg: 'x' }, 'img/a')).toBe(true);
    expect(photoCopyIsOf({ source: 'img/a', jpeg: 'x' }, 'img/b')).toBe(false);
    expect(photoCopyIsOf(null, 'img/a')).toBe(false);
  });

  it('makes a copy for a new or changed photo, takes it off when the photo is gone', () => {
    expect(photoCopyNeed({}, 'img/a')).toBe('make');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, 'img/a')).toBe('none');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, 'img/b')).toBe('make');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, undefined)).toBe('remove');
    expect(photoCopyNeed({}, undefined)).toBe('none');
  });
});
