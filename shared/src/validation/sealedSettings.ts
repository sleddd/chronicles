/**
 * Settings the server must only ever store sealed (`{ ciphertext, iv, v: 2 }`
 * — master-key AES-GCM bound to the key; client/src/services/settingCipher.ts).
 * The client refuses plaintext for these on load; the server refuses to store
 * it, so an old or buggy client can't leave one readable.
 */

/** Feature flags the app knows about — each defaults to enabled when never saved. */
export const KNOWN_FEATURE_FLAGS = [
  'foodEnabled', 'medicationEnabled', 'goalsEnabled', 'milestonesEnabled',
  'exerciseEnabled', 'allergiesEnabled', 'entertainmentEnabled', 'inspirationEnabled',
  'holidaysEnabled', // US holidays on the calendar
  'kitchenEnabled', // the Kitchen section (menu, recipes, shopping lists)
] as const;

/** Opt-in features — off until the user turns them on in Settings. */
export const OPT_IN_FEATURE_FLAGS = ['financeEnabled', 'reconcileEnabled'] as const;

/** Personal settings saved with savePrivateSetting. */
export const PRIVATE_SETTING_KEYS = [
  'displayName', 'weatherCity', 'timezone', 'plannerFilters', 'topicCustomFields', 'planningViews',
  ...KNOWN_FEATURE_FLAGS, ...OPT_IN_FEATURE_FLAGS, 'cycleTrackingEnabled', 'icsIncludeDetails',
  // Private since v2: they decide what leaves the device (calendar) or which features are used
  'calendarSyncEnabled', 'googleCalendarId', 'calendarImportMode', 'icsFeedEnabled', 'imagesEnabled', 'topicHideText',
] as const;

/** Every key the server stores sealed only: private settings, the master-key settings with their own hooks, credentials and the seal marker. */
export const SEALED_SETTING_KEYS: readonly string[] = [
  ...PRIVATE_SETTING_KEYS,
  'nutritionGoals', 'dashboardConfig', 'healthLayout', 'planningOrder', 'plannerOrder', 'symptomChips', 'symptomTriggerReviews', 'taskTypes', 'goalCategories', 'onboarding', 'financeBalance', 'financeIncome', 'wallpaper', 'timeLog', 'habitLog', 'followedShelves', 'aiKitchenPrefs', 'doctorReport', 'wallpaperCopy', 'chatAvatar',
  // The assistant's name, look, voice and mode (shared/src/ai/assistant.ts)
  'aiAssistant',
  // The assistant's token usage and estimated cost by month (shared/src/ai/usage.ts)
  'aiUsage',
  // The letter writers (characters) the person made (shared/src/ai/letters.ts)
  'aiLetterWriters',
  // "What the assistant knows about you": the questionnaire answers (shared/src/ai/aboutYou.ts)
  'aiAboutYou',
  // The assistant's spoken voice: ElevenLabs key and voices, or the browser's (shared/src/ai/voice.ts)
  'aiVoice',
  // The AI data key that seals the assistant's AI store, made once on the device (shared/src/ai/aiStoreKey.ts).
  // Sealed with the master key like the rest, so a re-encryption re-seals it with them
  'aiStoreKey',
  'aiConfig', 'imageStorageConfig',
  // What AI may not see, as the browser believes it (the readable `aiPrivacy` is the server's copy)
  'aiPrivacySealed',
  'settingsSealV2', 'entriesSealV3', 'topicsSealV2', 'dosesSealV2',
];

/** A value sealed bound to its key (the only shape stored for SEALED_SETTING_KEYS). */
export function isBoundSealedValue(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o.ciphertext === 'string' && typeof o.iv === 'string' && o.v === 2 && Object.keys(o).length === 3;
}
