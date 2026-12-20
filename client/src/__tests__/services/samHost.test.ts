import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Sam's browser host: only two destinations, credentials attached here and never by Sam,
// Chronicles reads only in Extended, the master key kept in the encryption context and the AI
// store's records sealed with the AI data key.

vi.mock('../../services/api.js', () => ({
  aiChat: { status: vi.fn(async () => null), refusal: vi.fn(async () => null) },
}));

import { createBrowserHost, HostRefusal, lightModelFor } from '../../services/samHost.js';
import { setAiConfig, DEFAULT_AI_CONFIG, type AiConfig } from '../../services/aiAssistant.js';
import { setEgressAccount, recordAiChoice } from '../../services/deviceConsent.js';
import { clearAiStatus, setAiStatus } from '../../services/aiAccess.js';
import { useAssistantStore, resetAssistantStore } from '../../stores/assistantStore.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { loadAiPrivacy, clearAiPrivacy } from '../../services/aiPrivacy.js';
import type { AiChatStatus } from '@shared/validation/schemas.js';

const USER_ID = '0123456789abcdef0123456789abcdef';
const OK: AiChatStatus = {
  consentAt: '2026-11-01T00:00:00Z', consentVersion: 2, blocked: false, aiUserId: USER_ID,
  enforcement: { level: 'ok', pausedUntil: null, refusals24h: 0, refusals30d: 0 },
};
const claude: AiConfig = { ...DEFAULT_AI_CONFIG, enabled: true, chatEnabled: true, provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-secret' };
const ORIGIN = 'https://chronicles.test';

/* A stand-in for the encryption context: AES-GCM with a key only it holds */
async function fakeCipher() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  return {
    encryptBytes: vi.fn(async (data: ArrayBuffer, aad?: string) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...(aad !== undefined ? { additionalData: new TextEncoder().encode(aad) } : {}) }, key, data);
      return { ciphertext, iv: toB64(iv) };
    }),
    decryptBytes: vi.fn(async (ciphertext: ArrayBuffer, iv: string, aad?: string) =>
      crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv), ...(aad !== undefined ? { additionalData: new TextEncoder().encode(aad) } : {}) }, key, ciphertext)),
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function hostWith(fetchImpl = vi.fn(async () => json({ ok: true }))) {
  const cipher = await fakeCipher();
  // The AI data key, as the session holds it (services/aiStoreKey.ts reads and makes it: tested there)
  const aiKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const host = createBrowserHost({
    ...cipher, accountUserId: () => 'acc-uuid', fetch: fetchImpl as unknown as typeof fetch, origin: ORIGIN,
    aiRecordKeys: { sealingKey: async () => aiKey, openingKey: async () => aiKey },
  });
  return { host, fetchImpl, cipher };
}

beforeEach(() => {
  localStorage.clear();
  setEgressAccount('tag-sam-host');
  recordAiChoice(true);
  setAiConfig(claude, null);
  setAiStatus(OK);
  resetAssistantStore();
  useAssistantStore.setState({ loaded: true, settings: { name: 'Sam', mode: 'standard' } });
});
afterEach(() => { setAiConfig(null, null); clearAiStatus(); setEgressAccount(null); clearAiPrivacy(); });

describe('destinations', () => {
  it('refuses any destination but Chronicles and the provider', async () => {
    const { host, fetchImpl } = await hostWith();
    await expect(host.request({ destination: 'elsewhere' as never, method: 'GET', path: 'https://evil.example/x' })).rejects.toBeInstanceOf(HostRefusal);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Chronicles: only the AI store routes, same origin, with the CSRF header and the session cookie', async () => {
    const { host, fetchImpl } = await hostWith();
    for (const path of ['/api/entries', '/api/ai-chat', '//evil.example/api/ai/memories', '/api/ai/../auth/me', '/api/ai/%2e%2e/settings', 'https://evil.example/api/ai/memories']) {
      await expect(host.request({ destination: 'chronicles', method: 'GET', path })).rejects.toBeInstanceOf(HostRefusal);
    }
    expect(fetchImpl).not.toHaveBeenCalled();

    const res = await host.request({ destination: 'chronicles', method: 'PUT', path: '/api/ai/memories/abc?x=1', body: { a: 1 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ai/memories/abc?x=1');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['X-Requested-With']).toBe('XMLHttpRequest');
    expect(init.body).toBe('{"a":1}');
  });

  it('provider: the key and the anonymous id are attached by the host; other paths are refused', async () => {
    const { host, fetchImpl } = await hostWith();
    await expect(host.request({ destination: 'provider', method: 'POST', path: '/v1/files' })).rejects.toBeInstanceOf(HostRefusal);
    await expect(host.request({ destination: 'provider', method: 'POST', path: '//evil.example/v1/messages' })).rejects.toBeInstanceOf(HostRefusal);
    expect(fetchImpl).not.toHaveBeenCalled();

    await host.request({ destination: 'provider', method: 'POST', path: '/v1/messages', body: { model: 'x', metadata: { user_id: 'someone@example.com' }, betas: ['b-1'] } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-secret');
    expect(headers['anthropic-beta']).toBe('b-1');
    const body = JSON.parse(String(init.body));
    expect(body.metadata.user_id).toBe(USER_ID);
    expect(body.betas).toBeUndefined();

    // A body with `fallbacks` gets its beta header, or Anthropic answers 400 "Extra inputs are not permitted"
    await host.request({ destination: 'provider', method: 'POST', path: '/v1/messages', body: { model: 'claude-opus-5-5', fallbacks: 'default' } });
    const fallbackHeaders = (fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(fallbackHeaders['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
  });

  it('provider: nothing is sent while In-App AI is paused', async () => {
    setAiStatus({ ...OK, enforcement: { level: 'paused', pausedUntil: new Date(Date.now() + 3_600_000).toISOString(), refusals24h: 10, refusals30d: 10 } });
    const { host, fetchImpl } = await hostWith();
    await expect(host.request({ destination: 'provider', method: 'POST', path: '/v1/messages', body: {} })).rejects.toThrow(/paused/);
    expect(await host.aiHold()).toMatch(/paused/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('streams the body line by line', async () => {
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode('event: a\ndata: {"x"'));
        controller.enqueue(enc.encode(':1}\r\n\nevent: b\n'));
        controller.close();
      },
    });
    const { host } = await hostWith(vi.fn(async () => new Response(stream, { status: 200 })));
    const res = await host.request({ destination: 'provider', method: 'POST', path: '/v1/messages', body: {}, stream: true });
    const lines: string[] = [];
    for await (const line of res.lines()) lines.push(line);
    expect(lines).toEqual(['event: a', 'data: {"x":1}', '', 'event: b']);
  });
});

describe('Standard and Extended', () => {
  it('Standard: no Chronicles reader at all', async () => {
    const { host } = await hostWith();
    expect(host.chronicles).toBeNull();
    expect((await host.assistant()).mode).toBe('standard');
  });

  it('Extended: a reader, with hidden topics left out — and it refuses every read once back in Standard', async () => {
    loadAiPrivacy({ appEnabled: false, hiddenTopicIds: [2], hiddenFeatures: [] }, { appEnabled: false, hiddenTopicIds: [2], hiddenFeatures: [] }, true);
    useEntriesStore.setState({
      topics: [{ id: 1, name: 'Journal', icon: null, color: null }, { id: 2, name: 'Private', icon: null, color: null }],
      decryptedEntries: [
        { id: 10, content: '<p>A shared day</p>', metadata: { _taxonomyId: 1 }, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() },
        { id: 11, content: '<p>A hidden day</p>', metadata: { _taxonomyId: 2 }, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() },
        { id: 12, content: '<p>Hidden by its switch</p>', metadata: { _taxonomyId: 1, _aiHidden: true }, isEncrypted: true, createdAt: new Date(), updatedAt: new Date() },
      ],
    } as never);
    useAssistantStore.setState({ settings: { name: 'Sam', mode: 'extended' } });
    const { host } = await hostWith();
    const reader = host.chronicles!;
    expect(reader).not.toBeNull();
    expect(await reader.topics()).toEqual([{ id: 1, name: 'Journal' }]);
    const recent = await reader.recentEntries({ days: 7, limit: 10 });
    expect(recent.map(e => e.text)).toEqual(['A shared day']);
    expect(JSON.stringify(await reader.searchEntries('day'))).not.toContain('hidden');

    useAssistantStore.setState({ settings: { name: 'Sam', mode: 'standard' } });
    expect(host.chronicles).toBeNull();
    await expect(reader.recentEntries({ days: 7, limit: 10 })).rejects.toBeInstanceOf(HostRefusal);
    // The vision too
    expect(typeof reader.vision).toBe('function');
    await expect(reader.vision!()).rejects.toBeInstanceOf(HostRefusal);
  });
});

describe('keys and the rest', () => {
  it('seals with the AI data key, never the master key, bound to the associated data', async () => {
    const { host, cipher } = await hostWith();
    const sealed = await host.seal('a memory', 'chronicles-ai:v1:acc:memories:m1:1');
    expect(sealed.ciphertext).not.toContain('memory');
    expect(cipher.encryptBytes).not.toHaveBeenCalled();
    expect(await host.open(sealed, 'chronicles-ai:v1:acc:memories:m1:1')).toBe('a memory');
    expect(await host.openWithKeyKind!(sealed, 'chronicles-ai:v1:acc:memories:m1:1')).toEqual({ plaintext: 'a memory', underAiKey: true });
    await expect(host.open(sealed, 'chronicles-ai:v1:acc:memories:m1:2')).rejects.toBeTruthy();
  });

  it('a record from before the AI data key opens with the master key, through the encryption context', async () => {
    const { host, cipher } = await hostWith();
    const aad = 'chronicles-ai:v1:acc:memories:m1:1';
    const older = await cipher.encryptBytes(new TextEncoder().encode('an older memory').buffer as ArrayBuffer, aad);
    const sealed = { ciphertext: btoa(String.fromCharCode(...new Uint8Array(older.ciphertext))), iv: older.iv };
    expect(await host.open(sealed, aad)).toBe('an older memory');
    expect(await host.openWithKeyKind!(sealed, aad)).toEqual({ plaintext: 'an older memory', underAiKey: false });
    expect(cipher.decryptBytes).toHaveBeenCalled();
  });

  it('sha256 in base64', async () => {
    const { host } = await hostWith();
    expect(await host.sha256('abc')).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
  });

  it('the provider info carries no key, and a light model per provider', async () => {
    const { host } = await hostWith();
    const info = await host.provider();
    expect(info).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', lightModel: 'claude-haiku-5-5', aiUserId: USER_ID });
    expect(JSON.stringify(info)).not.toContain('sk-ant');
    expect(lightModelFor({ provider: 'openai', model: 'gpt-5' })).toBe('gpt-6-luna');
    expect(lightModelFor({ provider: 'bedrock', model: 'amazon.nova-pro-v1:0' })).toBe('amazon.nova-pro-v1:0');
  });

  it('the shield swaps names for placeholders and puts them back', async () => {
    setAiConfig({ ...claude, privateNames: 'Rosalind Hart' }, null);
    const { host } = await hostWith();
    const sent = host.shield.redact('Lunch with Rosalind Hart at noon');
    expect(sent).not.toContain('Rosalind');
    expect(host.shield.restore(sent)).toBe('Lunch with Rosalind Hart at noon');
  });

  it('refuses to name the account when its id isn’t known', async () => {
    const cipher = await fakeCipher();
    const host = createBrowserHost({ ...cipher, accountUserId: () => null, origin: ORIGIN });
    expect(() => host.accountUserId()).toThrow(HostRefusal);
  });
  it('chatNotes: the saved "Notes for the AI", in Standard and Extended alike ("" when none)', async () => {
    const { host } = await hostWith();
    expect(await host.chatNotes()).toBe('');
    setAiConfig({ ...claude, chatNotes: 'Keep answers short.' }, null);
    expect(await host.chatNotes()).toBe('Keep answers short.');
    useAssistantStore.setState({ settings: { name: 'Sam', mode: 'extended' } });
    expect(await host.chatNotes()).toBe('Keep answers short.');
  });
});
