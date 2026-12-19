/**
 * Letters (Extended): the main model writes a letter in the assistant's own voice (its core
 * identity and voice) from what the person asked for, with what Sam knows of them; saved sealed
 * to the letters table, apart from memories and the journal.
 */
import { AI_STORE_NOT_ENABLED, type AiLetter } from '@chronicles/shared';
import type { SamHost, Stored } from './contract.js';
import { completeText, RefusalError } from './providers/index.js';
import { LETTER_INSTRUCTIONS, LETTER_REQUEST_HEADING, LETTER_TITLE_REQUEST } from './prompts/pipelineTexts.js';
import { coreIdentity, namesFor, userSummaryBlock } from './prompts/systemPrompt.js';
import { AiStore } from './store/aiStore.js';
import { newId } from './util/ids.js';
import { cleanString, fillNames, neutralizeNoteTags } from './util/text.js';
import { longDateTime } from './util/time.js';

const LETTER_MAX_TOKENS = 8_000;
const FALLBACK_TITLE = 'A letter';

/** "Title: …" on the first line, then the letter. */
export function splitTitle(text: string): { title: string | null; body: string } {
  const match = text.match(/^\s*(?:#+\s*)?title:\s*(.+)\n+/i);
  if (!match) return { title: null, body: text.trim() };
  return { title: match[1].trim().replace(/^["“]|["”]$/g, '').slice(0, 200), body: text.slice(match[0].length).trim() };
}

export async function writeLetter(host: SamHost, request: { prompt: string; title?: string; character?: string; wallpaper?: string }): Promise<Stored<AiLetter>> {
  const settings = await host.assistant();
  if (settings.mode !== 'extended') throw new Error(AI_STORE_NOT_ENABLED);
  const store = new AiStore(host);
  const info = await host.provider();
  const names = namesFor(settings.name, (await host.personName()) ?? undefined);
  const summary = await store.userSummary();
  const givenTitle = cleanString(request.title, 200);
  const system = [
    coreIdentity(names),
    fillNames(LETTER_INSTRUCTIONS, names.companion, names.person),
    ...(givenTitle ? [] : [LETTER_TITLE_REQUEST]),
    userSummaryBlock(summary?.value ?? null, names),
  ].join('\n\n');
  const message = `${longDateTime(host.now())}\n\n${LETTER_REQUEST_HEADING}\n${neutralizeNoteTags(request.prompt.trim())}`;
  let text: string;
  try {
    ({ text } = await completeText(host, info, {
      model: info.model, system: [{ text: system }],
      messages: [{ role: 'user', content: [{ type: 'text', text: message }] }],
      tools: [], maxTokens: LETTER_MAX_TOKENS, effort: 'low', aiUserId: info.aiUserId,
    }, { purpose: 'letter' }));
  } catch (error) {
    // Asked for by the person: a declined letter counts, as a declined reply does
    if (error instanceof RefusalError) await host.reportRefusal();
    throw error;
  }
  const { title, body } = givenTitle ? { title: givenTitle, body: text.trim() } : splitTitle(text);
  if (!body) throw new Error('The letter came back empty.');
  const letter: AiLetter = {
    title: title || FALLBACK_TITLE,
    body,
    ...(cleanString(request.character, 120) ? { character: cleanString(request.character, 120) } : {}),
    ...(cleanString(request.wallpaper, 500) ? { wallpaper: cleanString(request.wallpaper, 500) } : {}),
    editedByPerson: false,
  };
  return store.putLetter(newId(), 1, letter);
}
