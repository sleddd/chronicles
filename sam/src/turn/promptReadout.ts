/**
 * "Output the full system prompt": the system prompt and tools exactly as the next message would
 * send them, chosen, loaded and built by the same functions a turn uses (context.ts), with no model
 * call and nothing saved. The app shows it when the person asks to see the prompt. Shown before
 * the privacy shield: the person sees their own words, where the provider gets placeholders.
 * Where the next turn would do something first (bring a previous recap up to date) or depends on
 * the message not yet sent (who leads the reply), a note says so.
 * Extended only: Standard sends the app's own prompt (standardSystemPrompt), which the app shows itself.
 */
import type { SaveTargets } from '@chronicles/shared';
import type { SamHost } from '../contract.js';
import { TurnMemories } from '../memory/turnMemories.js';
import { PII_PLACEHOLDER_NOTE } from '../prompts/safetyTexts.js';
import { namesFor } from '../prompts/systemPrompt.js';
import { AiStore } from '../store/aiStore.js';
import { errorMessage } from '../util/text.js';
import { buildExtendedPrompt, findConversation, loadConversationContext, type ConversationContext } from './context.js';

export interface PromptReadoutOptions {
  /** Extended: the topics a save may go to and their save formats. */
  saveTargets?: SaveTargets;
  /** The conversation open in the chat (Extended). */
  conversationId?: string;
  touchesRisk?: boolean;
  eatingConcern?: boolean;
  /** As for a reply read aloud (the voice is on). */
  spoken?: boolean;
  /** As for a chat with "Use memory here" off. */
  withoutMemory?: boolean;
  /** The message the reply would answer, when known (who leads the reply depends on it). */
  message?: string;
}

export async function systemPromptReadout(host: SamHost, options: PromptReadoutOptions = {}): Promise<string> {
  const settings = await host.assistant();
  const info = await host.provider();
  if (settings.mode !== 'extended') {
    return `Standard sends Chronicles' own assistant prompt, as the app builds it, unchanged and with no tools (${info.provider}, ${info.model}).`;
  }
  const names = namesFor(settings.name, (await host.personName()) ?? undefined);
  const now = host.now();
  const notes: string[] = [];
  const store = new AiStore(host);

  let summary = null;
  if (!options.withoutMemory) try { summary = (await store.userSummary())?.value ?? null; } catch (error) { notes.push(`The user summary couldn't be read: ${errorMessage(error)}`); }

  let context: ConversationContext = { conversation: null, opened: [], rows: [], lastConversation: null, notes: [], problems: [] };
  try {
    const choice = await findConversation(store, options.conversationId, now);
    if (!choice) {
      notes.push('The conversation open in the chat is no longer there.');
    } else {
      context = await loadConversationContext({ host, info, store, names, choice, now, turns: 'none', refreshPreviousRecap: false, withoutMemory: options.withoutMemory });
    }
  } catch (error) {
    notes.push(`Conversations couldn't be read: ${errorMessage(error)}`);
  }
  if (context.previousRecapBehind) {
    notes.push('The previous conversation\'s recap is behind its last turn: the next message brings it up to date before it is sent (shown here as it stands).');
  }
  notes.push(...context.problems.map(problem => `Left out: ${problem}.`));
  if (options.message === undefined) {
    notes.push('Part 2 is shown as for a next message that says more than a few words; a short one gets the line on leading instead.');
  }

  const prompt = await buildExtendedPrompt({
    host, settings, names, now, summary, memories: new TurnMemories(store),
    conversationRecap: context.conversation?.value.summary,
    lastConversation: context.lastConversation, talkedToday: context.talkedToday, lastMessage: options.message ?? null,
    // (Its turns aren't read here: a conversation with any turn is under way, as a turn would find it)
    underWay: !!context.conversation && (context.conversation.row.lastTurnAt !== null || context.conversation.row.summarizedThroughSeq > 0),
    saveTargets: options.saveTargets, spoken: options.spoken, touchesRisk: options.touchesRisk, eatingConcern: options.eatingConcern,
  });
  notes.push(...prompt.problems.map(problem => `Left out: ${problem}.`));

  const toolLines = prompt.tools.map(tool => `${tool.spec.name}: ${tool.spec.description}\n  input: ${JSON.stringify(tool.spec.inputSchema)}`);
  return [
    `The full system prompt ${names.companion} is sent with your next message (Extended; ${info.provider}, ${info.model}). `
      + 'The conversation itself follows it as messages. Names and other personal details are replaced with placeholders before it is sent; '
      + `when that happens, this note goes at the end: "${PII_PLACEHOLDER_NOTE}"`,
    ...notes,
    '=== Part 1: the same on every turn ===',
    prompt.system.stable,
    '=== Part 2: this turn ===',
    prompt.system.turn,
    `=== Tools (${prompt.tools.length}), sent with the prompt as tool definitions ===`,
    `<tools>\n${toolLines.join('\n\n')}\n</tools>`,
  ].join('\n\n');
}
