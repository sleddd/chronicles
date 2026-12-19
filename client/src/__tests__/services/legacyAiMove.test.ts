import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DecryptedPost } from '@shared/crypto/types';
import type { LegacyImportBatch, LegacyImportResult } from '@chronicles/sam';

const api = vi.hoisted(() => ({ deleteMany: vi.fn(), deleteTopic: vi.fn() }));
vi.mock('@/services/api', async () => {
  class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
  return {
    entries: { delete: vi.fn(), deleteMany: (ids: number[]) => api.deleteMany(ids) },
    topics: { delete: (id: number) => api.deleteTopic(id) },
    ApiError,
  };
});
vi.mock('@/services/imageStorage', () => ({ collectImageKeys: () => [], bestEffortDeleteImages: vi.fn() }));

import { planLegacyMove, removeOld, runMove, planHasWork } from '@/services/legacyAiMove';
import { useEntriesStore } from '@/stores/entriesStore';
import { memoryIdFromEntry, uuidFromEntry, ENTRY_ID_PREFIX } from '@/utils/smithRecords';

// Synthetic entries and topics only

const TOPICS = [
  { id: 1, name: 'Journal', icon: null, color: null },
  { id: 2, name: 'AI Memory', icon: 'brain', color: null },
  { id: 3, name: 'Smith letters', icon: null, color: null },
  { id: 4, name: 'Letters', icon: null, color: null },
  { id: 5, name: 'Saved Chats', icon: 'comments', color: null },
  { id: 6, name: 'Smith changes', icon: null, color: null },
  { id: 7, name: 'Garden', icon: null, color: null },
];
const FACT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const LETTER_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';
const SUMMARY_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const AT = new Date('2026-06-01T18:00:00.000Z');

const post = (id: number, topicId: number | null, content: string, metadata: Record<string, unknown> = {}, at = AT): DecryptedPost => ({
  id, content, isEncrypted: true, createdAt: at, updatedAt: at,
  metadata: { ...(topicId !== null ? { _taxonomyId: topicId } : {}), ...metadata },
});
const fields = (customFields: Record<string, unknown>) => ({ _customFields: customFields });

const ENTRIES: DecryptedPost[] = [
  post(10, 2, '<p>Plays chess</p>', fields({ smithKind: 'fact', smithId: FACT_ID.toUpperCase(), category: 'likes', source: 'saidInChat', createdAt: '2026-03-01T09:00:00Z' })),
  post(11, 2, '<p>Has a sister</p>', fields({ tags: ['family'] })),
  post(12, 2, '<p>Their old job</p>', fields({ smithKind: 'dontLearn', smithId: '5b7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a' })),
  post(13, 2, '<p>Call the vet</p>', fields({ smithKind: 'reminder', smithId: '6c7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a', day: '2026-06-02' })),
  post(14, 2, '<p>We talked about the move.</p>', fields({ smithKind: 'conversation', smithId: SUMMARY_ID, day: '2026-05-01' })),
  post(15, 3, '<p>Dear you</p>', fields({ smithKind: 'letter', smithId: LETTER_ID, title: 'Spring', date: '2026-04-02T08:00:00Z' })),
  // Smith's letter in "Letters", and the person's own letter there (not Smith's: left alone, not counted)
  post(16, 4, '<p>Dear friend</p>', fields({ smithKind: 'letter', smithId: '7d7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a' })),
  post(17, 4, '<p>My own letter to Gran</p>'),
  post(18, 6, '<p>Moved the run to Friday</p>'),
  // Saved chats: Smith's, Chronicles' own, an older Journal one tagged "saved chat", and a note in Saved Chats that isn't one
  post(20, 5, '<p>Me: Morning.</p><p>Sam: Good morning.</p><p>How did you sleep?</p>', { _widgetType: 'saved-chat' }),
  post(21, 5, '<p><strong>You</strong></p><p>Hi</p><p><strong>AI</strong></p><p>Hello.</p>', { _widgetType: 'saved-chat' }),
  post(22, 1, '<p>Me: Hi.</p><p>Smith: Hello.</p>', fields({ tags: ['saved chat'] })),
  post(23, 5, '<p>Just a note</p>'),
  // Ordinary entries: never touched
  post(30, 1, '<p>Me: a journal entry that is not tagged</p><p>Sam: no</p>'),
  post(31, 7, '<p>Planted tomatoes</p>'),
];

const plan = (entries = ENTRIES, hidden: (metadata: Record<string, unknown>) => boolean = () => false) =>
  planLegacyMove({ entries, topics: TOPICS, assistantName: 'Juniper', hiddenFromAi: hidden });

describe('planLegacyMove', () => {
  it('counts what moves and what stays', () => {
    const result = plan();
    expect(result.counts).toEqual({ memories: 3, letters: 2, summaries: 1, savedChats: 3 });
    expect(result.staying).toMatchObject({ reminders: 1, changes: 1, keptFromAi: 0 });
    expect(result.staying.cantMove).toEqual([{ entryId: 23, detail: 'not a chat transcript' }]);
    expect(planHasWork(result)).toBe(true);
  });

  it('records go under their Smith ids; one they wrote under an id that leads with its entry', () => {
    const { batch } = plan();
    expect(batch.memories.map(item => item.id)).toEqual(expect.arrayContaining([FACT_ID, memoryIdFromEntry(11), '5b7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a']));
    expect(batch.memories.find(item => item.entryId === 10)?.memory).toMatchObject({ text: 'Plays chess', kind: 'fact', source: 'conversation', savedAt: '2026-03-01T09:00:00.000Z', movedFrom: { entryId: 10 } });
    expect(batch.memories.find(item => item.entryId === 12)?.memory).toMatchObject({ kind: 'critical', tags: ['dont-learn'] });
    expect(batch.letters.map(item => [item.id, item.entryId])).toEqual(expect.arrayContaining([[LETTER_ID, 15], ['7d7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a', 16]]));
    expect(batch.conversations.find(item => item.id === SUMMARY_ID)).toMatchObject({ entryId: 14, conversation: { summary: 'We talked about the move.', app: 'mac' } });
  });

  it('saved chats: a stable id from the entry, their turns, and when they were saved', () => {
    const { batch } = plan();
    const smith = batch.conversations.find(item => item.entryId === 20)!;
    expect(smith).toMatchObject({
      id: uuidFromEntry(20, ENTRY_ID_PREFIX.savedChat), startedAt: AT.toISOString(), endedAt: AT.toISOString(),
      conversation: { title: '', summary: '', app: 'mac', movedFrom: { entryId: 20 } },
      turns: [{ role: 'person', content: 'Morning.' }, { role: 'assistant', content: 'Good morning.\nHow did you sleep?' }],
    });
    expect(batch.conversations.find(item => item.entryId === 21)).toMatchObject({ conversation: { app: 'chronicles-web' }, turns: [{ role: 'person', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }] });
    expect(batch.conversations.find(item => item.entryId === 22)?.turns).toHaveLength(2);
    // An untagged Journal entry is never read as a chat
    expect(batch.conversations.some(item => item.entryId === 30)).toBe(false);
    // The same entries make the same ids
    expect(plan().batch).toEqual(batch);
  });

  it('the person’s own entries in "Letters" and every other topic are left out', () => {
    const result = plan();
    const all = [...result.batch.memories, ...result.batch.letters, ...result.batch.conversations].map(item => item.entryId);
    expect(all).not.toContain(17);
    expect(all).not.toContain(30);
    expect(all).not.toContain(31);
  });

  it('the topics to remove when empty: the ones moved from, never the Journal', () => {
    expect(plan().topicIds.sort()).toEqual([2, 3, 4, 5]);
  });

  it('kept from AI: never moved, counted', () => {
    const hiddenTopic = (metadata: Record<string, unknown>) => metadata._taxonomyId === 5 || metadata._aiHidden === true;
    const entries = [...ENTRIES, post(40, 2, '<p>Secret</p>', { _aiHidden: true, ...fields({ smithKind: 'fact', smithId: '8e7e0c33-6a0f-4d6e-9b0d-1f2e3d4c5b6a' }) })];
    const result = plan(entries, hiddenTopic);
    expect(result.counts.savedChats).toBe(1);
    expect(result.staying.keptFromAi).toBe(4);
    expect(result.batch.memories.some(item => item.entryId === 40)).toBe(false);
  });

  it('the same record in two entries: the newest moves, a copy with the same words goes with it, one with other words stays', () => {
    const later = new Date('2026-06-05T00:00:00Z');
    const entries = [
      post(50, 3, '<p>Dear you</p>', fields({ smithKind: 'letter', smithId: LETTER_ID })),
      post(51, 2, '<p>Dear you</p>', fields({ smithKind: 'letter', smithId: LETTER_ID }), later),
      post(52, 2, '<p>Plays chess</p>', fields({ smithKind: 'fact', smithId: FACT_ID })),
      post(53, 2, '<p>Plays chess well</p>', fields({ smithKind: 'fact', smithId: FACT_ID }), later),
    ];
    const result = plan(entries);
    expect(result.batch.letters).toHaveLength(1);
    expect(result.batch.letters[0].entryId).toBe(51);
    expect(result.entriesByRecord[`letters:${LETTER_ID}`]).toEqual([51, 50]);
    expect(result.batch.memories.map(item => item.memory.text)).toEqual(['Plays chess well']);
    expect(result.staying.cantMove).toEqual([{ entryId: 52, detail: 'an older copy of a record, with other words' }]);
  });

  it('a record too long for the store stays, and says why', () => {
    const result = plan([post(60, 2, `<p>${'x'.repeat(2_100)}</p>`, fields({ smithKind: 'fact', smithId: FACT_ID }))]);
    expect(result.counts.memories).toBe(0);
    expect(result.staying.cantMove[0]).toMatchObject({ entryId: 60, detail: expect.stringMatching(/too long/) });
    expect(planHasWork(result)).toBe(false);
  });

  it('nothing of Smith’s: nothing to do', () => {
    const result = plan([post(31, 7, '<p>Planted tomatoes</p>')]);
    expect(planHasWork(result)).toBe(false);
    expect(result.topicIds).toEqual([]);
  });
});

const counts = (added: number, failed: LegacyImportResult['memories']['failed'] = [], alreadyThere = 0) => ({ added, alreadyThere, failed });

describe('runMove and removeOld', () => {
  beforeEach(() => {
    api.deleteMany.mockReset();
    api.deleteTopic.mockReset();
    api.deleteMany.mockImplementation(async () => ({ deleted: [] }));
    api.deleteTopic.mockResolvedValue({ success: true });
    useEntriesStore.setState({ decryptedEntries: [...ENTRIES], rawEntries: [], allTopics: [...TOPICS], topics: [...TOPICS], isInitialized: true });
  });

  it('runMove hands the plan to importLegacy and lists the entries now in the store (not the failed ones)', async () => {
    const thePlan = plan();
    const importLegacy = vi.fn(async (batch: LegacyImportBatch): Promise<LegacyImportResult> => ({
      memories: counts(batch.memories.length - 1, [{ id: FACT_ID, entryId: 10, problem: 'failed on purpose' }]),
      letters: counts(0, [], batch.letters.length),
      conversations: counts(batch.conversations.length),
    }));
    const outcome = await runMove(thePlan, { store: { importLegacy } as never });
    expect(importLegacy).toHaveBeenCalledWith(thePlan.batch);
    expect(outcome.failures).toEqual([{ entryId: 10, problem: 'failed on purpose' }]);
    expect(outcome.movedEntryIds.sort((a, b) => a - b)).toEqual([11, 12, 14, 15, 16, 20, 21, 22]);
  });

  it('removeOld deletes only the moved entries, then only the topics left empty', async () => {
    const moved = [11, 12, 14, 15, 16, 20, 21, 22];
    api.deleteMany.mockImplementation(async (ids: number[]) => ({ deleted: ids }));
    const removal = await removeOld({ movedEntryIds: moved, topicIds: [2, 3, 4, 5] });
    expect(api.deleteMany).toHaveBeenCalledWith(moved);
    // AI Memory still holds the reminder and the fact that didn't move; Letters the person's own; Saved Chats the note
    expect(api.deleteTopic).toHaveBeenCalledTimes(1);
    expect(api.deleteTopic).toHaveBeenCalledWith(3);
    expect(removal).toEqual({ deletedEntries: 8, entriesLeft: 0, deletedTopics: ['Smith letters'], keptTopics: ['AI Memory', 'Letters', 'Saved Chats'] });
    expect(useEntriesStore.getState().allTopics.map(topic => topic.id)).not.toContain(3);
    expect(useEntriesStore.getState().decryptedEntries.map(entry => entry.id)).toEqual(expect.arrayContaining([10, 13, 17, 18, 23, 30, 31]));
  });

  it('keeps every topic while any entry couldn’t be opened (its topic can’t be known), and never the Journal', async () => {
    api.deleteMany.mockImplementation(async (ids: number[]) => ({ deleted: ids }));
    useEntriesStore.setState({
      decryptedEntries: [post(15, 3, '<p>Dear you</p>'), { ...post(99, null, '[Decryption failed]'), metadata: {} }],
      allTopics: [...TOPICS],
    });
    const removal = await removeOld({ movedEntryIds: [15], topicIds: [3, 1] });
    expect(api.deleteTopic).not.toHaveBeenCalled();
    expect(removal.keptTopics).toEqual(['Smith letters']);
  });

  it('an entry the server wouldn’t delete is counted, and its topic kept', async () => {
    api.deleteMany.mockImplementation(async () => ({ deleted: [], error: new Error('offline') }));
    const removal = await removeOld({ movedEntryIds: [15], topicIds: [3] });
    expect(removal).toMatchObject({ deletedEntries: 0, entriesLeft: 1, deletedTopics: [], keptTopics: ['Smith letters'] });
    expect(api.deleteTopic).not.toHaveBeenCalled();
  });
});
