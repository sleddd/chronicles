import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LEGACY_FORMATS_UNTIL } from '../../services/sealedFormats.js';

const upsert = vi.fn().mockResolvedValue({});
const getStatus = vi.fn().mockResolvedValue({ icsEnabled: false });
vi.mock('../../services/api.js', () => ({
  settings: { upsert: (...a: unknown[]) => upsert(...a), getAll: vi.fn() },
  calendar: { getStatus: () => getStatus() },
}));
vi.mock('../../contexts/EncryptionContext.js', () => ({ useEncryption: () => ({}) }));

import {
  sealSetting, openSettingsMap, migrateSettings, openStartupSettings, isSealed, settingAad,
  PRIVATE_SETTING_KEYS, SEAL_MARKER_KEY,
} from '../../services/privateSettings.js';
import { openForExport } from '../../services/settingCipher.js';
import { setEgressAccount, recordEgressChoice } from '../../services/deviceConsent.js';
import { featureFlagsFrom } from '../../utils/featureFlags.js';
import { setLegacyMigrationAllowed } from '../../services/sealedFormats.js';
import { encrypt, generateMasterKey } from '@shared/crypto/primitives.js';
import { encryptBytes as rawEncryptBytes, decryptBytes as rawDecryptBytes } from '@shared/crypto/primitives.js';
import { arrayBufferToBase64 } from '@shared/crypto/encoding.js';

// Real AES-GCM, so AAD binding is actually checked
let key: CryptoKey;
const encryptBytes = (data: ArrayBuffer, aad?: string) => rawEncryptBytes(key, data, aad);
const decryptBytes = (ct: ArrayBuffer, iv: string, aad?: string) => rawDecryptBytes(key, ct, iv, aad);
/** A value sealed the pre-v2 way: no AAD, no `v` */
async function unbound(value: unknown) {
  const { ciphertext, iv } = await rawEncryptBytes(key, new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer);
  return { ciphertext: arrayBufferToBase64(ciphertext), iv };
}

beforeEach(async () => {
  key = await generateMasterKey();
  upsert.mockClear();
  getStatus.mockClear();
  localStorage.clear();
  setEgressAccount(null);
  // A browser that knew the account before this sign-in (browserData.ts)
  setLegacyMigrationAllowed(true);
});

describe('settings sealing', () => {
  it('seals a value bound to its key, so the server never sees it, and opens it again', async () => {
    const sealed = await sealSetting('weatherCity', 'Portland, OR', encryptBytes);
    expect(isSealed(sealed)).toBe(true);
    expect(sealed.v).toBe(2);
    expect(JSON.stringify(sealed)).not.toContain('Portland');

    const map: Record<string, unknown> = { weatherCity: sealed, themeMode: 'dark', [SEAL_MARKER_KEY]: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes) };
    expect(await openSettingsMap(map, decryptBytes)).toEqual({ toReseal: [], migrated: true });
    expect(map).toEqual({ weatherCity: 'Portland, OR', themeMode: 'dark' });
  });

  it('will not open a ciphertext moved to another setting', async () => {
    const financeOn = await sealSetting('financeEnabled', true, encryptBytes);
    const map: Record<string, unknown> = { icsIncludeDetails: financeOn };
    await openSettingsMap(map, decryptBytes);
    expect(map.icsIncludeDetails).toBeUndefined();
    expect(settingAad('icsIncludeDetails')).toBe('chronicles:setting:v2:icsIncludeDetails');
  });

  // The "Don't share with AI" choices as this browser believes them: the
  // server's own copy may only add to what is hidden, so a readable value
  // passed off as the sealed copy is never taken
  it('never takes the sealed AI privacy choices readable', async () => {
    const map: Record<string, unknown> = {
      aiPrivacySealed: { appEnabled: true, hiddenTopicIds: [], hiddenFeatures: [] },
      aiPrivacy: { appEnabled: true, hiddenTopicIds: [], hiddenFeatures: [] },
    };
    await openSettingsMap(map, decryptBytes);
    expect(map.aiPrivacySealed).toBeUndefined();
    // The server's readable copy is kept as it is (services/aiPrivacy decides what it may do)
    expect(map.aiPrivacy).toEqual({ appEnabled: true, hiddenTopicIds: [], hiddenFeatures: [] });

    const sealed = await sealSetting('aiPrivacySealed', { appEnabled: false, hiddenTopicIds: [7], hiddenFeatures: [] }, encryptBytes);
    const opened: Record<string, unknown> = { aiPrivacySealed: sealed };
    await openSettingsMap(opened, decryptBytes);
    expect(opened.aiPrivacySealed).toEqual({ appEnabled: false, hiddenTopicIds: [7], hiddenFeatures: [] });
  });

  it('never opens the AI data key into a map of settings (only services/aiStoreKey.ts opens it, where it is used)', async () => {
    const map: Record<string, unknown> = {
      aiStoreKey: await sealSetting('aiStoreKey', { v: 1, key: 'A'.repeat(43) + '=', moved: true }, encryptBytes),
      weatherCity: await sealSetting('weatherCity', 'Portland, OR', encryptBytes),
    };
    await openSettingsMap(map, decryptBytes);
    expect(map).toEqual({ weatherCity: 'Portland, OR' });
  });

  it('drops a value that will not decrypt so callers fall back to defaults', async () => {
    const map: Record<string, unknown> = { timezone: { ciphertext: 'AAAA', iv: 'AAAAAAAAAAAAAAAA', v: 2 } };
    await openSettingsMap(map, decryptBytes);
    expect(map).toEqual({});
  });
});

describe('the one-time move to v2', () => {
  // The legacy window is closed in the app; these keep the migration path tested
  // in case it's ever reopened (LEGACY_FORMATS_UNTIL in sealedFormats.ts)
  let clock: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { clock = vi.spyOn(Date, 'now').mockReturnValue(LEGACY_FORMATS_UNTIL - 86_400_000); });
  afterEach(() => { clock.mockRestore(); });
  it('before the marker: opens unbound values, re-seals them bound, starts the feed switch off, then writes the marker', async () => {
    getStatus.mockResolvedValue({ icsEnabled: true });
    const map: Record<string, unknown> = {
      nutritionGoals: await unbound({ iron: 18 }),
      imagesEnabled: true, // private: its plaintext is never taken, even before the marker
      themeMode: 'dark',
    };
    const opened = await openSettingsMap(map, decryptBytes);
    expect(opened.migrated).toBe(false);
    expect(opened.toReseal.sort()).toEqual(['nutritionGoals']);
    expect(map.imagesEnabled).toBeUndefined();
    expect(map.nutritionGoals).toEqual({ iron: 18 });

    const resealed = await migrateSettings(map, opened, encryptBytes);
    const written = Object.fromEntries(upsert.mock.calls);
    expect(Object.keys(written).sort()).toEqual(['icsFeedEnabled', 'nutritionGoals', SEAL_MARKER_KEY].sort());
    for (const v of Object.values(written)) expect((v as { v?: number }).v).toBe(2);
    expect(resealed.nutritionGoals).toBe(written.nutritionGoals);
    // What the server reports about the feed never switches it on
    expect(map.icsFeedEnabled).toBe(false);
    expect(getStatus).not.toHaveBeenCalled();
    // The marker is written last
    expect(upsert.mock.calls.at(-1)?.[0]).toBe(SEAL_MARKER_KEY);
  });

  it('a browser meeting the account for the first time uses unbound values read-only: nothing re-sealed, no marker', async () => {
    setLegacyMigrationAllowed(false);
    const map: Record<string, unknown> = { nutritionGoals: await unbound({ iron: 18 }) };
    const opened = await openSettingsMap(map, decryptBytes);
    expect(map.nutritionGoals).toEqual({ iron: 18 });
    expect(await migrateSettings(map, opened, encryptBytes)).toEqual({});
    expect(upsert).not.toHaveBeenCalled();
  });

  it('a server that leaves out the marker can\'t make the client upload the calendar (downgrade)', async () => {
    getStatus.mockResolvedValue({ icsEnabled: true });
    setEgressAccount('acct');
    const { map } = await openStartupSettings([
      { key: 'calendarSyncEnabled', value: true },
      { key: 'icsIncludeDetails', value: await unbound(true) },
    ], decryptBytes, encryptBytes);
    expect(map.calendarSyncEnabled).toBeUndefined();
    expect(map.icsIncludeDetails).toBeUndefined();
    expect(map.icsFeedEnabled).toBe(false);
  });

  it('once this browser has seen the marker, a missing one still counts (it can\'t be dropped)', async () => {
    await openSettingsMap({ [SEAL_MARKER_KEY]: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes) }, decryptBytes);
    const map: Record<string, unknown> = { timezone: await unbound('UTC') };
    expect((await openSettingsMap(map, decryptBytes)).migrated).toBe(true);
    expect(map.timezone).toBeUndefined();
  });

  it('honours an off-device switch only where this browser turned it on (no replayed true)', async () => {
    setEgressAccount('acct');
    const rows = async () => [
      { key: SEAL_MARKER_KEY, value: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes) },
      { key: 'icsFeedEnabled', value: await sealSetting('icsFeedEnabled', true, encryptBytes) },
    ];
    expect((await openStartupSettings(await rows(), decryptBytes, encryptBytes)).map.icsFeedEnabled).toBe(false);
    recordEgressChoice('icsFeedEnabled', true);
    expect((await openStartupSettings(await rows(), decryptBytes, encryptBytes)).map.icsFeedEnabled).toBe(true);
    recordEgressChoice('icsFeedEnabled', false);
    expect((await openStartupSettings(await rows(), decryptBytes, encryptBytes)).map.icsFeedEnabled).toBe(false);
    // Another account on this browser has its own record
    recordEgressChoice('icsFeedEnabled', true);
    setEgressAccount('other');
    expect((await openStartupSettings(await rows(), decryptBytes, encryptBytes)).map.icsFeedEnabled).toBe(false);
  });

  it('turned off in another browser ends this one\'s record too, so the old true replayed later stays off', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      setEgressAccount('acct');
      const rows = async (on: boolean | null) => [
        { key: SEAL_MARKER_KEY, value: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes) },
        ...(on === null ? [] : [{ key: 'icsFeedEnabled', value: await sealSetting('icsFeedEnabled', on, encryptBytes) }]),
      ];
      const opened = async (on: boolean | null) => (await openStartupSettings(await rows(on), decryptBytes, encryptBytes)).map.icsFeedEnabled;

      // Switched on here, and its save not yet at the server: a read answered
      // from before keeps the record
      recordEgressChoice('icsFeedEnabled', true);
      await opened(false);
      expect(await opened(true)).toBe(true);

      // Later, another browser turns it off: this one reads the sealed false…
      vi.setSystemTime(Date.now() + 5 * 60_000);
      expect(await opened(false)).toBe(false);
      // …and the server's kept copy of the old true no longer switches it on
      expect(await opened(true)).toBe(false);

      // The same when the server just leaves the value out
      recordEgressChoice('icsFeedEnabled', true);
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await opened(null);
      expect(await opened(true)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('writes no marker when a re-seal fails, so the next load tries again', async () => {
    upsert.mockRejectedValueOnce(new Error('offline'));
    const map: Record<string, unknown> = { dashboardConfig: await unbound({ hidden: [] }) };
    const opened = await openSettingsMap(map, decryptBytes);
    await expect(migrateSettings(map, opened, encryptBytes)).rejects.toThrow('offline');
    expect(upsert.mock.calls.map(c => c[0])).not.toContain(SEAL_MARKER_KEY);
  });

  it('after the marker: refuses unbound values (an old ciphertext replayed) and private plaintext', async () => {
    const map: Record<string, unknown> = {
      [SEAL_MARKER_KEY]: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes),
      icsIncludeDetails: await unbound(true),
      calendarSyncEnabled: true,
      displayName: 'Planted',
      accentColor: '#fff',
    };
    const opened = await openSettingsMap(map, decryptBytes);
    expect(opened).toEqual({ toReseal: [], migrated: true });
    expect(map).toEqual({ accentColor: '#fff' });
    await migrateSettings(map, opened, encryptBytes);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('never accepts plaintext for keys that were already private, even before the marker', async () => {
    const map: Record<string, unknown> = { icsIncludeDetails: true, financeEnabled: true, displayName: 'Alex' };
    const opened = await openSettingsMap(map, decryptBytes);
    expect(opened.toReseal).toEqual([]);
    expect(map).toEqual({});
  });

  it('a marker that does not open still counts as migrated (the safe side)', async () => {
    const map: Record<string, unknown> = { [SEAL_MARKER_KEY]: { ciphertext: 'AAAA', iv: 'AAAAAAAAAAAAAAAA', v: 2 }, timezone: await unbound('UTC') };
    expect((await openSettingsMap(map, decryptBytes)).migrated).toBe(true);
    expect(map.timezone).toBeUndefined();
  });

  it('startup hands the loaders the freshly re-sealed blob', async () => {
    const old = await unbound({ hidden: [] });
    const { map, sealed } = await openStartupSettings([{ key: 'dashboardConfig', value: old }], decryptBytes, encryptBytes);
    expect(map.dashboardConfig).toEqual({ hidden: [] });
    expect((sealed('dashboardConfig') as { v?: number }).v).toBe(2);
  });

  it('never takes the AI or image-bucket credentials unbound: an old ciphertext filed under them stays shut', async () => {
    for (const key of ['aiConfig', 'imageStorageConfig']) {
      const { map, sealed } = await openStartupSettings([{ key, value: await unbound({ provider: 'claude' }) }], decryptBytes, encryptBytes);
      expect(map[key]).toBeUndefined();
      expect(upsert.mock.calls.map(c => c[0])).not.toContain(key);
      expect((sealed(key) as { v?: number } | undefined)?.v).not.toBe(2);
    }
  });
});

describe('private keys', () => {
  it('treats every feature switch, Cycle Tracking, the calendar switches and feed details as private', async () => {
    for (const k of ['medicationEnabled', 'foodEnabled', 'allergiesEnabled', 'financeEnabled', 'cycleTrackingEnabled',
      'icsIncludeDetails', 'icsFeedEnabled', 'calendarSyncEnabled', 'googleCalendarId', 'imagesEnabled', 'topicHideText']) {
      expect(PRIVATE_SETTING_KEYS).toContain(k);
    }
    const map: Record<string, unknown> = {
      [SEAL_MARKER_KEY]: await sealSetting(SEAL_MARKER_KEY, true, encryptBytes),
      medicationEnabled: await sealSetting('medicationEnabled', false, encryptBytes),
    };
    await openSettingsMap(map, decryptBytes);
    expect(featureFlagsFrom(map).medicationEnabled).toBe(false);
  });

  it('Export All still opens a pre-v2 value', async () => {
    expect(await openForExport('timezone', await unbound('UTC'), decryptBytes)).toBe('UTC');
    // and a post (string AAD) ciphertext is not a setting
    const post = await encrypt(key, '"x"', { aad: 'chronicles:post:v2:content:abc' });
    await expect(openForExport('timezone', { ciphertext: post.ciphertext, iv: post.iv, v: 2 }, decryptBytes)).rejects.toThrow();
  });
});

describe('rollback guard (aiConfig, imageStorageConfig)', () => {
  it('refuses a value older than one this browser has opened', async () => {
    setEgressAccount('tag-a');
    const { openSetting } = await import('../../services/settingCipher.js');
    const v1 = await sealSetting('aiConfig', { provider: 'anthropic', apiKey: 'old' }, encryptBytes);
    expect(await openSetting('aiConfig', v1, decryptBytes)).toEqual({ provider: 'anthropic', apiKey: 'old' });
    const v2 = await sealSetting('aiConfig', { provider: 'openai', apiKey: 'new' }, encryptBytes);
    expect(await openSetting('aiConfig', v2, decryptBytes)).toEqual({ provider: 'openai', apiKey: 'new' });
    // The server serves the one it kept from before
    await expect(openSetting('aiConfig', v1, decryptBytes)).rejects.toThrow(/older/);
    // Another account in this browser keeps its own count
    setEgressAccount('tag-b');
    expect(await openSetting('aiConfig', v1, decryptBytes)).toEqual({ provider: 'anthropic', apiKey: 'old' });
  });

  it('leaves other settings as they are', async () => {
    setEgressAccount('tag-a');
    const { openSetting } = await import('../../services/settingCipher.js');
    const v = await sealSetting('dashboardConfig', { hidden: [] }, encryptBytes);
    expect(await openSetting('dashboardConfig', v, decryptBytes)).toEqual({ hidden: [] });
  });
});

describe('off-device switch records', () => {
  it('kept under the older email-hash key are not moved to the account (the email comes from the server)', async () => {
    const { egressOn } = await import('../../services/deviceConsent.js');
    setEgressAccount(null);
    localStorage.setItem('chronicles.egress.v1', JSON.stringify({ 'emailhash|calendarSyncEnabled': true }));
    setEgressAccount('tag-a');
    expect(egressOn('calendarSyncEnabled', true)).toBe(false);
  });

  it('are keyed by a tag only the master key can make', async () => {
    const { encryptionService } = await import('@shared/crypto/encryptionService.js');
    const other = await generateMasterKey();
    const a = await encryptionService.accountTag(key, 'egress');
    expect(await encryptionService.accountTag(key, 'egress')).toBe(a);
    expect(await encryptionService.accountTag(other, 'egress')).not.toBe(a);
    // One label only: a second tag under the same fixed IV would expose the key's GCM subkey
    await expect(encryptionService.accountTag(key, 'other' as 'egress')).rejects.toThrow();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });
});
