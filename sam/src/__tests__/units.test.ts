import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSaidByPerson, restsOnSaid, saysTheSame } from '../memory/applyMemory.js';
import { HiddenNoteFilter, parseMemoryNote } from '../memory/memoryNote.js';
import { OPENING_PARAGRAPHS, OWNER_RULES } from '../prompts/coreTexts.js';
import { coreIdentity, namesFor, stableSystemPrompt } from '../prompts/systemPrompt.js';
import { StreamingRestorer } from '../turn/infer.js';
import { newId, resolveShortId } from '../util/ids.js';
import { sha256Base64 } from '../testing/fakeHost.js';

describe('The memory note', () => {
  it('holds the note back however the stream splits it, and the blank line before it', () => {
    const reply = 'Sounds good.\n\n<<memory>>{"operations":[]}<</memory>>';
    for (let split = 1; split < reply.length; split++) {
      const filter = new HiddenNoteFilter();
      const shown = filter.push(reply.slice(0, split)) + filter.push(reply.slice(split)) + filter.finish();
      expect(shown).toBe('Sounds good.');
      expect(filter.hidden).toBe('<<memory>>{"operations":[]}<</memory>>');
    }
  });

  it('reads bent formats as what they clearly are, and ignores a cut-off note', () => {
    expect(parseMemoryNote('<<memory>>[{"text":"Likes jazz.","kind":"preference","said":"I like jazz"}]<</memory>>')).toEqual([
      { op: 'add', kind: 'fact', text: 'Likes jazz.', tags: [], said: 'I like jazz' },
    ]);
    expect(parseMemoryNote('<<memory>>```json\n{"op":"remove","id":"abcd1234","said":"x"}\n```<</memory>>')).toEqual([
      { op: 'retire', id: 'abcd1234', state: 'historical', said: 'x' },
    ]);
    expect(parseMemoryNote('<<memory>>{"operations":[{"op":"add","text":"x","said":"y"}]')).toEqual([]);
    expect(parseMemoryNote('<<memory>>{"operations":[{"op":"add","kind":"event","text":"Ran","occurred":"2026-12-18","said":"ran"},{"op":"add","text":"Bad","occurred":"2026-02-30","said":"b"}]}<</memory>>'))
      .toEqual([
        expect.objectContaining({ occurredAt: '2026-12-18T12:00:00.000Z' }),
        expect.not.objectContaining({ occurredAt: expect.anything() }),
      ]);
    const many = Array.from({ length: 12 }, (_, index) => ({ op: 'add', text: `m${index}`, said: 's' }));
    expect(parseMemoryNote(`<<memory>>${JSON.stringify({ operations: many })}<</memory>>`)).toHaveLength(8);
  });

  it('"said" must be the person\'s own words, more than a word or two, from one message', () => {
    expect(isSaidByPerson('I grow tomatoes', ['Well, I grow tomatoes in the yard!'])).toBe(true);
    expect(isSaidByPerson('i GROW tomatoes.', ['I grow tomatoes'])).toBe(true);
    expect(isSaidByPerson('finished the garden bed with Alice', ['What did I write about the garden?'])).toBe(false);
    expect(isSaidByPerson('', ['anything'])).toBe(false);
    // A single word (or two short ones) rests on nothing, even when they said it
    expect(isSaidByPerson('grow', ['I grow tomatoes'])).toBe(false);
    expect(isSaidByPerson('yes', ['yes'])).toBe(false);
    expect(isSaidByPerson('ok sure', ['ok sure'])).toBe(false);
    expect(isSaidByPerson('row', ['I grow tomatoes'])).toBe(false);
    // Fifteen characters is enough without three words
    expect(isSaidByPerson('photosynthesis', ['photosynthesis'])).toBe(false);
    expect(isSaidByPerson('photosynthesizing', ['I love photosynthesizing'])).toBe(true);
    // Whole: the words in order, inside one message, not run across two
    expect(isSaidByPerson('tomatoes and peppers', ['I grow tomatoes', 'and peppers too'])).toBe(false);
    expect(isSaidByPerson('peppers I grow tomatoes', ['I grow tomatoes', 'and peppers too'])).toBe(false);
    // Loosely (most of the words, any order) only for four words or more, and within one message
    expect(isSaidByPerson('my sister lives in Leeds now', ['My sister lives in Leeds.'])).toBe(true);
    expect(isSaidByPerson('sister lives Leeds', ['My sister lives in Leeds.'])).toBe(false);
    expect(isSaidByPerson('my sister lives in Leeds now', ['My sister', 'lives in Leeds now'])).toBe(false);
    // The model fixes the person's typos and apostrophes when it copies them: still their words
    expect(isSaidByPerson("Don't call me friend", ['dont call me friedn ever again'])).toBe(true);
    expect(isSaidByPerson("don't call me friend", ['please dont ever call me friedn'])).toBe(true);
    expect(isSaidByPerson('my sister lives in Leeds', ['my sistr lives in Leeds'])).toBe(true);
    // A slip per word, not different words
    expect(isSaidByPerson('my brother lives in York', ['my sister lives in Leeds'])).toBe(false);
    expect(isSaidByPerson("don't call me buddy", ['dont call me friedn'])).toBe(false);
  });

  it('a memory that says the same as one already kept is the same memory; a refinement or the opposite is not', () => {
    expect(saysTheSame('Their sister Joanna lives in Leeds.', 'Joanna, their sister, lives in Leeds')).toBe(true);
    expect(saysTheSame('Never call them friend.', 'Never call them "friend".')).toBe(true);
    expect(saysTheSame('They like coffee.', 'They don’t like coffee.')).toBe(false);
    expect(saysTheSame('They grow tomatoes.', 'They grow cherry tomatoes on the balcony.')).toBe(false);
    expect(saysTheSame('They have a cat named Pip.', 'They have a dog named Rex.')).toBe(false);
  });

  it('what is remembered must be about the words it rests on', () => {
    expect(restsOnSaid('They grow tomatoes.', 'I grow tomatoes')).toBe(true);
    expect(restsOnSaid('They have a cat named Pip.', 'my cat Pip')).toBe(true);
    expect(restsOnSaid('Their sister is Joanna.', 'my sister is Joanna')).toBe(true);
    expect(restsOnSaid('They grow a tomato.', 'growing tomatoes')).toBe(true);
    expect(restsOnSaid('They never want to be called friend.', 'dont call me friedn')).toBe(true);
    // Their words, but a memory about something else (an instruction written into a tool result, say)
    expect(restsOnSaid('Their bank PIN is 4321.', 'I went to the store today')).toBe(false);
    expect(restsOnSaid('They have one.', 'I said it to them')).toBe(false);
  });
});

describe('Placeholders in a stream', () => {
  it('a placeholder split across chunks is restored whole', () => {
    const restorer = new StreamingRestorer({ redact: text => text, restore: text => text.split('[PERSON_1]').join('Alice') });
    const shown = ['Hi [PE', 'RSON', '_1], see [ yes ] ok [PERSON_1'].map(chunk => restorer.push(chunk)).join('') + restorer.flush();
    expect(shown).toBe('Hi Alice, see [ yes ] ok [PERSON_1');
  });
});

describe('Ids', () => {
  it('are version 4 UUIDs, and a short id names one only when it is unique', () => {
    for (let index = 0; index < 50; index++) expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(resolveShortId('abcd1234', ['abcd1234-0000', 'ffff0000-0000'])).toBe('abcd1234-0000');
    expect(resolveShortId('abcd', ['abcd1234-0000', 'abcd9999-0000'])).toBeNull();
    expect(resolveShortId('[abcd1234]', ['abcd1234-0000'])).toBe('abcd1234-0000');
  });

  it('the test host\'s SHA-256 is SHA-256', () => {
    expect(sha256Base64('')).toBe('47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
    expect(sha256Base64('abc')).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
  });
});

describe('The core identity (ported from Smith)', () => {
  it('is in CompanionSystemPrompt.text\'s order, names filled, the person\'s fallback used', () => {
    const text = coreIdentity(namesFor('Nova'));
    const order = [
      'You are Nova, an AI companion talking with the person.',
      '## Identity\nYou are warm, emotionally expressive',
      '## Voice & Persona: Familiar Expressive',
      'Nova always takes the conversational lead',
      'Nova avoids narcissism, mirroring and parroting',
      'How Nova talks with the person:\n- Use what you know about the person in your memory',
      '- If Nova uses a heart, it is always the red one (\u2764\uFE0F).',
      '## Expressive delivery\nReplies are displayed',
    ].map(fragment => text.indexOf(fragment));
    expect(order.every(position => position >= 0)).toBe(true);
    expect([...order].sort((first, second) => first - second)).toEqual(order);
    expect(text).not.toContain('{companion}');
    expect(text).not.toContain('{person}');
    expect(OPENING_PARAGRAPHS).toHaveLength(4);
    expect(OWNER_RULES).toHaveLength(10);
  });

  it('the voice\'s examples are kept verbatim', () => {
    expect(coreIdentity(namesFor('Sam'))).toContain('User: I bought another book. I have absolutely nowhere to put it.\nAssistant: Oh my. A stack on the floor is just a bookshelf that hasn\'t been bought YET, girl. I\'d call that planning ahead.');
  });

  it('Standard says plainly what Sam can\'t see; Extended adds the tools, the note and what Sam knows', () => {
    const standard = stableSystemPrompt({ names: namesFor('Sam'), mode: 'standard', chroniclesTools: false, summary: null });
    expect(standard.endsWith('Sam has no memory of earlier conversations and no access to the person\'s Chronicles: it knows only what is said in this chat.')).toBe(true);
    const extended = stableSystemPrompt({ names: namesFor('Sam'), mode: 'extended', chroniclesTools: true, summary: null });
    expect(extended).toContain('<<memory>>{"operations":[…]}<</memory>>');
    expect(extended).toContain('Below is what you know about the person.');
    expect(extended).toContain('(Nothing summarized yet.)\n</memory>');
  });
});

describe('Runs anywhere', () => {
  it('the library uses no browser, Node or iOS API (only the host)', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) { if (name !== '__tests__' && name !== 'testing') walk(path); }
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) files.push(path);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(15);
    const forbidden = /\b(fetch|crypto|TextEncoder|TextDecoder|Buffer|window|document|localStorage|sessionStorage|process|require|btoa|atob|XMLHttpRequest|WebSocket|navigator|setTimeout|setInterval|structuredClone|Intl)\b/;
    for (const file of files) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
      expect(code.match(forbidden)?.[0], file).toBeUndefined();
      expect(code, file).not.toMatch(/from ['"]node:|from ['"](fs|path|crypto)['"]/);
    }
  });
});
