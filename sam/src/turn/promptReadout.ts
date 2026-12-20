/**
 * "Output the full system prompt": the system prompt and tools exactly as the next message would
 * send them, built by the same functions a turn uses (no model call, nothing saved). The app shows
 * it when the person asks to see the prompt. Shown before the privacy shield: the person sees their
 * own words, where the provider gets placeholders.
 */
import type { SamHost } from '../contract.js';
import { PII_PLACEHOLDER_NOTE } from '../prompts/safetyTexts.js';
import { namesFor, ratherNotSubjects, stableSystemPrompt, turnSystemPrompt } from '../prompts/systemPrompt.js';
import { AiStore } from '../store/aiStore.js';
import { toolsFor } from '../tools/tools.js';
import { errorMessage } from '../util/text.js';
import { conversationTime, describeWhen, localDayKey, longDate } from '../util/time.js';
import { CONTINUE_WITHIN_MS, readAboutThem } from './turn.js';

export interface PromptReadoutOptions {
  /** Extended: the topics a save may go to and their save formats. */
  saveTargets?: import('@chronicles/shared').SaveTargets;
  /** The conversation open in the chat (Extended). */
  conversationId?: string;
  touchesRisk?: boolean;
  eatingConcern?: boolean;
  /** As for a reply read aloud (the voice is on). */
  spoken?: boolean;
}

export async function systemPromptReadout(host: SamHost, options: PromptReadoutOptions = {}): Promise<string> {
  const settings = await host.assistant();
  const info = await host.provider();
  const names = namesFor(settings.name, (await host.personName()) ?? undefined);
  const now = host.now();
  const notes: string[] = [];
  const voice = { voiceStyle: settings.voiceStyle, spoken: options.spoken };

  let stable: string;
  let turn: string;
  let tools;
  if (settings.mode !== 'extended') {
    stable = stableSystemPrompt({ names, mode: 'standard', chatNotes: await host.chatNotes(), chroniclesTools: false, summary: null, voice });
    turn = turnSystemPrompt({ names, now, touchesRisk: options.touchesRisk, eatingConcern: options.eatingConcern });
    tools = toolsFor({ mode: 'standard', chronicles: false });
  } else {
    const store = new AiStore(host);
    let summary = null;
    try { summary = (await store.userSummary())?.value ?? null; } catch (error) { notes.push(`The user summary couldn't be read: ${errorMessage(error)}`); }
    let lastConversation: { recap: string; when: string } | null = null;
    let conversationRecap: string | undefined;
    let talkedToday: 'withRecap' | 'withoutRecap' | undefined;
    try {
      const rows = await store.conversationRows();
      const timeOf = (row: (typeof rows)[number]) => new Date(conversationTime(row)).getTime();
      const byRecent = [...rows].sort((first, second) => timeOf(second) - timeOf(first));
      const latest = byRecent[0];
      const current = options.conversationId
        ? rows.find(row => row.id === options.conversationId)
        : latest && !latest.endedAt && now.getTime() - timeOf(latest) <= CONTINUE_WITHIN_MS ? latest : undefined;
      if (current) {
        conversationRecap = (await store.openConversation(current)).value.summary;
      } else if (latest) {
        lastConversation = { recap: (await store.openConversation(latest)).value.summary, when: describeWhen(new Date(timeOf(latest)), now) };
        if (localDayKey(new Date(timeOf(latest))) === localDayKey(now)) talkedToday = lastConversation.recap.trim() ? 'withRecap' : 'withoutRecap';
      }
    } catch (error) {
      notes.push(`Conversations couldn't be read: ${errorMessage(error)}`);
    }
    const chroniclesTools = host.chronicles !== null;
    const aboutYou = await readAboutThem(host);
    if (aboutYou.problem) notes.push(`Left out: ${aboutYou.problem}.`);
    let ratherNot: string[] = [];
    try { ratherNot = ratherNotSubjects((await store.memories()).memories); } catch (error) { notes.push(`The memories couldn't be read: ${errorMessage(error)}`); }
    stable = stableSystemPrompt({ saveTargets: options.saveTargets, today: now, names, mode: 'extended', chatNotes: await host.chatNotes(), chroniclesTools, summary, voice, aboutYou: aboutYou.about, ratherNot });
    turn = turnSystemPrompt({
      names, now, lastConversation, conversationRecap, voiceStyle: settings.voiceStyle,
      touchesRisk: options.touchesRisk, eatingConcern: options.eatingConcern,
      // As for a next message that says more than a few words (a short one gets the lead line instead)
      respond: { today: longDate(now), talkedToday, lastWord: 'keepGoing' },
    });
    tools = toolsFor({ mode: 'extended', chronicles: chroniclesTools });
  }

  const toolLines = tools.map(tool => `${tool.spec.name}: ${tool.spec.description}\n  input: ${JSON.stringify(tool.spec.inputSchema)}`);
  return [
    `The full system prompt ${names.companion} is sent with your next message (${settings.mode === 'extended' ? 'Extended' : 'Standard'}; ${info.provider}, ${info.model}). `
      + 'The conversation itself follows it as messages. Names and other personal details are replaced with placeholders before it is sent; '
      + `when that happens, this note goes at the end: "${PII_PLACEHOLDER_NOTE}"`,
    ...notes,
    '=== Part 1: the same on every turn ===',
    stable,
    '=== Part 2: this turn ===',
    turn,
    `=== Tools (${tools.length}), sent with the prompt as tool definitions ===`,
    `<tools>\n${toolLines.join('\n\n')}\n</tools>`,
  ].join('\n\n');
}
