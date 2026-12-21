/**
 * An in-memory host for Sam's tests (never shipped to an app): a fake /api/ai server that keeps
 * the wire contract (the shared zod schemas, versions exactly one up, turns exactly the next seq,
 * pages with `more`, 404 AI_STORE_NOT_ENABLED without tables), a fake seal/open that records the
 * associated data and refuses to open with any other, a shield that swaps names for placeholders,
 * a scripted provider (Anthropic's event stream, tool calls, memory notes, refusals) and a
 * Chronicles reader that counts its calls. Plain TypeScript, like the library.
 */
import {
  AI_STORE_NOT_ENABLED, AI_TURN_OUT_OF_ORDER, AI_USER_SUMMARY_ID, AI_VERSION_CONFLICT, disableAiStoreSchema, postAiExchangeSchema, postAiTurnSchema,
  putAiConversationSchema, putAiLetterSchema, putAiMemorySchema, putAiUserSummarySchema, resealAiTurnSchema,
  type AiConversationRow, type AiLetterRow, type AiMemoryRow, type AiTurnRow, type AiUserSummaryRow, type AssistantSettings,
} from '@chronicles/shared';
import type { ModelCallUsage, ModelPrice } from '@chronicles/shared';
import type { ChroniclesEntry, ChroniclesReader, HostRequest, HostResponse, OpenedWithKey, ProviderInfo, SamHost } from '../contract.js';

// ---------------------------------------------------------------------------------------------
// Pure helpers: base64 and SHA-256 (no platform APIs)
// ---------------------------------------------------------------------------------------------

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return bytes;
}

function utf8Text(bytes: number[]): string {
  let text = '';
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index];
    let code: number;
    if (first < 0x80) { code = first; index += 1; }
    else if (first < 0xe0) { code = ((first & 31) << 6) | (bytes[index + 1] & 63); index += 2; }
    else if (first < 0xf0) { code = ((first & 15) << 12) | ((bytes[index + 1] & 63) << 6) | (bytes[index + 2] & 63); index += 3; }
    else { code = ((first & 7) << 18) | ((bytes[index + 1] & 63) << 12) | ((bytes[index + 2] & 63) << 6) | (bytes[index + 3] & 63); index += 4; }
    text += String.fromCodePoint(code);
  }
  return text;
}

export function base64Encode(bytes: number[]): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = (bytes[index] << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    output += BASE64_ALPHABET[(chunk >> 18) & 63] + BASE64_ALPHABET[(chunk >> 12) & 63];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[(chunk >> 6) & 63] : '=';
    output += index + 2 < bytes.length ? BASE64_ALPHABET[chunk & 63] : '=';
  }
  return output;
}

export function base64Decode(text: string): number[] {
  const clean = text.replace(/=+$/, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of clean) {
    const value = BASE64_ALPHABET.indexOf(character);
    if (value < 0) throw Object.assign(new Error('not base64'), { name: 'InvalidCharacterError' });
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 255); }
  }
  return bytes;
}

const SHA256_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** SHA-256 of a string's UTF-8 bytes, base64 (as the host's sha256). */
export function sha256Base64(text: string): string {
  const message = utf8Bytes(text);
  const bitLength = message.length * 8;
  message.push(0x80);
  while (message.length % 64 !== 56) message.push(0);
  for (let shift = 56; shift >= 0; shift -= 8) message.push(shift >= 32 ? Math.floor(bitLength / 2 ** shift) & 255 : (bitLength >>> shift) & 255);
  const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const words = new Array<number>(64);
  const rotate = (value: number, count: number) => (value >>> count) | (value << (32 - count));
  for (let offset = 0; offset < message.length; offset += 64) {
    for (let index = 0; index < 16; index++) {
      words[index] = (message[offset + index * 4] << 24) | (message[offset + index * 4 + 1] << 16) | (message[offset + index * 4 + 2] << 8) | message[offset + index * 4 + 3];
    }
    for (let index = 16; index < 64; index++) {
      const sigma0 = rotate(words[index - 15], 7) ^ rotate(words[index - 15], 18) ^ (words[index - 15] >>> 3);
      const sigma1 = rotate(words[index - 2], 17) ^ rotate(words[index - 2], 19) ^ (words[index - 2] >>> 10);
      words[index] = (words[index - 16] + sigma0 + words[index - 7] + sigma1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sum1 + choice + SHA256_CONSTANTS[index] + words[index]) | 0;
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + majority) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0; d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    hash[0] = (hash[0] + a) | 0; hash[1] = (hash[1] + b) | 0; hash[2] = (hash[2] + c) | 0; hash[3] = (hash[3] + d) | 0;
    hash[4] = (hash[4] + e) | 0; hash[5] = (hash[5] + f) | 0; hash[6] = (hash[6] + g) | 0; hash[7] = (hash[7] + h) | 0;
  }
  const bytes: number[] = [];
  for (const value of hash) bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
  return base64Encode(bytes);
}

// ---------------------------------------------------------------------------------------------
// The fake AI store server
// ---------------------------------------------------------------------------------------------

function response(status: number, body: unknown, lines: string[] = []): HostResponse & { body: unknown } {
  return {
    status,
    body,
    json: async () => body,
    lines: async function* () { for (const line of lines) yield line; },
  };
}

interface TurnRowStored extends AiTurnRow {}

export class FakeAiServer {
  enabled = true;
  memories = new Map<string, AiMemoryRow>();
  letters = new Map<string, AiLetterRow>();
  conversations = new Map<string, AiConversationRow>();
  turns = new Map<string, TurnRowStored[]>();
  userSummary: AiUserSummaryRow | null = null;
  /** Rows per page (small, so paging is exercised). */
  pageSize = 50;
  /** Every request it answered. */
  log: { method: string; path: string; body?: unknown }[] = [];
  /** Answer this status for requests whose path includes the key (one-off failures). */
  failNext = new Map<string, number>();
  constructor(private readonly clock: () => Date) {}

  private stamp(): string {
    return this.clock().toISOString();
  }

  /** As the server: since is exclusive, oldest first, a page only cut between different updatedAt values. */
  private page<Row extends { id: string; updatedAt: string }>(rows: Row[], since: string | null): { rows: Row[]; more: boolean } {
    const sorted = rows.filter(row => !since || row.updatedAt > since)
      .sort((first, second) => first.updatedAt.localeCompare(second.updatedAt) || first.id.localeCompare(second.id));
    let taken = 0;
    while (taken < sorted.length) {
      let end = taken;
      while (end < sorted.length && sorted[end].updatedAt === sorted[taken].updatedAt) end++;
      if (taken > 0 && end > this.pageSize) break;
      taken = end;
    }
    return { rows: sorted.slice(0, taken), more: taken < sorted.length };
  }

  private putSealed<Row extends { id: string; version: number; createdAt: string; updatedAt: string; ciphertext: string | null; iv: string | null }>(
    table: Map<string, Row>, id: string, body: { ciphertext: string; iv: string; version: number }, extra: Partial<Row>,
  ): HostResponse {
    const stored = table.get(id);
    // A retried write whose first answer was lost (the same version, ciphertext and IV) is answered with the stored row
    if (stored && body.version === stored.version && body.ciphertext === stored.ciphertext && body.iv === stored.iv) return response(200, { row: stored });
    const expected = stored ? stored.version + 1 : 1;
    if (body.version !== expected) return response(409, { error: AI_VERSION_CONFLICT });
    const now = this.stamp();
    const row = { ...(stored ?? {}), ...extra, id, ciphertext: body.ciphertext, iv: body.iv, version: body.version, createdAt: stored?.createdAt ?? now, updatedAt: now } as Row;
    table.set(id, row);
    return response(200, { row });
  }

  /** POST …/turns, for one turn (also each turn of an exchange). */
  private appendTurn(id: string, body: unknown): HostResponse & { body: unknown } {
    const conversation = this.conversations.get(id);
    if (!conversation) return response(404, { error: 'Not found' });
    const list = this.turns.get(id) ?? [];
    const parsed = postAiTurnSchema.safeParse(body);
    if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
    // A retried turn (the same id, conversation and seq, the same ciphertext and IV) is answered with the stored row, 200
    const retried = list.find(row => row.id === parsed.data.id && row.seq === parsed.data.seq && row.ciphertext === parsed.data.ciphertext && row.iv === parsed.data.iv);
    if (retried) return response(200, { row: retried });
    const lastSeq = list.length ? list[list.length - 1].seq : 0;
    if (parsed.data.seq !== lastSeq + 1) return response(409, { error: AI_TURN_OUT_OF_ORDER });
    if ([...this.turns.values()].some(rows => rows.some(row => row.id === parsed.data.id))) return response(409, { error: 'Turn exists' });
    const now = this.stamp();
    const row: TurnRowStored = { id: parsed.data.id, conversationId: id, seq: parsed.data.seq, ciphertext: parsed.data.ciphertext, iv: parsed.data.iv, createdAt: now };
    this.turns.set(id, [...list, row]);
    this.conversations.set(id, { ...conversation, lastTurnAt: now, updatedAt: now });
    return response(201, { row });
  }

  /** PUT a conversation. */
  private putConversation(id: string, body: unknown): HostResponse & { body: unknown } {
    const parsed = putAiConversationSchema.safeParse(body);
    if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
    const { ciphertext, iv, version, ...meta } = parsed.data;
    const stored = this.conversations.get(id);
    return this.putSealed(this.conversations, id, { ciphertext, iv, version }, { ...meta, lastTurnAt: stored?.lastTurnAt ?? null }) as HostResponse & { body: unknown };
  }

  /** false: a server from before POST …/exchange (it answers 404 No such route). */
  exchangeRoute = true;

  handle(request: HostRequest): HostResponse {
    this.log.push({ method: request.method, path: request.path, ...(request.body !== undefined ? { body: request.body } : {}) });
    for (const [key, status] of this.failNext) {
      if (request.path.includes(key)) { this.failNext.delete(key); return response(status, { error: 'failed on purpose' }); }
    }
    const [pathOnly, queryString = ''] = request.path.split('?');
    const query = new Map(queryString.split('&').filter(Boolean).map(pair => pair.split('=').map(decodeURIComponent) as [string, string]));
    const parts = pathOnly.split('/').filter(Boolean).slice(2); // after "api", "ai"
    if (parts[0] === 'enable') {
      if (request.method === 'GET') return response(200, { enabled: this.enabled });
      if (request.method === 'POST') { this.enabled = true; return response(200, { enabled: true }); }
      const parsed = disableAiStoreSchema.safeParse(request.body);
      if (!parsed.success) return response(400, { error: 'Invalid request' });
      this.enabled = false;
      if (!parsed.data.keep) { this.memories.clear(); this.letters.clear(); this.conversations.clear(); this.turns.clear(); this.userSummary = null; }
      return response(200, { enabled: false });
    }
    if (!this.enabled) return response(404, { error: AI_STORE_NOT_ENABLED });
    const since = query.get('since') ?? null;
    const [resource, id, sub, turnId] = parts;

    // A turn sealed again in place (the move to the AI data key): only one there at that id, conversation and seq
    if (resource === 'conversations' && id && sub === 'turns' && turnId) {
      if (request.method !== 'PUT') return response(404, { error: 'No such route' });
      const parsed = resealAiTurnSchema.safeParse(request.body);
      if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
      const list = this.turns.get(id) ?? [];
      const index = list.findIndex(row => row.id === turnId && row.seq === parsed.data.seq);
      if (index < 0) return response(404, { error: 'Turn not found' });
      const row = { ...list[index], ciphertext: parsed.data.ciphertext, iv: parsed.data.iv };
      this.turns.set(id, list.map((existing, position) => (position === index ? row : existing)));
      return response(200, { row });
    }

    if (resource === 'memories' || resource === 'letters') {
      const table = (resource === 'memories' ? this.memories : this.letters) as Map<string, AiMemoryRow>;
      // (no tombstone is ever pruned here: prunedThrough stays null)
      if (!id && request.method === 'GET') return response(200, { ...this.page([...table.values()], since), prunedThrough: null });
      if (id && request.method === 'PUT') {
        const parsed = (resource === 'memories' ? putAiMemorySchema : putAiLetterSchema).safeParse(request.body);
        if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
        return this.putSealed(table, id, parsed.data, { deletedAt: null });
      }
      if (id && request.method === 'DELETE') {
        const stored = table.get(id);
        if (!stored) return response(404, { error: 'Not found' });
        const row = { ...stored, ciphertext: null, iv: null, version: stored.version + 1, deletedAt: this.stamp(), updatedAt: this.stamp() };
        table.set(id, row);
        return response(200, { row });
      }
    }
    if (resource === 'conversations') {
      if (!id && request.method === 'GET') return response(200, this.page([...this.conversations.values()], since));
      if (id && !sub && request.method === 'PUT') return this.putConversation(id, request.body);
      // A chat turn in one request: the turns in order (stopping at the first refused), then the conversation
      if (id && sub === 'exchange' && request.method === 'POST' && this.exchangeRoute) {
        const parsed = postAiExchangeSchema.safeParse(request.body);
        if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
        const saved: unknown[] = [];
        for (const turn of parsed.data.turns) {
          const appended = this.appendTurn(id, turn);
          const answer = appended.body as { row?: unknown };
          if (appended.status >= 300) return response(appended.status, { ...(answer as object), ...(saved.length ? { savedTurns: saved } : {}) });
          saved.push(answer.row);
        }
        const put = this.putConversation(id, parsed.data.conversation);
        if (put.status >= 300) return response(200, { turns: saved, conversationError: { status: put.status, ...(put.body as object) } });
        return response(200, { turns: saved, conversation: put.body });
      }
      if (id && !sub && request.method === 'DELETE') {
        this.conversations.delete(id);
        this.turns.delete(id);
        return response(200, { deleted: true });
      }
      if (id && sub === 'turns') {
        const conversation = this.conversations.get(id);
        if (!conversation) return response(404, { error: 'Not found' });
        const list = this.turns.get(id) ?? [];
        if (request.method === 'GET') {
          const afterSeq = Number(query.get('afterSeq') ?? 0);
          const limit = Math.min(1000, Number(query.get('limit') ?? 200));
          const after = list.filter(row => row.seq > afterSeq);
          return response(200, { rows: after.slice(0, Math.min(limit, this.pageSize)), more: after.length > Math.min(limit, this.pageSize) });
        }
        if (request.method === 'POST') return this.appendTurn(id, request.body);
      }
    }
    if (resource === 'user-summary') {
      if (request.method === 'GET') return response(200, { row: this.userSummary });
      if (request.method === 'PUT') {
        const parsed = putAiUserSummarySchema.safeParse(request.body);
        if (!parsed.success) return response(400, { error: parsed.error.issues[0].message });
        const expected = this.userSummary ? this.userSummary.version + 1 : 1;
        if (parsed.data.version !== expected) return response(409, { error: AI_VERSION_CONFLICT });
        const now = this.stamp();
        this.userSummary = {
          id: AI_USER_SUMMARY_ID, ciphertext: parsed.data.ciphertext, iv: parsed.data.iv, version: parsed.data.version,
          createdAt: this.userSummary?.createdAt ?? now, updatedAt: now, compiledAt: parsed.data.compiledAt,
        };
        return response(200, { row: this.userSummary });
      }
    }
    return response(404, { error: 'No such route' });
  }

  /** The AI routes asked, without the switch itself. */
  storeRequests(): { method: string; path: string }[] {
    return this.log.filter(entry => !entry.path.startsWith('/api/ai/enable'));
  }
}

// ---------------------------------------------------------------------------------------------
// The scripted provider (Anthropic Messages event stream)
// ---------------------------------------------------------------------------------------------

export interface ScriptedReply {
  text?: string;
  /** Streamed in these pieces instead of whole. */
  chunks?: string[];
  toolCalls?: { name: string; input: Record<string, unknown> }[];
  stopReason?: 'end_turn' | 'tool_use' | 'refusal' | 'max_tokens';
  /** Answer an HTTP error instead. */
  status?: number;
  /** Tokens reported (defaults: 1000 in, 100 out, 0 cache). */
  tokens?: { input?: number; output?: number; cacheWrite?: number; cacheRead?: number };
}

const tokensOf = (reply: ScriptedReply) => ({
  input: reply.tokens?.input ?? 1000, output: reply.tokens?.output ?? 100, cacheWrite: reply.tokens?.cacheWrite ?? 0, cacheRead: reply.tokens?.cacheRead ?? 0,
});

export type Responder = (body: Record<string, unknown>, callNumber: number) => ScriptedReply;

let toolCallCounter = 0;

export function anthropicEvents(reply: ScriptedReply, model: string): string[] {
  const lines: string[] = [];
  const event = (type: string, data: unknown) => { lines.push(`event: ${type}`); lines.push(`data: ${JSON.stringify(data)}`); lines.push(''); };
  const tokens = tokensOf(reply);
  event('message_start', { type: 'message_start', message: { model, usage: { input_tokens: tokens.input, output_tokens: 1, cache_creation_input_tokens: tokens.cacheWrite, cache_read_input_tokens: tokens.cacheRead } } });
  let index = 0;
  event('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
  event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'Thinking it over.' } });
  event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
  event('content_block_stop', { type: 'content_block_stop', index });
  index++;
  const pieces = reply.chunks ?? (reply.text ? [reply.text] : []);
  if (pieces.length) {
    event('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    for (const piece of pieces) event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
    event('content_block_stop', { type: 'content_block_stop', index });
    index++;
  }
  for (const call of reply.toolCalls ?? []) {
    toolCallCounter++;
    event('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${toolCallCounter}`, name: call.name, input: {} } });
    const json = JSON.stringify(call.input);
    event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 5) } });
    event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(5) } });
    event('content_block_stop', { type: 'content_block_stop', index });
    index++;
  }
  const stopReason = reply.stopReason ?? (reply.toolCalls?.length ? 'tool_use' : 'end_turn');
  event('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: tokens.output } });
  event('message_stop', { type: 'message_stop' });
  return lines;
}

/** The same reply as OpenAI Responses stream events. */
export function openaiEvents(reply: ScriptedReply, model: string): string[] {
  const lines: string[] = [];
  const event = (data: Record<string, unknown>) => { lines.push(`event: ${String(data.type)}`); lines.push(`data: ${JSON.stringify(data)}`); lines.push(''); };
  const tokens = tokensOf(reply);
  const usage = { input_tokens: tokens.input + tokens.cacheRead, output_tokens: tokens.output, input_tokens_details: { cached_tokens: tokens.cacheRead } };
  event({ type: 'response.created', response: { model } });
  if (reply.stopReason === 'refusal') {
    event({ type: 'response.refusal.delta', delta: 'I can\'t help with that.' });
    event({ type: 'response.completed', response: { model, usage } });
    return lines;
  }
  for (const piece of reply.chunks ?? (reply.text ? [reply.text] : [])) event({ type: 'response.output_text.delta', delta: piece });
  (reply.toolCalls ?? []).forEach((call, position) => {
    toolCallCounter++;
    const outputIndex = position + 1;
    event({ type: 'response.output_item.added', output_index: outputIndex, item: { type: 'function_call', call_id: `call_${toolCallCounter}`, name: call.name, arguments: '' } });
    const json = JSON.stringify(call.input);
    event({ type: 'response.function_call_arguments.delta', output_index: outputIndex, delta: json.slice(0, 4) });
    event({ type: 'response.function_call_arguments.delta', output_index: outputIndex, delta: json.slice(4) });
    event({ type: 'response.output_item.done', output_index: outputIndex, item: { type: 'function_call', call_id: `call_${toolCallCounter}`, name: call.name, arguments: json } });
  });
  if (reply.stopReason === 'max_tokens') event({ type: 'response.incomplete', response: { model, usage, incomplete_details: { reason: 'max_output_tokens' } } });
  else event({ type: 'response.completed', response: { model, usage } });
  return lines;
}

/** The same reply as a Bedrock Converse answer. */
export function bedrockAnswer(reply: ScriptedReply): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  if (reply.text ?? reply.chunks) content.push({ text: reply.text ?? reply.chunks!.join('') });
  for (const call of reply.toolCalls ?? []) {
    toolCallCounter++;
    content.push({ toolUse: { toolUseId: `tooluse_${toolCallCounter}`, name: call.name, input: call.input } });
  }
  const stopReason = reply.stopReason === 'refusal' ? 'guardrail_intervened'
    : reply.stopReason === 'max_tokens' ? 'max_tokens' : reply.toolCalls?.length ? 'tool_use' : 'end_turn';
  const tokens = tokensOf(reply);
  return {
    output: { message: { role: 'assistant', content } }, stopReason,
    usage: { inputTokens: tokens.input, outputTokens: tokens.output, cacheReadInputTokens: tokens.cacheRead, cacheWriteInputTokens: tokens.cacheWrite },
  };
}

// ---------------------------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------------------------

export interface FakeHostOptions {
  mode?: AssistantSettings['mode'];
  name?: string;
  accountUserId?: string;
  now?: Date;
  chronicles?: boolean;
  names?: Record<string, string>;
}

export class FakeChronicles implements ChroniclesReader {
  calls: string[] = [];
  entries: ChroniclesEntry[] = [
    { id: 1, topic: 'Journal', date: '2026-12-18', text: 'Finished the garden bed with Alice.' },
    { id: 2, topic: 'Meals', date: '2026-12-18', text: 'Lentil soup.' },
  ];
  failing = new Set<string>();
  private check(name: string) {
    this.calls.push(name);
    if (this.failing.has(name)) throw new Error(`${name} failed on purpose`);
  }
  async topics() { this.check('topics'); return [{ id: 1, name: 'Journal' }, { id: 2, name: 'Meals' }]; }
  /** What each recentEntries call asked for. */
  entryRequests: { days: number; limit: number }[] = [];
  async recentEntries(options: { days: number; limit: number }) { this.check('recentEntries'); this.entryRequests.push(options); return this.entries; }
  async searchEntries(query: string, options?: { topic?: string }) {
    this.check('searchEntries');
    return this.entries.filter(entry => (!query || entry.text.toLowerCase().includes(query.toLowerCase())) && (!options?.topic || entry.topic === options.topic));
  }
  async today() { this.check('today'); return 'Dentist at 3 PM.'; }
  async goals() { this.check('goals'); return 'Run a half marathon in May.'; }
  async health() { this.check('health'); return 'Slept 7 hours.'; }
  async vision() { this.check('vision'); return 'Career: build tools people love.'; }
}

export class FakeHost implements SamHost {
  app = 'chronicles-web' as const;
  server: FakeAiServer;
  settings: AssistantSettings;
  hold: string | null = null;
  clock: Date;
  userId: string;
  chronicles: ChroniclesReader | null;
  fakeChronicles: FakeChronicles;
  info: ProviderInfo = { provider: 'anthropic', model: 'claude-sonnet-5-5', lightModel: 'claude-haiku-5-5', aiUserId: 'anon-1234' };
  /** Every provider request body, in order. */
  providerBodies: Record<string, unknown>[] = [];
  /** Every text the shield was asked to redact. */
  redacted: string[] = [];
  refusals = 0;
  /** Prices per million tokens by model id. */
  priceTable: Record<string, ModelPrice> = {
    'claude-sonnet-5-5': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
    'claude-haiku-5-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  };
  /** Every usage record, in order. */
  usage: ModelCallUsage[] = [];
  /** Make recordUsage fail. */
  usageFails = false;
  responder: Responder = () => ({ text: 'Hello.' });
  private names: Record<string, string>;

  constructor(options: FakeHostOptions = {}) {
    this.clock = options.now ?? new Date(2026, 11, 19, 10, 0, 0);
    this.server = new FakeAiServer(() => this.clock);
    this.settings = { name: options.name ?? 'Sam', mode: options.mode ?? 'extended' };
    this.userId = options.accountUserId ?? '11111111-1111-4111-8111-111111111111';
    this.fakeChronicles = new FakeChronicles();
    this.chronicles = options.chronicles === false ? null : this.fakeChronicles;
    this.names = options.names ?? { Alice: '[PERSON_1]', Portland: '[ADDRESS_1]' };
  }

  now(): Date { return new Date(this.clock.getTime()); }
  advance(milliseconds: number): void { this.clock = new Date(this.clock.getTime() + milliseconds); }
  accountUserId(): string { return this.userId; }
  /** The person's display name (null: prompts say "the person"). */
  personDisplayName: string | null = null;
  async personName(): Promise<string | null> { return this.personDisplayName; }
  /** "Notes for the AI". */
  notesForAi = '';
  async chatNotes(): Promise<string> { return this.notesForAi; }
  /** The questionnaire answers (null: never answered). */
  aboutYouAnswers: import('@chronicles/shared').AboutYouAnswers | null = null;
  async aboutYou() { return this.aboutYouAnswers; }
  async assistant(): Promise<AssistantSettings> { return { ...this.settings }; }
  async aiHold(): Promise<string | null> { return this.hold; }
  async provider(): Promise<ProviderInfo> { return { ...this.info }; }
  async reportRefusal(): Promise<void> { this.refusals++; }
  async sha256(text: string): Promise<string> { return sha256Base64(text); }
  async prices(): Promise<Record<string, ModelPrice>> { return { ...this.priceTable }; }
  async recordUsage(call: ModelCallUsage): Promise<void> {
    if (this.usageFails) throw new Error('the usage setting could not be saved');
    this.usage.push(call);
  }

  async request(request: HostRequest): Promise<HostResponse> {
    if (request.destination === 'chronicles') return this.server.handle(request);
    const body = request.body as Record<string, unknown>;
    this.providerBodies.push(body);
    const reply = this.responder(body, this.providerBodies.length);
    if (reply.status) return response(reply.status, { error: { message: 'scripted failure' } });
    if (this.info.provider === 'openai') return response(200, {}, openaiEvents(reply, String(body.model)));
    if (this.info.provider === 'bedrock') return response(200, bedrockAnswer(reply));
    return response(200, {}, anthropicEvents(reply, String(body.model)));
  }

  /** The key seal uses: the AI data key (as a host seals now), or the master key (to make records from before that key). */
  sealKey: 'ai' | 'master' = 'ai';
  /** The keys this host holds: a record under any other doesn't open (as one sealed with a master key since replaced). */
  heldKeys = new Set<'ai' | 'master'>(['ai', 'master']);

  /** Fake AES-GCM: the plaintext, its associated data and which key, base64; opening checks the associated data and the key. */
  async seal(plaintext: string, aad: string): Promise<{ ciphertext: string; iv: string }> {
    const ciphertext = base64Encode(utf8Bytes(JSON.stringify({ aad, plaintext, pad: 'xxxxxxxxxxxxxxxx', key: this.sealKey })));
    const iv = base64Encode(utf8Bytes(String(Math.random()).slice(2, 14).padEnd(12, '0')));
    return { ciphertext, iv };
  }

  async open(sealed: { ciphertext: string; iv: string }, aad: string): Promise<string> {
    return (await this.openWithKeyKind(sealed, aad)).plaintext;
  }

  async openWithKeyKind(sealed: { ciphertext: string; iv: string }, aad: string): Promise<OpenedWithKey> {
    const record = JSON.parse(utf8Text(base64Decode(sealed.ciphertext))) as { aad: string; plaintext: string; key?: 'ai' | 'master' };
    // (A record forged by a test without a key is the master key's, as everything was before the AI data key)
    const key = record.key ?? 'master';
    // As WebCrypto's AES-GCM fails to authenticate: an OperationError
    if (record.aad !== aad || !this.heldKeys.has(key)) throw Object.assign(new Error('The record does not open with this associated data'), { name: 'OperationError' });
    return { plaintext: record.plaintext, underAiKey: key === 'ai' };
  }

  /** Which key a stored record is under, for assertions. */
  keyOf(ciphertext: string | null): 'ai' | 'master' | null {
    if (!ciphertext) return null;
    return (JSON.parse(utf8Text(base64Decode(ciphertext))) as { key?: 'ai' | 'master' }).key ?? 'master';
  }

  /** What a sealed record holds, for assertions. */
  peek(ciphertext: string | null): unknown {
    if (!ciphertext) return null;
    return JSON.parse((JSON.parse(utf8Text(base64Decode(ciphertext))) as { plaintext: string }).plaintext);
  }

  /** Re-seals a stored value with other associated data (a row swapped or rolled back). */
  forgeSealed(value: unknown, aad: string): string {
    return base64Encode(utf8Bytes(JSON.stringify({ aad, plaintext: JSON.stringify(value), pad: 'xxxxxxxxxxxxxxxx' })));
  }

  shield = {
    redact: (text: string): string => {
      this.redacted.push(text);
      let out = text;
      for (const [real, placeholder] of Object.entries(this.names)) out = out.split(real).join(placeholder);
      return out;
    },
    restore: (text: string): string => {
      let out = text;
      for (const [real, placeholder] of Object.entries(this.names)) out = out.split(placeholder).join(real);
      return out;
    },
  };
}

/** The system prompt text of a provider body (Anthropic). */
export function systemTextOf(body: Record<string, unknown>): string {
  const system = body.system as { text: string }[] | undefined;
  return (system ?? []).map(part => part.text).join('\n\n');
}

/** The messages of a provider body as plain role/text pairs (Anthropic). */
/** When a message was sent, as it heads the message (util/time.ts sentAt) */
const SENT_AT = /^\[[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{1,2}:\d{2} [AP]M\] /;

/** The messages sent, each without its sent-at heading unless `keepSentAt` (most tests check what was said, not when). */
export function messagesOf(body: Record<string, unknown>, keepSentAt = false): { role: string; text: string }[] {
  const messages = body.messages as { role: string; content: { type: string; text?: string; content?: string }[] }[];
  return messages.map(message => {
    const text = message.content.map(block => block.text ?? block.content ?? '').join('');
    return { role: message.role, text: keepSentAt ? text : text.replace(SENT_AT, '') };
  });
}

/** Runs a turn to the end and collects its events. */
export async function collect<Event>(events: AsyncIterable<Event>): Promise<Event[]> {
  const all: Event[] = [];
  for await (const event of events) all.push(event);
  return all;
}
