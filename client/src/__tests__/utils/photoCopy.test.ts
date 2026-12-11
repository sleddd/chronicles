import { describe, it, expect } from 'vitest';
import { photoCopyIsOf, photoCopyNeed, PHOTO_COPY_KEY, MAX_PHOTO_COPY_BASE64, withPhotoCopyKept } from '../../utils/photoCopy.js';

describe('photoCopy', () => {
  it('knows which photo a copy was made from', () => {
    expect(photoCopyIsOf({ source: 'img/a', jpeg: 'x' }, 'img/a')).toBe(true);
    expect(photoCopyIsOf({ source: 'img/a', jpeg: 'x' }, 'img/b')).toBe(false);
    expect(photoCopyIsOf(null, 'img/a')).toBe(false);
  });

  it('makes a copy made at the old, larger size again', () => {
    const big = { source: 'img/a', jpeg: 'x'.repeat(MAX_PHOTO_COPY_BASE64 + 1) };
    expect(photoCopyIsOf(big, 'img/a')).toBe(false);
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: big }, 'img/a')).toBe('make');
  });

  it('makes a copy for a new or changed photo, takes it off when the photo is gone', () => {
    expect(photoCopyNeed({}, 'img/a')).toBe('make');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, 'img/a')).toBe('none');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, 'img/b')).toBe('make');
    expect(photoCopyNeed({ [PHOTO_COPY_KEY]: { source: 'img/a', jpeg: 'x' } }, undefined)).toBe('remove');
    expect(photoCopyNeed({}, undefined)).toBe('none');
  });
});

describe('withPhotoCopyKept', () => {
  const copy = { source: 'img/a-t', jpeg: 'J' };
  it('keeps the copy through a save that rebuilt the metadata, while its photo is still on the entry', () => {
    const out = withPhotoCopyKept({ _photoCopy: copy }, { _images: [{ key: 'img/a-t' }] });
    expect(out._photoCopy).toEqual(copy);
  });
  it('drops it once the photo is gone from the entry', () => {
    expect(withPhotoCopyKept({ _photoCopy: copy }, { _images: [{ key: 'img/b-t' }] })._photoCopy).toBeUndefined();
    expect(withPhotoCopyKept({ _photoCopy: copy }, {})._photoCopy).toBeUndefined();
  });
  it('lets a save that names the key decide', () => {
    const out = withPhotoCopyKept({ _photoCopy: copy }, { _images: [{ key: 'img/a-t' }], _photoCopy: undefined });
    expect(out._photoCopy).toBeUndefined();
  });
});
