import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const seal = vi.fn(async () => ({ contentEncrypted: 'c', contentIv: 'i', metadataEncrypted: 'm', metadataIv: 'j' }));
vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => ({ encryptPost: seal, decryptBytes: vi.fn() }) }));
// The re-seal route: 1 = saved, 0 = the entry changed on the server since it loaded
let resealResult = 1;
const reseal = vi.fn(async (_list: { id: number }[]) => ({ resealed: resealResult }));
vi.mock('@/services/api', () => ({ entries: { reseal: (list: { id: number }[]) => reseal(list) } }));
let appInUse = true;
vi.mock('@/hooks/useAiPrivacy', () => ({ useAiAppInUse: () => appInUse }));
const savedIds = () => reseal.mock.calls.map(([list]) => list[0].id);
let release: () => void = () => {};
// The photo opens only when the test lets it
const openPhoto = vi.fn(() => new Promise<string>(resolve => { release = () => resolve('blob:photo'); }));
vi.mock('@/services/imageStorage', () => ({ isImageStorageConfigured: () => true, getImageObjectUrl: () => openPhoto() }));
vi.mock('@/utils/photoCopy', async importOriginal => ({
  ...(await importOriginal<typeof import('@/utils/photoCopy')>()),
  makePhotoCopy: async () => 'JPEG',
}));

import { usePhotoCopies } from '@/hooks/usePhotoCopies';
import { useEntriesStore } from '@/stores/entriesStore';
import type { MediaItem } from '@/utils/media';

const entry = (id: number) => ({ id, content: '<p>Dune</p>', metadata: { _taxonomyId: 5 }, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() });
const item = (id: number) => ({ id, image: { key: `img/${id}-t`, iv: 'iv', mimeType: 'image/jpeg' } }) as unknown as MediaItem;

describe('usePhotoCopies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resealResult = 1;
    appInUse = true;
    useEntriesStore.getState().setDecryptedEntries([entry(1), entry(2)] as never);
  });

  it('keeps a copy whose photo was opening while the journal changed', async () => {
    const { rerender } = renderHook(({ items }) => usePhotoCopies(items), { initialProps: { items: [item(1)] } });
    // The journal changes (a sync) while the first photo is still opening
    rerender({ items: [item(1), item(2)] });
    release();
    await waitFor(() => expect(savedIds()).toContain(1));
    const meta = useEntriesStore.getState().decryptedEntries.find(e => e.id === 1)?.metadata as Record<string, unknown>;
    expect(meta._photoCopy).toEqual({ source: 'img/1-t', jpeg: 'JPEG' });
    // …and the second pass then makes the other one
    await waitFor(() => expect(openPhoto).toHaveBeenCalledTimes(2));
    release();
    await waitFor(() => expect(savedIds()).toContain(2));
    expect(reseal).toHaveBeenCalledTimes(2);
  });

  it('makes no copies for an account that doesn’t use the Smith app', async () => {
    appInUse = false;
    renderHook(() => usePhotoCopies([item(1)]));
    await new Promise(r => setTimeout(r, 20));
    expect(openPhoto).not.toHaveBeenCalled();
    expect(reseal).not.toHaveBeenCalled();
  });

  it('leaves an entry that changed elsewhere as this browser holds it', async () => {
    resealResult = 0;
    renderHook(() => usePhotoCopies([item(1)]));
    release();
    await waitFor(() => expect(savedIds()).toContain(1));
    const meta = useEntriesStore.getState().decryptedEntries.find(e => e.id === 1)?.metadata as Record<string, unknown>;
    expect(meta._photoCopy).toBeUndefined();
  });

  it('takes the copy off once the photo is gone', async () => {
    useEntriesStore.getState().setDecryptedEntries([
      { ...entry(1), metadata: { _taxonomyId: 5, _photoCopy: { source: 'img/1-t', jpeg: 'JPEG' } } },
    ] as never);
    renderHook(() => usePhotoCopies([{ id: 1 } as unknown as MediaItem]));
    await waitFor(() => expect(savedIds()).toContain(1));
    expect(openPhoto).not.toHaveBeenCalled();
    const meta = useEntriesStore.getState().decryptedEntries.find(e => e.id === 1)?.metadata as Record<string, unknown>;
    expect('_photoCopy' in meta).toBe(false);
  });
});
