/**
 * What holds the assistant's AI store apart, checked without a database:
 *  - which AI store routes a Chronicles AI app (assistant) session may call —
 *    never turning the store on or off, nor deleting a conversation;
 *  - no account gets the store at sign-up or from `migrate:tenants`: only
 *    POST /api/ai/enable makes it;
 *  - the share and public-shelf routes can't reach it: they read only their
 *    own tables in the shared `public` schema (shares, public_shelves) and,
 *    for the owner, whether one of their own entries exists. They import
 *    nothing that touches an AI table, and no SQL of theirs names one.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';

vi.mock('../db/prisma.js', () => ({ prisma: {} }));

import { assistantMay, ASSISTANT_RULES, type AiPrivacy } from '../services/assistant.js';
import { generateTenantSchemaStatements } from '../db/schemaManager.js';
import { AI_STORE_TABLES } from '../db/aiStoreQueries.js';

const ON: AiPrivacy = { appEnabled: true, hiddenTopicIds: [], hiddenFeatures: [] };
const ID = '3f1c2a64-8d1e-4f5a-9b2c-0d1e2f3a4b5c';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('An assistant session and the AI store', () => {
  const allowed: [string, string][] = [
    ['GET', '/api/ai/enable'],
    ['GET', '/api/ai/memories'], ['PUT', `/api/ai/memories/${ID}`], ['DELETE', `/api/ai/memories/${ID}`],
    ['GET', '/api/ai/letters'], ['PUT', `/api/ai/letters/${ID}`], ['DELETE', `/api/ai/letters/${ID}`],
    ['GET', '/api/ai/conversations'], ['PUT', `/api/ai/conversations/${ID}`],
    ['GET', `/api/ai/conversations/${ID}/turns`], ['POST', `/api/ai/conversations/${ID}/turns`],
    ['GET', '/api/ai/user-summary'], ['PUT', '/api/ai/user-summary'],
  ];
  it.each(allowed)('may call %s %s', (method, path) => {
    expect(assistantMay(method, path, ON).ok).toBe(true);
  });

  const refused: [string, string][] = [
    // The person's choices, made in Chronicles itself (turning it on follows the consent dialog there)
    ['POST', '/api/ai/enable'], ['DELETE', '/api/ai/enable'],
    ['DELETE', `/api/ai/conversations/${ID}`],
    // Turns are never changed by the AI app: sealing one again for the move to the AI data key is the person's own session only
    ['PUT', `/api/ai/conversations/${ID}/turns`], ['DELETE', `/api/ai/conversations/${ID}/turns`],
    ['PUT', `/api/ai/conversations/${ID}/turns/${ID}`], ['PATCH', `/api/ai/conversations/${ID}/turns/${ID}`],
    ['DELETE', `/api/ai/conversations/${ID}/turns/${ID}`],
    // Nothing else under /api/ai, and no malformed ids
    ['DELETE', '/api/ai/user-summary'], ['POST', '/api/ai/memories'], ['PUT', '/api/ai/memories/42'],
    ['GET', `/api/ai/memories/${ID}`], ['PUT', '/api/ai/enable'], ['GET', '/api/ai/anything'],
  ];
  it.each(refused)('may not call %s %s', (method, path) => {
    expect(assistantMay(method, path, ON).ok).toBe(false);
  });

  it('none of it while the AI app is switched off', () => {
    for (const [method, path] of allowed) expect(assistantMay(method, path, { ...ON, appEnabled: false }).ok).toBe(false);
  });

  it('sealing a turn again is refused in the route as well as by the allowlist', () => {
    const routes = source('../routes/ai.ts');
    expect(routes).toMatch(/router\.put\('\/conversations\/:id\/turns\/:turnId', async \(req, res\) => \{\s*if \(req\.auth!\.assistant\) \{\s*res\.status\(403\)/);
    expect(ASSISTANT_RULES.some(rule => rule.method === 'PUT' && rule.path.test(`/api/ai/conversations/${ID}/turns/${ID}`))).toBe(false);
  });

  it('the AI store rules are exactly these', () => {
    const rules = ASSISTANT_RULES.filter(r => /api\\?\/ai\\?\//.test(r.path.source)).map(r => r.method);
    expect(rules.sort()).toEqual(['DELETE', 'GET', 'GET', 'GET', 'GET', 'POST', 'POST', 'PUT', 'PUT']);
  });
});

describe('Only POST /api/ai/enable makes the AI store', () => {
  it('a new account’s schema has none of its tables', () => {
    const ddl = generateTenantSchemaStatements('usr_1_abcdef').join('\n');
    for (const table of AI_STORE_TABLES) expect(ddl).not.toContain(table);
  });

  it('migrate:tenants never makes it', () => {
    const orchestrator = source('../db/migrationOrchestrator.ts');
    expect(orchestrator).not.toMatch(/aiStore|ai_memories|ai_turns/);
  });

  it('the routes make it only in POST /enable', () => {
    const routes = source('../routes/ai.ts');
    expect(routes.match(/ensureAiStoreTables\(/g)).toHaveLength(1);
    expect(routes).toMatch(/router\.post\('\/enable'[^]*?ensureAiStoreTables\(/);
  });
});

describe('The share and public-shelf routes can’t reach the AI store', () => {
  const files = ['../routes/shares.ts', '../routes/publicShelf.ts', '../db/shareQueries.ts', '../db/publicShelfQueries.ts'];

  it.each(files)('%s imports nothing that touches an AI table and names none', (file) => {
    const text = source(file);
    expect(text).not.toMatch(/aiStoreQueries|routes\/ai\.js/);
    for (const table of AI_STORE_TABLES) expect(text).not.toContain(table);
    // Their own tables are in the shared public schema; nothing reads a tenant schema there
    expect(text).not.toMatch(/tenantDb|escapeSchema|tenantSchemaName\)\./);
  });

  it('the one tenant query they make is whether the owner’s own entry exists', () => {
    const imports = files.map(source).join('\n').match(/import[^;]*from '\.\.\/db\/tenantQueries\.js'/g) ?? [];
    expect(imports).toEqual(["import { postExists } from '../db/tenantQueries.js'"]);
  });
});
