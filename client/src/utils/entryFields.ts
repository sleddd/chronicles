import type { DecryptedPost } from '@shared/crypto/types';

/** An entry's custom fields ({} when it has none) */
export function fieldsOf(entry: Pick<DecryptedPost, 'metadata'>): Record<string, unknown> {
  return ((entry.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown> | undefined) ?? {};
}
