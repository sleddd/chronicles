/**
 * The AI store as the assistant's view uses it (AiStoreApi). Extended only: every method but
 * status, enable and disable rejects with AI_STORE_NOT_ENABLED while the assistant is in Standard
 * mode (read fresh on every call), and so does any method the server answers with that code.
 * status, enable and disable are the switch itself, so they work in either mode. A memory, letter,
 * title, recap or summary section saved here is the person's edit: marked, and never overwritten
 * by Sam.
 */
import { AI_STORE_NOT_ENABLED, type AiConversation, type AiLetter, type AiMemory, type AiUserSummary, type UserSummarySection } from '@chronicles/shared';
import type { AiStoreApi, SamHost, Stored } from '../contract.js';
import { AiStore } from './aiStore.js';
import { importLegacy } from './legacyImport.js';
import { AI_ROUTES } from './routes.js';
import { newId } from '../util/ids.js';

/** compiledAt for a summary that has only the person's edits so far (any day before today: the daily summary is due). */
const NEVER_COMPILED = '1970-01-01T00:00:00.000Z';

export async function assertExtended(host: SamHost): Promise<void> {
  const settings = await host.assistant();
  if (settings.mode !== 'extended') throw new Error(AI_STORE_NOT_ENABLED);
}

export function createStoreApi(host: SamHost): AiStoreApi {
  const store = new AiStore(host);
  const extended = async <Result>(work: () => Promise<Result>): Promise<Result> => {
    await assertExtended(host);
    return work();
  };

  return {
    status: () => store.status(),
    enable: async () => { await store.call('POST', AI_ROUTES.enable, {}); },
    disable: async ({ keep }) => { await store.call('DELETE', AI_ROUTES.enable, { keep }); },

    memories: () => extended(async () => (await store.memories()).memories),
    saveMemory: (memory: AiMemory, existing?: { id: string; version: number }) => extended(() => {
      const edited: AiMemory = { ...memory, editedByPerson: true, ...(existing ? {} : { source: 'person' as const }) };
      return existing ? store.putMemory(existing.id, existing.version + 1, edited) : store.putMemory(newId(), 1, edited);
    }),
    deleteMemory: (id: string) => extended(() => store.deleteMemory(id)),

    letters: () => extended(() => store.letters()),
    saveLetter: (letter: AiLetter, existing?: { id: string; version: number }) => extended(() => {
      const edited: AiLetter = { ...letter, editedByPerson: true };
      return existing ? store.putLetter(existing.id, existing.version + 1, edited) : store.putLetter(newId(), 1, edited);
    }),
    deleteLetter: (id: string) => extended(() => store.deleteLetter(id)),

    userSummary: () => extended(() => store.userSummary()),
    editUserSummarySection: (section: UserSummarySection, text: string | null) => extended(async () => {
      const current = await store.userSummary();
      const summary: AiUserSummary = current?.value ?? { sections: {}, editedSections: [], usedChronicles: false };
      const sections = { ...summary.sections };
      let editedSections = summary.editedSections.filter(edited => edited !== section);
      if (text === null) {
        // Cleared: the section is the daily summary's to write again
        delete sections[section];
      } else {
        sections[section] = text;
        editedSections = [...editedSections, section];
      }
      await store.putUserSummary((current?.version ?? 0) + 1, { ...summary, sections, editedSections }, current?.compiledAt ?? NEVER_COMPILED);
    }),

    editConversation: (id: string, change: { title?: string; summary?: string }) => extended(async () => {
      const row = (await store.conversationRows()).find(candidate => candidate.id === id);
      if (!row) throw new Error('That conversation is no longer there.');
      const opened = await store.openConversation(row);
      const value: AiConversation = {
        ...opened.value,
        ...(change.title !== undefined ? { title: change.title } : {}),
        ...(change.summary !== undefined ? { summary: change.summary } : {}),
        editedByPerson: true,
      };
      await store.updateConversation(opened, value);
    }),

    deleteConversation: (id: string, options: { withMemories: boolean }) => extended(async () => {
      if (options.withMemories) {
        const { memories } = await store.memories();
        for (const memory of memories) {
          if (memory.value.conversationId === id) await store.deleteMemory(memory.id);
        }
      }
      await store.deleteConversation(id);
    }),

    importLegacy: batch => extended(() => importLegacy(store, batch)),
  };
}

export type { Stored };
