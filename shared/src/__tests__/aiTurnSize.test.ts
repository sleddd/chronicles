/**
 * A turn the schema accepts must fit what the server takes sealed (AI_SEALED_MAX.turns base64
 * characters), whatever language it is written in: the field caps count characters, the server
 * counts bytes.
 */
import { describe, expect, it } from 'vitest';
import {
  AI_TURN_MAX_BYTES, AI_TURN_MAX_MEMORY_CHANGES, aiTurnSchema, utf8ByteLength, type AiMemory,
} from '../ai/records.js';
import { AI_SEALED_MAX, aiRecordAad, aiTurnAad } from '../ai/wire.js';

const GCM_TAG_BYTES = 16;
/** The base64 length of what sealing this turn would send: its JSON in UTF-8, plus the tag. */
const sealedBase64Length = (turn: unknown) => Math.ceil((utf8ByteLength(JSON.stringify(turn)) + GCM_TAG_BYTES) / 3) * 4;

const turn = (over: Record<string, unknown> = {}) => ({ role: 'assistant', content: '', previousTurnHash: '', ...over });

const memory = (text: string): AiMemory => ({
  text, kind: 'fact', tags: [], state: 'current', relatedIds: [], source: 'conversation', editedByPerson: false,
});
const memoryChange = (text: string) => ({ op: 'update', memoryId: crypto.randomUUID(), before: memory(text), after: memory(text) });

describe('turn size', () => {
  it('the byte cap is what the wire cap holds: 3 bytes per 4 base64 characters, less the tag', () => {
    expect(AI_TURN_MAX_BYTES).toBe(1_124_984);
    expect(Math.ceil((AI_TURN_MAX_BYTES + GCM_TAG_BYTES) / 3) * 4).toBe(AI_SEALED_MAX.turns);
  });

  it('counts UTF-8 bytes as TextEncoder does', () => {
    for (const text of ['', 'plain', 'café', '日本語のテキスト', 'emoji 🙂 and 👩‍👩‍👧', 'lone \ud800 surrogate', '\u0001control']) {
      expect(utf8ByteLength(text), text).toBe(new TextEncoder().encode(text).length);
    }
  });

  it('a turn within every field cap but too many bytes once written out is refused', () => {
    // 200,000 characters of Japanese (3 bytes each) and 400,000 of it again in `sent`: 1.8 million bytes
    const japanese = 'あ'.repeat(200_000);
    const tooBig = turn({ content: japanese, sent: 'あ'.repeat(400_000) });
    const parsed = aiTurnSchema.safeParse(tooBig);
    expect(parsed.success).toBe(false);
    expect(sealedBase64Length(tooBig)).toBeGreaterThan(AI_SEALED_MAX.turns);
    // The same lengths in ASCII fit
    expect(aiTurnSchema.safeParse(turn({ content: 'a'.repeat(200_000), sent: 'a'.repeat(400_000) })).success).toBe(true);
  });

  it('control characters, escaped as six bytes each in JSON, are counted as written', () => {
    const control = '\u0001'.repeat(190_000);
    expect(utf8ByteLength(JSON.stringify(control))).toBe(190_000 * 6 + 2);
    expect(aiTurnSchema.safeParse(turn({ content: control })).success).toBe(false);
  });

  it('memory changes are capped in number, and count toward the bytes', () => {
    const changes = (count: number, text = 'x') => Array.from({ length: count }, () => memoryChange(text));
    expect(aiTurnSchema.safeParse(turn({ memoryChanges: changes(AI_TURN_MAX_MEMORY_CHANGES) })).success).toBe(true);
    expect(aiTurnSchema.safeParse(turn({ memoryChanges: changes(AI_TURN_MAX_MEMORY_CHANGES + 1) })).success).toBe(false);
    // 50 changes of two 2,000-character memories in Chinese (3 bytes a character) beside a long reply: over the cap
    const heavy = turn({ content: '中'.repeat(180_000), memoryChanges: changes(AI_TURN_MAX_MEMORY_CHANGES, '记'.repeat(2_000)) });
    expect(sealedBase64Length(heavy)).toBeGreaterThan(AI_SEALED_MAX.turns);
    expect(aiTurnSchema.safeParse(heavy).success).toBe(false);
  });

  it('every turn the schema accepts fits the wire cap, right up to the edge', () => {
    // `sent` filled with 3-byte characters (and ASCII for the remainder) to exactly the byte cap, as
    // parsed (with its defaults filled in: what is sealed)
    const empty = aiTurnSchema.parse(turn({ sent: '' }));
    const room = AI_TURN_MAX_BYTES - utf8ByteLength(JSON.stringify(empty));
    const exactly = { ...empty, sent: '語'.repeat(Math.floor(room / 3)) + 'a'.repeat(room % 3) };
    expect(utf8ByteLength(JSON.stringify(exactly))).toBe(AI_TURN_MAX_BYTES);
    const parsed = aiTurnSchema.safeParse(exactly);
    expect(parsed.success).toBe(true);
    expect(sealedBase64Length(parsed.data)).toBeLessThanOrEqual(AI_SEALED_MAX.turns);
    // One byte more is refused
    expect(aiTurnSchema.safeParse({ ...exactly, sent: `${exactly.sent}a` }).success).toBe(false);
  });
});

describe('turn associated data', () => {
  it('binds the account, conversation, seq and id, apart from the record form', () => {
    const account = '5b0e6f0a-3c2d-4e1f-8a9b-1c2d3e4f5a6b';
    const conversation = '3f1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
    const id = '7a1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
    const aad = aiTurnAad(account, conversation, 4, id);
    expect(aad).toContain(account);
    expect(aad).toContain(conversation);
    expect(aad).not.toBe(aiTurnAad(account, conversation, 5, id));
    expect(aad).not.toBe(aiTurnAad(account, '00000000-0000-0000-0000-000000000001', 4, id));
    expect(aad).not.toBe(aiRecordAad(account, 'turns', id, 1));
  });
});
