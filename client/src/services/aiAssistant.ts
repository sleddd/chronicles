/**
 * Bring-your-own AI assistant — fully client-side, like entry images.
 * The user's provider credentials are encrypted with the master key and stored
 * as the `aiConfig` setting (ciphertext the server cannot read). After unlock
 * they are decrypted into module memory and requests go straight from the
 * browser to the chosen provider; the Chronicles server never sees the key,
 * the prompt, or the answer.
 *
 * Used today for calorie estimates on food and exercise entries.
 */

import { isBedrockRegion } from '@shared/validation/awsRegions.js';
import { isHiddenFromAi } from './aiPrivacy.js';
import { aiHold, assertAiNotHeld, reportAiRefusal, requireAiUserId, subscribeAiStatus } from './aiAccess.js';
import { AiDeclinedError } from './aiDeclined.js';
import { PiiRedactor, PII_PLACEHOLDER_NOTE } from '../utils/piiRedact.js';
import { piiNames } from './piiNames.js';
import { arrayBufferToBase64, base64ToArrayBuffer } from '@shared/crypto/encoding.js';
import { isSealed, openSetting, sealSetting, seenRevision } from './settingCipher.js';
import {
  aiChosenHere, aiFeatureChosenHere, grandfatherAi, reconcileAi, reconcileAiFeature, recordAiChoice, recordAiFeatureChoice,
  type AiFeature,
} from './deviceConsent.js';
import {
  bedrockConverse,
  fallbackBedrockModels,
  listBedrockTextModels,
  type BedrockAuth,
  type BedrockCredentials,
  type BedrockModelOption,
} from './bedrock.js';
import {
  classifierTranscript, loopContext, parseClassification, parseReplyClassification, replyClassifierPrompt, riskClassifierPrompt,
  type RiskKind, type RiskResult,
} from '../utils/chatSafety.js';
import { NUTRIENTS, NUTRIENT_KEYS, nutrientSourceOf, type NutrientKey, type NutrientSource } from '../types/nutrition.js';

export type { BedrockAuth, BedrockModelOption };
export type AiProvider = 'anthropic' | 'bedrock' | 'openai';

export type { AiFeature };

export interface AiConfig {
  enabled: boolean;
  provider: AiProvider;
  model: string;
  /** Claude API key or OpenAI API key */
  apiKey: string;
  bedrockRegion: string;
  bedrockAuth: BedrockAuth;
  /** Amazon Bedrock API key (bearer) */
  bedrockApiKey: string;
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  awsSessionToken: string;
  /** Optional — improves calories-burned estimates */
  bodyWeight: string;
  weightUnit: 'lb' | 'kg';
  /** The user's own notes for the AI chat (about them, how they like to be talked to) */
  chatNotes: string;
  /** People's names to keep from AI, one a line (swapped for placeholders before any request — piiNames.ts) */
  privateNames: string;
  /** The floating AI chat — its own switch, off until chosen; estimates work without it */
  chatEnabled: boolean;
  /** AI task planning: sends tasks, goals and visions when its button is pressed (off until agreed to) */
  planEnabled: boolean;
  /** AI insights: sends Journal entries when its button is pressed (off until agreed to) */
  insightsEnabled: boolean;
  /** AI kitchen: menu planning on a budget and recipes from what you have — sends recipes, the budget and (only when ticked) allergies (off until agreed to) */
  kitchenEnabled: boolean;
}

export const DEFAULT_AI_CONFIG: AiConfig = {
  enabled: false,
  provider: 'anthropic',
  // Sonnet is the default for Anthropic (the owner, 2026-12-19)
  model: 'claude-sonnet-5-5',
  apiKey: '',
  bedrockRegion: 'us-east-1',
  bedrockAuth: 'iam',
  bedrockApiKey: '',
  awsAccessKeyId: '',
  awsSecretAccessKey: '',
  awsSessionToken: '',
  bodyWeight: '',
  weightUnit: 'lb',
  chatNotes: '',
  privateNames: '',
  chatEnabled: false,
  planEnabled: false,
  insightsEnabled: false,
  kitchenEnabled: false,
};

/** Suggested models per provider — the Settings form also accepts any model ID. */
export const AI_MODEL_PRESETS: Record<AiProvider, { id: string; label: string }[]> = {
  anthropic: [
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  // Bedrock's picker loads the account's own model list (see listBedrockTextModels);
  // this is only the starter list before that loads
  bedrock: fallbackBedrockModels('us-east-1'),
  openai: [
    { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { id: 'gpt-5-mini', label: 'GPT-5 mini' },
    { id: 'gpt-5', label: 'GPT-5' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
  ],
};

/** Model IDs offered for Bedrock's Mantle endpoint before the Converse switch. */
const LEGACY_BEDROCK_MODEL_IDS = ['anthropic.claude-opus-5-5', 'anthropic.claude-sonnet-5-5', 'anthropic.claude-haiku-4-5'];

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  anthropic: 'Claude (Anthropic API)',
  bedrock: 'Amazon Bedrock',
  openai: 'OpenAI',
};

type EncryptBytesFn = (data: ArrayBuffer, aad?: string) => Promise<{ ciphertext: ArrayBuffer; iv: string }>;
type DecryptBytesFn = (ciphertext: ArrayBuffer, iv: string, aad?: string) => Promise<ArrayBuffer>;

/** Value shape of the `aiConfig` setting: master-key ciphertext. */
export interface EncryptedAiConfig {
  ciphertext: string; // base64
  iv: string;         // base64
  v?: 2;              // bound to the setting's key (settingCipher.ts)
}

// ── In-memory credential state (mirrors the master key's lifecycle) ─────────
let aiConfig: AiConfig | null = null;
let encryptedConfig: EncryptedAiConfig | null = null;

// Dev only: editing this file hot-reloads it, which used to empty the config
// held here, so Estimate and the chat vanished until a sign-in. Hand it to the
// new copy of the module (memory only — nothing is stored; production has no hot reload)
if (import.meta.hot) {
  const kept = import.meta.hot.data as { aiConfig?: AiConfig | null; encryptedConfig?: EncryptedAiConfig | null };
  aiConfig = kept.aiConfig ?? null;
  encryptedConfig = kept.encryptedConfig ?? null;
  import.meta.hot.dispose(data => { data.aiConfig = aiConfig; data.encryptedConfig = encryptedConfig; });
}

const listeners = new Set<() => void>();
function notify(): void { for (const l of listeners) l(); }

/** Subscribe to config changes (async decrypt on init/unlock). Returns unsubscribe. */
export function subscribeAi(listener: () => void): () => void {
  listeners.add(listener);
  // A pause or block (aiAccess.ts) changes what's ready too
  const unsubscribeStatus = subscribeAiStatus(listener);
  return () => { listeners.delete(listener); unsubscribeStatus(); };
}

/** What still has to be filled in before requests can be made (empty = ready). */
export function missingCredentials(cfg: AiConfig): string[] {
  const missing: string[] = [];
  if (cfg.provider === 'bedrock') {
    const region = cfg.bedrockRegion.trim();
    if (!region) missing.push('AWS region');
    // The CSP only allows the listed regions' Bedrock hosts
    else if (!isBedrockRegion(region)) missing.push('a supported AWS region (e.g. us-east-1)');
    if (cfg.bedrockAuth === 'apiKey') {
      if (!cfg.bedrockApiKey.trim()) missing.push('Bedrock API key');
    } else {
      if (!cfg.awsAccessKeyId.trim()) missing.push('access key ID');
      if (!cfg.awsSecretAccessKey.trim()) missing.push('secret access key');
    }
  } else if (!cfg.apiKey.trim()) {
    missing.push(cfg.provider === 'anthropic' ? 'Claude API key' : 'OpenAI API key');
  }
  if (!cfg.model.trim()) missing.push('model');
  return missing;
}

/** Credentials present for the chosen provider — requests can be made. */
export function hasCredentials(cfg: AiConfig): boolean {
  return missingCredentials(cfg).length === 0;
}

/*
 * Whether AI is on is the sealed aiConfig's word AND this browser's own
 * choice (deviceConsent.ts): a sealed config can be replayed by the server —
 * one the user removed, or one with AI on — and nothing would tell a browser
 * that never saw a newer one. So nothing is sent to a provider from a browser
 * where AI wasn't turned on (Settings → In-App AI), whatever the config says.
 */

/** AI is on in the saved config but not chosen in this browser (Settings offers "Turn on here"). */
export function isAiOnButNotHere(): boolean {
  return !!aiConfig && aiConfig.enabled && !aiChosenHere();
}

/** The user turned AI on or off in this browser (Settings). */
export function chooseAiHere(on: boolean): void {
  recordAiChoice(on);
  notify();
}

/** AI is switched on (and chosen in this browser), unlocked, fully configured, and not paused or turned off for the account. */
export function isAiReady(): boolean {
  return !!aiConfig && aiConfig.enabled && aiChosenHere() && hasCredentials(aiConfig) && !aiHold();
}

/** In-App AI is switched on and chosen in this browser (setup may still be unfinished) — the assistant's page is in the nav. */
export function isAiOnHere(): boolean {
  return !!aiConfig && aiConfig.enabled && aiChosenHere();
}

/** The AI is on (here) and its chat switched on — the chat bubble shows (setup may still be unfinished). */
export function isAiChatEnabled(): boolean {
  return !!aiConfig && aiConfig.enabled && aiConfig.chatEnabled === true && aiChosenHere();
}

export type AiFeatureSwitch = 'planEnabled' | 'insightsEnabled' | 'kitchenEnabled';
const FEATURE_SWITCH: Record<AiFeature, AiFeatureSwitch> = { aiPlan: 'planEnabled', aiInsights: 'insightsEnabled', aiKitchen: 'kitchenEnabled' };

/** The feature is switched on, agreed to in this browser, and AI itself is ready: its button shows and may send. */
export function isAiFeatureEnabled(feature: AiFeature): boolean {
  return isAiReady() && aiConfig?.[FEATURE_SWITCH[feature]] === true && aiFeatureChosenHere(feature);
}

/** On in the saved config but not agreed to in this browser (Settings offers "Turn on here"). */
export function isAiFeatureOnButNotHere(feature: AiFeature): boolean {
  return !!aiConfig && aiConfig.enabled && aiConfig[FEATURE_SWITCH[feature]] === true && !aiFeatureChosenHere(feature);
}

/** The owner agreed to the feature's notice in this browser, or turned it off (Settings). */
export function chooseAiFeatureHere(feature: AiFeature, on: boolean): void {
  recordAiFeatureChoice(feature, on);
  notify();
}

/** The name to show for where data goes ("Claude (Anthropic API)"), or '' with no config. */
export function aiProviderName(): string {
  return aiConfig ? AI_PROVIDER_LABELS[aiConfig.provider] : '';
}

/** Latest stored config for the Settings form (null when none / locked). */
export function getAiConfigValue(): AiConfig | null {
  return aiConfig;
}

/** Load the `aiConfig` setting: remember the encrypted blob and decrypt it. */
export async function loadAiConfig(value: unknown, decryptBytes: DecryptBytesFn): Promise<void> {
  aiConfig = null;
  encryptedConfig = null;
  // Before anything is opened (opening notes its revision as seen): a browser
  // that had already seen one counts as having chosen AI, once
  grandfatherAi(seenRevision('aiConfig') > 0);
  try {
    if (!value || typeof value !== 'object') return;
    if (!isSealed(value)) return;
    encryptedConfig = value;
    try {
      const parsed = await openSetting('aiConfig', value, decryptBytes) as Record<string, unknown> | null;
      // Bedrock always signs in with IAM access keys (the API-key option was removed)
      if (parsed && typeof parsed === 'object') {
        const cfg: AiConfig = { ...DEFAULT_AI_CONFIG, ...parsed, bedrockAuth: 'iam' };
        // Model IDs from the old Claude-only Bedrock endpoint don't exist on the
        // Converse API — clear them so Settings asks for a real model
        if (cfg.provider === 'bedrock' && LEGACY_BEDROCK_MODEL_IDS.includes(cfg.model)) cfg.model = '';
        aiConfig = cfg;
      }
    } catch (err) {
      console.warn('AI settings could not be decrypted:', err);
    }
  } finally {
    // Off, missing or unopenable: this browser's choice goes with it, so a
    // config replayed later finds no record here
    reconcileAi(!!aiConfig && aiConfig.enabled);
    reconcileAiFeatures();
    notify();
  }
}

/** A feature that isn't on in the config just read loses this browser's agreement to it */
function reconcileAiFeatures(): void {
  for (const feature of ['aiPlan', 'aiInsights', 'aiKitchen'] as const) {
    reconcileAiFeature(feature, !!aiConfig && aiConfig.enabled && aiConfig[FEATURE_SWITCH[feature]] === true);
  }
}

let reloading: Promise<void> | null = null;
/** Checked since the last unlock / settings change and there's nothing saved — don't ask again */
let checkedNone = false;

/**
 * Unlocked but no config in memory (a live reload of this module in development
 * wipes it, or init raced): read the `aiConfig` setting again and open it, so
 * Estimate and the chat come back without a page refresh. Once at a time.
 */
export function ensureAiConfig(decryptBytes: DecryptBytesFn, loadSettings: () => Promise<{ key: string; value: unknown }[]>): Promise<void> {
  if (aiConfig || checkedNone) return Promise.resolve();
  reloading ??= (async () => {
    if (encryptedConfig) await loadAiConfig(encryptedConfig, decryptBytes);
    if (!aiConfig) {
      const row = (await loadSettings()).find(r => r.key === 'aiConfig');
      if (row && !aiConfig) await loadAiConfig(row.value, decryptBytes);
    }
    if (!aiConfig) { checkedNone = true; reconcileAi(false); reconcileAiFeatures(); }
  })().catch(err => console.warn('AI settings could not be reloaded:', err)).finally(() => { reloading = null; });
  return reloading;
}

/** Re-derive the in-memory config after an unlock (called from EncryptionContext). */
export async function rederiveAiConfig(decryptBytes: DecryptBytesFn): Promise<void> {
  if (aiConfig || !encryptedConfig) return;
  await loadAiConfig(encryptedConfig, decryptBytes);
}

/** Drop decrypted credentials on lock; the encrypted blob stays for unlock. */
export function clearAiConfig(): void {
  aiConfig = null;
  checkedNone = false;
  notify();
}

/** Set (or clear) the config directly — used by the Settings autosave. */
export function setAiConfig(cfg: AiConfig | null, encrypted: EncryptedAiConfig | null): void {
  aiConfig = cfg;
  checkedNone = false;
  encryptedConfig = encrypted;
  notify();
}

/** Encrypt a config for storage in the `aiConfig` setting. */
export async function encryptAiConfig(cfg: AiConfig, encryptBytes: EncryptBytesFn): Promise<EncryptedAiConfig> {
  return sealSetting('aiConfig', cfg, encryptBytes) as Promise<EncryptedAiConfig>;
}

// ── Provider calls ───────────────────────────────────────────────────────────

/** Claude models that run adaptive thinking and accept `output_config.effort`. */
function isClaude5(model: string): boolean {
  return /claude-(opus|sonnet|fable)-5/.test(model);
}

/** Models that take the server-side refusal fallback (`fallbacks: "default"`). */
function supportsServerFallback(model: string): boolean {
  return /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5-1)$/.test(model);
}

interface ClaudeMessage {
  stop_reason: string | null;
  content: { type: string; text?: string }[];
}

function claudeText(res: ClaudeMessage): string {
  if (res.stop_reason === 'refusal') throw new AiDeclinedError();
  return res.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('');
}

/** One turn of a conversation sent to the provider. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface CompleteOptions {
  /** Short JSON answers (estimates) vs free-form chat replies */
  mode: 'json' | 'chat';
  /** Room for the answer, when the mode's usual amount isn't enough (a plan for many tasks) */
  maxTokens?: number;
  /** A safety screening request: if the model declines it, that isn't counted toward the pause (someone in a hard moment is never turned away for it) */
  uncounted?: boolean;
}

const maxTokensFor = (opts: CompleteOptions): number => opts.maxTokens ?? (opts.mode === 'chat' ? 4096 : 2048);

async function completeClaude(cfg: AiConfig, system: string, turns: ChatTurn[], opts: CompleteOptions, userId: string): Promise<string> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // Keys are the user's own, typed into their own browser — there is no
  // server to hold them, which is the point of the zero-knowledge design
  const client = new Anthropic({ apiKey: cfg.apiKey.trim(), dangerouslyAllowBrowser: true, maxRetries: 1 });
  const model = cfg.model.trim();
  // Every request names the account only by its anonymous id (aiAccess.ts): no email, no name
  const params = {
    model,
    max_tokens: maxTokensFor(opts),
    metadata: { user_id: userId },
    system,
    messages: turns.map(t => ({ role: t.role, content: t.content })),
    // A one-number estimate is a simple task — low effort keeps it fast and cheap.
    // A planning or insights answer (which sets its own room) gets medium, so the
    // model's own working doesn't use up the room its answer needs. Chat keeps the default
    ...(opts.mode === 'json' && isClaude5(model) ? { output_config: { effort: opts.maxTokens === undefined ? 'low' as const : 'medium' as const } } : {}),
  };
  try {
    const res = supportsServerFallback(model)
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    return claudeText(res as ClaudeMessage);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('Claude rejected the API key');
    if (err instanceof Anthropic.NotFoundError) throw new Error(`Model "${model}" was not found`);
    if (err instanceof Anthropic.RateLimitError) throw new Error('Claude rate limit reached — try again shortly');
    if (err instanceof Anthropic.APIError && err.status) throw new Error(`Claude API error ${err.status}: ${err.message}`);
    throw err;
  }
}

/** The Bedrock credentials in a config (Sam's browser host signs its requests with them). */
export function bedrockCreds(cfg: AiConfig): BedrockCredentials {
  return {
    region: cfg.bedrockRegion.trim(),
    auth: cfg.bedrockAuth,
    apiKey: cfg.bedrockApiKey,
    accessKeyId: cfg.awsAccessKeyId,
    secretAccessKey: cfg.awsSecretAccessKey,
    sessionToken: cfg.awsSessionToken,
  };
}

/** Every text model the Bedrock account can use in its region (Settings model picker). */
export function listBedrockModels(cfg: AiConfig): Promise<BedrockModelOption[]> {
  return listBedrockTextModels(bedrockCreds(cfg));
}

/** Starter Bedrock model list for a region, shown until the live list loads. */
export function suggestedBedrockModels(region: string): BedrockModelOption[] {
  return fallbackBedrockModels(region);
}

async function completeBedrock(cfg: AiConfig, system: string, turns: ChatTurn[], opts: CompleteOptions, userId: string): Promise<string> {
  return bedrockConverse(bedrockCreds(cfg), cfg.model, system, turns, maxTokensFor(opts), userId);
}

/** OpenAI models that take `reasoning_effort` (GPT-5 family, o1 / o3 / o4) — not gpt-5-chat */
export function isOpenAIReasoning(model: string): boolean {
  const m = model.trim().toLowerCase();
  return (/^gpt-5/.test(m) && !m.includes('chat')) || /^o\d/.test(m);
}

/** How hard an OpenAI reasoning model thinks about a JSON answer: an estimate is a simple task
 *  (low); a planning or insights answer — the ones given their own room — gets medium.
 *  Undefined for everything else (the model's own default). */
function openAIEffort(model: string, opts: CompleteOptions): 'low' | 'medium' | undefined {
  if (opts.mode !== 'json' || !isOpenAIReasoning(model)) return undefined;
  return opts.maxTokens === undefined ? 'low' : 'medium';
}

// No token limit is sent to OpenAI: without one a model may write up to its own
// maximum, which is the most room there is (`opts.maxTokens` is for the others)
async function completeOpenAI(cfg: AiConfig, system: string, turns: ChatTurn[], opts: CompleteOptions, userId: string): Promise<string> {
  const send = (effort: 'low' | 'medium' | undefined) => fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey.trim()}` },
    body: JSON.stringify({
      model: cfg.model.trim(),
      messages: [{ role: 'system', content: system }, ...turns],
      // The account's anonymous id (aiAccess.ts): no email, no name
      safety_identifier: userId,
      ...(opts.mode === 'json' ? { response_format: { type: 'json_object' } } : {}),
      // Reasoning models (GPT-5, o-series) think at medium effort by default, which
      // made a several-item meal estimate take a minute or more
      ...(effort ? { reasoning_effort: effort } : {}),
    }),
  });
  const errorDetail = async (r: Response): Promise<string> => {
    try { return ((await r.json()) as { error?: { message?: string } }).error?.message ?? ''; } catch { return ''; /* non-JSON body */ }
  };
  const effort = openAIEffort(cfg.model, opts);
  let res = await send(effort);
  let detail = res.ok ? '' : await errorDetail(res);
  // A model that doesn't take this effort (or the setting at all): once more, at its own default
  if (effort && res.status === 400 && /reasoning[_ ]effort/i.test(detail)) {
    res = await send(undefined);
    detail = res.ok ? '' : await errorDetail(res);
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('OpenAI rejected the API key');
    throw new Error(`OpenAI error ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const data = await res.json() as { choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[] };
  const choice = data.choices?.[0];
  // Declined: the model's own refusal, or its content filter
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw new AiDeclinedError();
  return choice?.message?.content ?? '';
}

async function completeTurns(cfg: AiConfig, system: string, turns: ChatTurn[], opts: CompleteOptions): Promise<string> {
  // Paused or turned off for the account: nothing is sent, whichever provider.
  // Judged by the status as the server has it: a tab that doesn't hold it yet
  // reads it first (requireAiUserId), and if it can't be read nothing is sent —
  // "not read yet" must never pass for "not paused"
  assertAiNotHeld();
  const userId = await requireAiUserId();
  assertAiNotHeld();
  // Personal details never leave as they are: one placeholder table for the
  // whole request (system prompt and every turn), the real values put back in
  // the answer here, and the table dropped with this call (utils/piiRedact.ts)
  const pii = new PiiRedactor(piiNames(cfg));
  const sentTurns = turns.map(t => ({ ...t, content: pii.redact(t.content) }));
  let sentSystem = pii.redact(system);
  if (pii.size) sentSystem = `${sentSystem}\n\n${PII_PLACEHOLDER_NOTE}`;
  try {
    const answer = cfg.provider === 'anthropic' ? await completeClaude(cfg, sentSystem, sentTurns, opts, userId)
      : cfg.provider === 'bedrock' ? await completeBedrock(cfg, sentSystem, sentTurns, opts, userId)
      : await completeOpenAI(cfg, sentSystem, sentTurns, opts, userId);
    return pii.restore(answer, opts.mode === 'json');
  } catch (err) {
    // Declined, by any provider: counted on the server once (it may pause In-App AI), then the usual error
    if (err instanceof AiDeclinedError && !opts.uncounted) void reportAiRefusal();
    // A browser CORS/network failure surfaces as a bare TypeError
    if (err instanceof TypeError) throw new Error(`Could not reach ${AI_PROVIDER_LABELS[cfg.provider]} — check your connection`);
    throw err;
  }
}

/** One-shot JSON request (calorie/nutrient estimates). */
function complete(cfg: AiConfig, system: string, prompt: string, uncounted = false): Promise<string> {
  return completeTurns(cfg, system, [{ role: 'user', content: prompt }], { mode: 'json', uncounted });
}

/** The answer room every supported model allows */
const FEATURE_TOKENS_FLOOR = 4096;

/**
 * One JSON answer for AI task planning or AI insights. Refused unless that
 * feature is switched on and agreed to in this browser — the check lives here,
 * beside the request, so no caller can send without it.
 */
export async function aiFeatureJson(feature: AiFeature, system: string, prompt: string, maxTokens = 4096): Promise<string> {
  const cfg = requireReady();
  if (!isAiFeatureEnabled(feature)) throw new Error('This AI feature isn’t turned on in this browser');
  const turns: ChatTurn[] = [{ role: 'user', content: prompt }];
  try {
    return await completeTurns(cfg, system, turns, { mode: 'json', maxTokens });
  } catch (err) {
    // A model that can't write that much says so: ask again for what every model can
    const tooMuch = maxTokens > FEATURE_TOKENS_FLOOR && err instanceof Error && /max[_ ]?tokens|maximum (output )?tokens|output token/i.test(err.message);
    if (!tooMuch) throw err;
    return completeTurns(cfg, system, turns, { mode: 'json', maxTokens: FEATURE_TOKENS_FLOOR });
  }
}

/**
 * The safety review of a feature's answer (AI insights). It sends the answer and
 * the start of what was sent, so it is refused like the request itself unless
 * the feature is still on and agreed to in this browser.
 */
export async function classifyFeatureReply(feature: AiFeature, reply: string, sent: string): Promise<RiskKind | null> {
  assertAiNotHeld();
  if (!isAiFeatureEnabled(feature)) throw new Error('This AI feature isn’t turned on in this browser');
  return classifyReply(reply, sent);
}

/** Free-form reply to an ongoing (unsaved) chat with the user's configured model. */
export async function chatReply(system: string, turns: ChatTurn[]): Promise<string> {
  return completeTurns(requireReady(), system, turns, { mode: 'chat' });
}

/** Safety layer 2: rate the latest user message (in context) for risk, and whether they seem stuck asking for the
 *  same answer (`retries`: how often they had it written again). Uses the user's own key. */
export async function classifyRisk(turns: ChatTurn[], retries = 0): Promise<RiskResult> {
  const prompt = [loopContext(turns, retries), classifierTranscript(turns)].filter(Boolean).join('\n\n');
  return parseClassification(await complete(requireReady(), riskClassifierPrompt(), prompt, true));
}

/** Safety layer 2 for replies: the kind of harmful content in an AI reply, or null. */
export async function classifyReply(reply: string, lastUser: string): Promise<RiskKind | null> {
  const prompt = `<user_message>\n${lastUser.slice(0, 2000)}\n</user_message>\n<ai_reply>\n${reply.slice(0, 8000)}\n</ai_reply>`;
  return parseReplyClassification(await complete(requireReady(), replyClassifierPrompt(), prompt, true));
}

// ── Calorie estimates ────────────────────────────────────────────────────────

const SYSTEM_PROMPT =
  'You are a nutrition and fitness assistant inside a personal health journal. ' +
  'You give a single best-estimate number of calories for what the user describes. ' +
  'When details are missing, assume typical portions, an average adult and moderate effort. ' +
  'Reply with only a JSON object of the form {"calories": <integer>} and nothing else.';

/** Pull the calorie number out of a model reply — JSON first, then a bare number. */
export function parseCalories(text: string): number {
  const json = text.match(/\{[\s\S]*\}/);
  let value: unknown;
  if (json) {
    try { value = nutrientValues(JSON.parse(json[0]) as Record<string, unknown>).get('calories'); } catch { /* fall through */ }
  }
  if (value == null) value = text.match(/\d+(\.\d+)?/)?.[0];
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > 20000) throw new Error('The AI did not return a calorie estimate');
  return n;
}

function requireReady(): AiConfig {
  if (!aiConfig || !aiConfig.enabled) throw new Error('In-App AI is off');
  if (!aiChosenHere()) throw new Error('In-App AI isn’t turned on in this browser');
  const missing = missingCredentials(aiConfig);
  if (missing.length) throw new Error(`In-App AI needs: ${missing.join(', ')}`);
  assertAiNotHeld();
  return aiConfig;
}

export interface MealInput {
  description: string;
  mealType?: string;
  ingredients?: string;
}

export interface ExerciseInput {
  description?: string;
  exerciseType?: string;
  durationMinutes?: string;
  distance?: string;
  distanceUnit?: string;
  intensity?: string;
}

/** Calories in a food item, using the given config (Settings test) or the saved one. */
export async function estimateMealCalories(input: MealInput, cfg: AiConfig = requireReady()): Promise<number> {
  const lines = [
    `Food eaten: ${input.description.trim()}`,
    input.mealType ? `Meal: ${input.mealType}` : '',
    input.ingredients?.trim() ? `Ingredients: ${input.ingredients.trim()}` : '',
    'Estimate the total calories (kcal) consumed.',
  ].filter(Boolean);
  return parseCalories(await complete(cfg, SYSTEM_PROMPT, lines.join('\n')));
}

/** Calories burned by a workout, factoring in the user's body weight when set. */
export async function estimateExerciseCalories(input: ExerciseInput): Promise<number> {
  const cfg = requireReady();
  const lines = [
    input.description?.trim() ? `Activity: ${input.description.trim()}` : '',
    input.exerciseType ? `Exercise type: ${input.exerciseType}` : '',
    input.durationMinutes?.trim() ? `Duration: ${input.durationMinutes.trim()} minutes` : '',
    input.distance?.trim() ? `Distance: ${input.distance.trim()} ${input.distanceUnit === 'km' ? 'km' : 'miles'}` : '',
    input.intensity ? `Intensity: ${input.intensity}` : '',
    cfg.bodyWeight.trim() ? `Body weight: ${cfg.bodyWeight.trim()} ${cfg.weightUnit}` : '',
    'Estimate the total calories (kcal) burned.',
  ].filter(Boolean);
  return parseCalories(await complete(cfg, SYSTEM_PROMPT, lines.join('\n')));
}

const NUTRITION_PROMPT =
  'You are a nutrition assistant inside a personal health journal. ' +
  'For a food, drink or supplement the user logged, estimate the nutrients in the amount described. ' +
  'When details are missing, assume a typical single portion (or one dose for a supplement). ' +
  'Use 0 for nutrients the item does not contain. ' +
  'Reply with only a JSON object containing exactly the requested keys with numeric values, and nothing else.';

const NUTRIENT_PROMPT_UNITS: Record<NutrientKey, string> = {
  calories: 'calories (kcal)',
  protein: 'protein (g)',
  carbs: 'carbs (g)',
  fat: 'fat (g)',
  iron: 'iron (mg)',
  vitaminD: 'vitaminD (mcg)',
  vitaminB12: 'vitaminB12 (mcg)',
  vitaminC: 'vitaminC (mg)',
};

/** "Vitamin B12 (mcg)", "vitamin_b12" and "vitaminB12" all read as one key */
const normKey = (k: string): string => k.replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** A number, or a string that starts with one ("12.5 g") */
function numberIn(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const m = v.replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; }
  return NaN;
}

/**
 * Every number in a reply by its normalized key, looking one level into a
 * wrapping object ({ "nutrients": { … } }) — models differ in how they shape it.
 * Top-level keys win.
 */
function nutrientValues(data: Record<string, unknown>): Map<string, number> {
  const out = new Map<string, number>();
  const take = (obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      const n = numberIn(v);
      const key = normKey(k);
      if (Number.isFinite(n) && !out.has(key)) out.set(key, n);
    }
  };
  take(data);
  for (const v of Object.values(data)) if (v && typeof v === 'object' && !Array.isArray(v)) take(v as Record<string, unknown>);
  return out;
}

/** Pull the requested nutrient numbers out of a model reply; throws if any is missing. */
export function parseNutrients(text: string, keys: NutrientKey[]): Partial<Record<NutrientKey, number>> {
  const json = text.match(/\{[\s\S]*\}/);
  if (!json) throw new Error('The AI did not return a nutrition estimate');
  let data: Record<string, unknown>;
  try { data = JSON.parse(json[0]) as Record<string, unknown>; }
  catch { throw new Error('The AI did not return a nutrition estimate'); }
  const found = nutrientValues(data);
  const out: Partial<Record<NutrientKey, number>> = {};
  for (const key of keys) {
    const n = found.get(normKey(key)) ?? NaN;
    const max = NUTRIENTS.find(x => x.key === key)!.max;
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`The AI did not return a usable ${key} estimate`);
    out[key] = key === 'calories' ? Math.round(n) : Number(n.toFixed(Math.abs(n) < 1 ? 2 : 1));
  }
  return out;
}

/** Nutrients in a logged food/drink/supplement — only the requested keys. */
export async function estimateFoodNutrition(
  input: MealInput, keys: NutrientKey[] = NUTRIENT_KEYS, cfg: AiConfig = requireReady(),
): Promise<Partial<Record<NutrientKey, number>>> {
  const lines = [
    `Item: ${input.description.trim()}`,
    input.mealType ? `Logged as: ${input.mealType}` : '',
    input.ingredients?.trim() ? `Ingredients: ${input.ingredients.trim()}` : '',
    // Bare keys, units listed apart: given "calories (kcal)" as a key, GPT models
    // write that whole string as the key and the estimate couldn't be read
    `Estimate these and reply with JSON using exactly these keys: ${keys.join(', ')}.`,
    `Units: ${keys.map(k => NUTRIENT_PROMPT_UNITS[k]).join(', ')}. Values are plain numbers.`,
  ].filter(Boolean);
  return parseNutrients(await complete(cfg, NUTRITION_PROMPT, lines.join('\n')), keys);
}

// ── Entry helpers ────────────────────────────────────────────────────────────

/** The inputs a calorie estimate was based on — a change means it is stale. */
function calorieBasis(kind: 'food' | 'exercise', text: string, cf: Record<string, unknown>): string {
  const keys = kind === 'food'
    ? ['mealDescription', 'mealType', 'ingredients']
    : ['exerciseType', 'duration', 'distance', 'distanceUnit', 'intensity'];
  return JSON.stringify([text.trim(), ...keys.map(k => String(cf[k] ?? '').trim())]);
}

function hasEstimateInputs(kind: 'food' | 'exercise', text: string, cf: Record<string, unknown>): boolean {
  if (kind === 'food') return !!(text.trim() || String(cf.mealDescription ?? '').trim() || String(cf.ingredients ?? '').trim());
  return !!(String(cf.duration ?? '').trim() || String(cf.distance ?? '').trim());
}

/**
 * Estimate an entry's numbers on demand (the "Estimate" button): calories
 * burned for exercise; every missing or AI nutrient for food.
 * `text` is the entry's plain-text content. Returns the updated fields, marked
 * as AI-estimated with the inputs they were based on.
 */
export async function estimateEntryCalories(
  kind: 'food' | 'exercise', text: string, cf: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // Food gets the full nutrient panel; anything typed by hand is kept
  if (kind === 'food') return (await estimateEntryNutrition(text, cf, { refreshAi: true })) ?? cf;
  const calories = await estimateExerciseCalories({
    description: text,
    exerciseType: String(cf.exerciseType ?? ''),
    durationMinutes: String(cf.duration ?? ''),
    distance: String(cf.distance ?? ''),
    distanceUnit: String(cf.distanceUnit ?? ''),
    intensity: String(cf.intensity ?? ''),
  });
  return { ...cf, calories: String(calories), caloriesSource: 'ai', calorieBasis: calorieBasis(kind, text, cf) };
}

/**
 * On save: fill in calories when they are blank, and refresh an earlier AI
 * estimate whose inputs changed. Calories the user typed are never touched.
 * Returns null when nothing needs to change (or AI is off).
 */
export async function autoCaloriesOnSave(
  kind: 'food' | 'exercise', text: string, cf: Record<string, unknown>,
  /** The entry's metadata (at least its topic): an entry hidden from AI is never sent. Required, so no caller can leave the check out */
  meta: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (isHiddenFromAi(meta)) return null;
  if (kind === 'food') return autoNutritionOnSave(text, cf, meta);
  if (!isAiReady() || !hasEstimateInputs(kind, text, cf)) return null;
  const blank = !String(cf.calories ?? '').trim();
  const staleAi = cf.caloriesSource === 'ai' && cf.calorieBasis !== calorieBasis(kind, text, cf);
  if (!blank && !staleAi) return null;
  return estimateEntryCalories(kind, text, cf);
}

// ── Food nutrition ───────────────────────────────────────────────────────────

/** What a food's AI nutrient values were based on — a change means they are stale. */
function nutritionBasis(text: string, cf: Record<string, unknown>): string {
  return calorieBasis('food', text, cf);
}

/** Description the AI sees for a food entry. */
function foodDescription(text: string, cf: Record<string, unknown>): string {
  return [String(cf.mealDescription ?? '').trim(), text.trim()]
    .filter((v, i, all) => v && all.indexOf(v) === i).join(' — ') || String(cf.ingredients ?? '').trim();
}

/** Nutrients on this food entry that the AI should (re)fill. Typed values are never included. */
export function nutrientsToEstimate(
  text: string, cf: Record<string, unknown>, opts: { refreshAi?: boolean } = {},
): NutrientKey[] {
  // A medication dose has no nutrients worth estimating
  if (String(cf.mealType ?? '').toLowerCase() === 'medication') return [];
  const stale = cf.nutritionBasis !== undefined
    ? cf.nutritionBasis !== nutritionBasis(text, cf)
    : cf.calorieBasis !== undefined && cf.calorieBasis !== nutritionBasis(text, cf);
  return NUTRIENT_KEYS.filter(key => {
    const blank = !String(cf[key] ?? '').trim();
    const source = nutrientSourceOf(cf, key);
    if (source === 'manual' && !blank) return false;
    if (blank) return true;
    return source === 'ai' && (opts.refreshAi || stale);
  });
}

/**
 * Estimate the missing (or stale AI) nutrients of a food entry in one request.
 * Returns the updated fields — values marked as AI with the inputs they were
 * based on — or null when there is nothing to estimate.
 */
export async function estimateEntryNutrition(
  text: string, cf: Record<string, unknown>, opts: { refreshAi?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const description = foodDescription(text, cf);
  if (!description) return null;
  const keys = nutrientsToEstimate(text, cf, opts);
  if (keys.length === 0) return null;
  const values = await estimateFoodNutrition({
    description,
    mealType: String(cf.mealType ?? ''),
    ingredients: String(cf.ingredients ?? ''),
  }, keys);
  const sources: Partial<Record<NutrientKey, NutrientSource>> = {
    ...((cf.nutrientSource as Partial<Record<NutrientKey, NutrientSource>> | undefined) ?? {}),
  };
  const next: Record<string, unknown> = { ...cf };
  for (const key of keys) {
    next[key] = String(values[key]);
    sources[key] = 'ai';
  }
  next.nutrientSource = sources;
  if (keys.includes('calories')) { next.caloriesSource = 'ai'; next.calorieBasis = nutritionBasis(text, cf); }
  next.nutritionBasis = nutritionBasis(text, cf);
  return next;
}

/** On save: fill blank nutrients and refresh stale AI ones. Null when AI is off or nothing changes. */
export async function autoNutritionOnSave(text: string, cf: Record<string, unknown>, meta: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (!isAiReady()) return null;
  // Hidden from AI (its own switch or its topic): never sent for an estimate
  if (isHiddenFromAi(meta)) return null;
  return estimateEntryNutrition(text, cf);
}
