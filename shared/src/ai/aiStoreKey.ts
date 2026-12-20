/**
 * The AI data key: a random AES-GCM 256 key, made on the device, that seals the AI store
 * (memories, conversations, turns, letters, the user summary) in place of the master key.
 *
 * It is kept as the sealed setting `aiStoreKey`, sealed with the master key like every other
 * sealed setting, so a re-encryption under a new master key re-seals this one setting (its
 * settings phase) and the AI store opens afterwards exactly as before. The server holds it as
 * ciphertext only. On the device it is imported as a non-extractable key held in memory and
 * dropped when the session ends.
 *  - Made once per account: it is saved with `onlyIfAbsent` (PUT /api/settings), so the server
 *    stores it only when there is none. Two devices can never end up with two keys: the one
 *    that loses the race is answered with the stored one and uses that.
 *  - `moved`: every record sealed with the master key before the key existed has been sealed
 *    again with it (the one-time move, Sam's moveToAiKey). Records sealed before it still open
 *    with the master key until then.
 */
import { z } from 'zod';

/** The sealed setting holding the AI data key. */
export const AI_STORE_KEY_SETTING = 'aiStoreKey';

/** The AI data key's value, as sealed in the setting. */
export const aiStoreKeyValueSchema = z.object({
  v: z.literal(1),
  /** The key's 32 bytes, base64 (44 characters). */
  key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/, 'Not a 32-byte key'),
  /** The records sealed before the key have all been moved to it. */
  moved: z.boolean(),
}).strict();

export type AiStoreKeyValue = z.infer<typeof aiStoreKeyValueSchema>;

/** The setting's value if it is a well-formed AI data key, else null. */
export function parseAiStoreKeyValue(value: unknown): AiStoreKeyValue | null {
  const parsed = aiStoreKeyValueSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
