/**
 * The tools a reply can use. Which exist depends on the mode, decided per turn:
 *  - always: express and react (Smith's ExpressTool and ReactTool: how the reply is shown; they read and write nothing);
 *  - Extended: memory_search and find_conversation (the AI store);
 *  - Extended with Chronicles access (host.chronicles non-null): search_entries,
 *    entries_by_topic_or_date, today, goals and health.
 * Every tool only reads: nothing is written to the journal by a tool. Journal writes happen only
 * when the person sends /save or /log (the app handles those; the model only suggests them).
 * What a read tool returns is marked as data and has the memory-note tags neutralized.
 */
import type { AiMemory } from '@chronicles/shared';
import type { ChroniclesEntry, ChroniclesReader, Stored } from '../contract.js';
import type { ToolSpec } from '../providers/types.js';
import { TOOL_RESULT_DATA_PREFIX, TRANSCRIPT_PERSON_LABEL } from '../prompts/pipelineTexts.js';
import type { Names } from '../prompts/systemPrompt.js';
import { shortId } from '../util/ids.js';
import { cleanString, matchScore, neutralizeNoteTags } from '../util/text.js';

export interface ToolOutcome {
  content: string;
  isError?: boolean;
  /** Shown in the tool event (an expression, an emoji, how many found). */
  detail?: string;
}

export interface ToolContext {
  names: Names;
  now: Date;
  chronicles: ChroniclesReader | null;
  /** The AI store's memories (read once per turn, when first needed). */
  memories?: () => Promise<Stored<AiMemory>[]>;
  /** Earlier conversations: matches for a query, or the last turns that stand in one (at most `limit`). */
  conversations?: {
    search(query: string): Promise<{ id: string; when: string; title: string; recap: string }[]>;
    turns(id: string, limit: number): Promise<{ role: 'person' | 'assistant'; content: string }[] | null>;
  };
}

export interface Tool {
  spec: ToolSpec;
  run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
}

const MAX_ENTRY_TEXT = 1_500;
const MAX_TURN_TEXT = 2_000;
/** The most turns of one conversation find_conversation shows (the last ones). */
export const MAX_TURNS_SHOWN = 40;
const MAX_MEMORIES_SHOWN = 15;
const DEFAULT_ENTRY_LIMIT = 10;
const MAX_ENTRY_LIMIT = 25;

const data = (text: string): string => `${TOOL_RESULT_DATA_PREFIX}\n${neutralizeNoteTags(text)}`;
const dayString = (value: unknown): string | undefined => {
  const text = cleanString(value, 10);
  return text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined;
};
const entryLimit = (value: unknown): number => {
  const asked = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : DEFAULT_ENTRY_LIMIT;
  return Math.max(1, Math.min(MAX_ENTRY_LIMIT, asked));
};
function entriesText(entries: ChroniclesEntry[]): string {
  if (entries.length === 0) return 'No entries found.';
  return entries.map(entry => `#${entry.id} · ${entry.date} · ${entry.topic}\n${entry.text.slice(0, MAX_ENTRY_TEXT)}`).join('\n\n');
}
async function topicNames(chronicles: ChroniclesReader): Promise<string> {
  try {
    return (await chronicles.topics()).map(topic => topic.name).join(', ');
  } catch {
    return '';
  }
}

// ---- how the reply is shown (always) ----

const EXPRESSIONS = ['smile', 'laugh', 'wink', 'frown', 'surprised', 'afraid', 'blink', 'nod', 'shake'] as const;

export const expressTool: Tool = {
  spec: {
    name: 'express',
    description: 'Show a facial expression or physical reaction through your orb.',
    inputSchema: { type: 'object', properties: { expression: { type: 'string', enum: [...EXPRESSIONS] } }, required: ['expression'], additionalProperties: false },
  },
  async run(input) {
    const expression = typeof input.expression === 'string' && (EXPRESSIONS as readonly string[]).includes(input.expression) ? input.expression : null;
    if (!expression) return { content: 'Not an expression.', isError: true };
    return { content: `Showing: ${expression}.`, detail: expression };
  },
};

export const reactTool: Tool = {
  spec: {
    name: 'react',
    description: 'React to their latest message with an emoji (an empty one takes it off).',
    inputSchema: {
      type: 'object',
      properties: { emoji: { type: 'string', description: 'One emoji, e.g. "❤️", "😂", "👍". Empty to take the reaction off.' } },
      required: ['emoji'],
      additionalProperties: false,
    },
  },
  async run(input) {
    const emoji = typeof input.emoji === 'string' ? input.emoji.trim() : '';
    if (!emoji) return { content: 'Reaction taken off.', detail: '' };
    const first = [...emoji][0] ?? '';
    const isEmoji = /\p{Extended_Pictographic}/u.test(emoji.slice(0, 4));
    if (!isEmoji) return { content: `Not an emoji: ${emoji.slice(0, 20)}`, isError: true };
    // The whole first emoji (a heart with its presentation selector, a joined sequence)
    const whole = emoji.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/u)?.[0] ?? first;
    return { content: `Reacted with ${whole}.`, detail: whole };
  },
};

// ---- the AI store (Extended) ----

function memoryLine(memory: Stored<AiMemory>): string {
  const value = memory.value;
  const meta = [value.kind, value.subject, value.state !== 'current' ? value.state : undefined, value.occurredAt ? `occurred ${value.occurredAt.slice(0, 10)}` : undefined]
    .filter(Boolean).join('; ');
  return `[${shortId(memory.id)}] ${value.text} (${meta})`;
}

export const memorySearchTool: Tool = {
  spec: {
    name: 'memory_search',
    description: 'Search your saved memories of them (facts, events, topics, critical data) by words. Each comes with its id, for the memory note.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to look for; empty for the most recent.' },
        include_past: { type: 'boolean', description: 'Also memories retired as history or replaced. Default false.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  async run(input, context) {
    if (!context.memories) return { content: 'No memory in this mode.', isError: true };
    const query = typeof input.query === 'string' ? input.query : '';
    const all = (await context.memories()).filter(memory => input.include_past === true || memory.value.state === 'current');
    const ranked = query.trim()
      ? all.map(memory => ({ memory, score: matchScore(query, `${memory.value.text} ${memory.value.subject ?? ''} ${memory.value.tags.join(' ')}`) }))
        .filter(match => match.score > 0).sort((first, second) => second.score - first.score).map(match => match.memory)
      : [...all].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
    const shown = ranked.slice(0, MAX_MEMORIES_SHOWN);
    return { content: data(shown.length ? shown.map(memoryLine).join('\n') : 'No memories found.'), detail: `${shown.length} found` };
  },
};

export const findConversationTool: Tool = {
  spec: {
    name: 'find_conversation',
    description: 'Find an earlier conversation with them: searches the conversations\' recaps and reads the best match\'s turns. Or give conversation_id to read that one.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What it was about.' },
        conversation_id: { type: 'string', description: 'A conversation from an earlier search, to read its turns.' },
      },
      additionalProperties: false,
    },
  },
  async run(input, context) {
    if (!context.conversations) return { content: 'No earlier conversations in this mode.', isError: true };
    const { names } = context;
    const transcript = (turns: { role: 'person' | 'assistant'; content: string }[]) => turns
      .map(turn => `${turn.role === 'person' ? TRANSCRIPT_PERSON_LABEL : names.companion}: ${turn.content.slice(0, MAX_TURN_TEXT)}`).join('\n');
    const askedId = cleanString(input.conversation_id, 100);
    if (askedId) {
      const turns = await context.conversations.turns(askedId, MAX_TURNS_SHOWN);
      if (!turns) return { content: 'No such conversation.', isError: true };
      return { content: data(transcript(turns) || '(no turns)'), detail: `${turns.length} turns` };
    }
    const query = cleanString(input.query, 500) ?? '';
    const matches = await context.conversations.search(query);
    if (matches.length === 0) return { content: data('No earlier conversation matches.'), detail: '0 found' };
    const listed = matches.map(match => `- ${match.id} (${match.when})${match.title ? ` ${match.title}:` : ''} ${match.recap || '(no recap yet)'}`).join('\n');
    const best = await context.conversations.turns(matches[0].id, MAX_TURNS_SHOWN);
    const bestTurns = best && best.length ? `\n\nThe turns of ${matches[0].id}:\n${transcript(best)}` : '';
    return { content: data(`Matching conversations, best first:\n${listed}${bestTurns}`), detail: `${matches.length} found` };
  },
};

// ---- Chronicles reads (Extended, with access) ----

export const searchEntriesTool: Tool = {
  spec: {
    name: 'search_entries',
    description: 'Search their Chronicles entries by words, optionally within a topic or between dates. Newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        topic: { type: 'string', description: 'A topic name, as in Chronicles.' },
        from: { type: 'string', description: 'yyyy-MM-dd' },
        to: { type: 'string', description: 'yyyy-MM-dd' },
        limit: { type: 'integer', description: `At most this many (default ${DEFAULT_ENTRY_LIMIT}, up to ${MAX_ENTRY_LIMIT}).` },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  async run(input, context) {
    if (!context.chronicles) return { content: 'No access to Chronicles.', isError: true };
    const query = cleanString(input.query, 500) ?? '';
    const entries = await context.chronicles.searchEntries(query, {
      topic: cleanString(input.topic, 200), from: dayString(input.from), to: dayString(input.to), limit: entryLimit(input.limit),
    });
    return { content: data(entriesText(entries)), detail: `${entries.length} found` };
  },
};

export const entriesByTopicOrDateTool: Tool = {
  spec: {
    name: 'entries_by_topic_or_date',
    description: 'Their Chronicles entries in a topic and/or between dates, newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'A topic name, as in Chronicles.' },
        from: { type: 'string', description: 'yyyy-MM-dd' },
        to: { type: 'string', description: 'yyyy-MM-dd' },
        limit: { type: 'integer', description: `At most this many (default ${DEFAULT_ENTRY_LIMIT}, up to ${MAX_ENTRY_LIMIT}).` },
      },
      additionalProperties: false,
    },
  },
  async run(input, context) {
    if (!context.chronicles) return { content: 'No access to Chronicles.', isError: true };
    const topic = cleanString(input.topic, 200);
    const entries = await context.chronicles.searchEntries('', { topic, from: dayString(input.from), to: dayString(input.to), limit: entryLimit(input.limit) });
    let text = entriesText(entries);
    if (entries.length === 0 && topic) {
      const topics = await topicNames(context.chronicles);
      if (topics) text += `\nTheir topics: ${topics}`;
    }
    return { content: data(text), detail: `${entries.length} found` };
  },
};

function plainReadTool(name: 'today' | 'goals' | 'health', description: string): Tool {
  return {
    spec: { name, description, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    async run(_input, context) {
      if (!context.chronicles) return { content: 'No access to Chronicles.', isError: true };
      const text = await context.chronicles[name]();
      return { content: data(text.trim() || 'Nothing there.') };
    },
  };
}

export const todayTool = plainReadTool('today', 'Their day in Chronicles: events, tasks due and overdue, priorities, habits.');
export const goalsTool = plainReadTool('goals', 'Their goals and milestones in Chronicles, with where each stands.');
export const healthTool = plainReadTool('health', 'Their health in Chronicles: conditions, medications, allergies, recent days (sleep, steps, water, mood).');

// ---- which tools a turn has ----

export const CHRONICLES_TOOL_NAMES = ['search_entries', 'entries_by_topic_or_date', 'today', 'goals', 'health'] as const;

export function toolsFor(options: { mode: 'standard' | 'extended'; chronicles: boolean }): Tool[] {
  const tools: Tool[] = [expressTool, reactTool];
  if (options.mode !== 'extended') return tools;
  tools.push(memorySearchTool, findConversationTool);
  if (options.chronicles) tools.push(searchEntriesTool, entriesByTopicOrDateTool, todayTool, goalsTool, healthTool);
  return tools;
}

