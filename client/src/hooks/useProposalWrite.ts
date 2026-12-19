import { useCallback } from 'react';
import type { WriteProposal } from '@chronicles/sam';
import { useSaveCommand, JOURNAL_PLACEHOLDER_ID } from './useSaveCommand.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { getOrCreateTopic } from '../utils/getOrCreateJournalTopic.js';
import type { TopicRef } from '../utils/chatSave.js';

/*
 * The write behind an Approve card: what Sam proposed (a win, a meal, an entry) saved by the app's
 * own entry code — the same encrypted save the chat's /save and /log used (useSaveCommand: shaped
 * like the topic's form, a meal's nutrients estimated when allowed). Called only from the
 * person's tap on Approve; Sam itself never writes to the journal.
 */

const TEXT_KEYS = ['text', 'content', 'description', 'body'] as const;

/** The text to save, and the form fields that go beside it */
export function proposalParts(proposal: WriteProposal): { text: string; extraFields?: Record<string, unknown> } {
  const fields = proposal.fields ?? {};
  const textKey = TEXT_KEYS.find(k => typeof fields[k] === 'string' && (fields[k] as string).trim());
  const text = textKey ? String(fields[textKey]).trim() : proposal.preview.trim();
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if ((TEXT_KEYS as readonly string[]).includes(key) || key.startsWith('_')) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) extra[key] = value;
  }
  return Object.keys(extra).length ? { text, extraFields: extra } : { text };
}

/** The proposal's topic among the person's (any case); Journal before the account has one; else null (made on Approve) */
export function topicForProposal(name: string, topics: readonly { id: number; name: string }[]): TopicRef | null {
  const want = name.trim().toLowerCase();
  const found = topics.find(t => t.name.trim().toLowerCase() === want);
  if (found) return { id: found.id, name: found.name };
  if (!want || want === 'journal') return { id: JOURNAL_PLACEHOLDER_ID, name: 'Journal' };
  return null;
}

export function useProposalWrite() {
  const saveCommand = useSaveCommand();
  const topics = useEntriesStore(s => s.topics);
  return useCallback(async (proposal: WriteProposal, options: { estimateNutrition: boolean }): Promise<{ id: number; topic: string }> => {
    const known = topicForProposal(proposal.topic, topics);
    // A topic the person doesn't have yet is made on their Approve (the card names it)
    const topic = known ?? { id: await getOrCreateTopic(proposal.topic.trim(), 'book'), name: proposal.topic.trim() };
    const { text, extraFields } = proposalParts(proposal);
    if (!text) throw new Error('There’s nothing to save in this suggestion.');
    const { id } = await saveCommand(topic, text, {
      estimateNutrition: options.estimateNutrition && proposal.kind === 'meal',
      ...(extraFields ? { extraFields } : {}),
    });
    return { id, topic: topic.name };
  }, [saveCommand, topics]);
}
