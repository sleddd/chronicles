import { describe, it, expect } from 'vitest';
import {
  AI_STORE_KEY_SETTING, SEALED_SETTING_KEYS, isBoundSealedValue, parseAiStoreKeyValue, resealAiTurnSchema, settingKeySchema, upsertSettingSchema,
} from '../index.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const SEALED = { ciphertext: 'c2VhbGVkLXZhbHVlLWZvci10ZXN0cw==', iv: 'aXYtaXYtaXYtaXYt', v: 2 };

describe('The AI data key setting', () => {
  it('is a valid setting key, and one the server only ever stores sealed', () => {
    expect(AI_STORE_KEY_SETTING).toBe('aiStoreKey');
    expect(settingKeySchema.safeParse(AI_STORE_KEY_SETTING).success).toBe(true);
    expect(SEALED_SETTING_KEYS).toContain(AI_STORE_KEY_SETTING);
    expect(isBoundSealedValue(SEALED)).toBe(true);
  });

  it('a save of it validates, with or without onlyIfAbsent', () => {
    expect(upsertSettingSchema.safeParse({ key: AI_STORE_KEY_SETTING, value: SEALED }).success).toBe(true);
    const once = upsertSettingSchema.safeParse({ key: AI_STORE_KEY_SETTING, value: SEALED, onlyIfAbsent: true });
    expect(once.success).toBe(true);
    expect(once.success && once.data.onlyIfAbsent).toBe(true);
    // Only `true` is a choice: anything else is refused rather than read as "overwrite"
    expect(upsertSettingSchema.safeParse({ key: AI_STORE_KEY_SETTING, value: SEALED, onlyIfAbsent: false }).success).toBe(false);
    expect(upsertSettingSchema.safeParse({ key: AI_STORE_KEY_SETTING, value: SEALED, onlyIfAbsent: 'yes' }).success).toBe(false);
  });

  it('its sealed value is a 32-byte key and whether the old records have moved, nothing else', () => {
    expect(parseAiStoreKeyValue({ v: 1, key: KEY, moved: false })).toEqual({ v: 1, key: KEY, moved: false });
    expect(parseAiStoreKeyValue({ v: 1, key: KEY, moved: true })?.moved).toBe(true);
    expect(parseAiStoreKeyValue({ v: 1, key: Buffer.alloc(16, 7).toString('base64'), moved: false })).toBeNull();
    expect(parseAiStoreKeyValue({ v: 2, key: KEY, moved: false })).toBeNull();
    expect(parseAiStoreKeyValue({ v: 1, key: KEY })).toBeNull();
    expect(parseAiStoreKeyValue({ v: 1, key: KEY, moved: false, extra: 1 })).toBeNull();
    expect(parseAiStoreKeyValue(null)).toBeNull();
  });
});

describe('A turn sealed again (the move to the AI data key)', () => {
  it('names its seq and the new sealed value, and nothing that could make a new turn or move one', () => {
    const body = { seq: 3, ciphertext: Buffer.alloc(40, 1).toString('base64'), iv: Buffer.alloc(12, 2).toString('base64') };
    expect(resealAiTurnSchema.safeParse(body).success).toBe(true);
    expect(resealAiTurnSchema.safeParse({ ...body, seq: 0 }).success).toBe(false);
    expect(resealAiTurnSchema.safeParse({ ...body, ciphertext: 'not base64!' }).success).toBe(false);
    // Extra fields (an id or a conversation) are dropped: the route takes both from its path
    const parsed = resealAiTurnSchema.parse({ ...body, id: 'x', conversationId: 'y' });
    expect(parsed).toEqual(body);
  });
});
