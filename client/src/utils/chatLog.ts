/* `/log` in the In-App AI chat: describe your day in a sentence or two ("Bad
   migraine since 2, took ibuprofen, slept 5 hours") and the AI suggests the
   entries — one command a line — which the person ticks and saves. Nothing is
   saved until they do. Pure: the prompt's rules and the reply's parser.

   Commands the reply may hold:
     /save <Topic> <text>   an entry, shaped like the topic's form (chatSaveEntry)
     /took <medication>     a dose of an as-needed medication, now
     /slept <hours>         hours slept, on today's wellness check-in */

import { parseSaveCommand, type TopicRef } from './chatSave.js';

export const LOG_PREFIX = /^\/log\b/i;

/** The message asks for entries to be suggested */
export const isLogRequest = (text: string): boolean => LOG_PREFIX.test(text.trim());

/** What the system prompt adds so the model knows how to answer /log (kept in chatSave, beside the prompt) */
export { LOG_RULES } from './chatSave.js';

export type LogItem =
  | { kind: 'save'; line: string; topic: TopicRef; text: string }
  | { kind: 'took'; line: string; name: string }
  | { kind: 'slept'; line: string; hours: number };

const MAX_ITEMS = 12;

/** The commands in a reply (backticks or bare lines), each once, in order */
export function parseLogReply(reply: string, topics: TopicRef[]): LogItem[] {
  const candidates: string[] = [];
  for (const m of reply.matchAll(/`([^`\n]+)`/g)) candidates.push(m[1]);
  for (const raw of reply.split('\n')) {
    const line = raw.trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.)]\s*/, '');
    if (/^\/(save|took|slept)\b/i.test(line) && !line.includes('`')) candidates.push(line);
  }
  const out: LogItem[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const line = c.trim().replace(/\s+/g, ' ');
    const key = line.toLowerCase();
    if (seen.has(key) || out.length >= MAX_ITEMS) continue;
    const took = /^\/took\s+(.{1,80})$/i.exec(line);
    const slept = /^\/slept\s+(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)?$/i.exec(line);
    let item: LogItem | null = null;
    if (took) item = { kind: 'took', line, name: took[1].trim() };
    else if (slept) {
      const hours = Number(slept[1]);
      if (hours > 0 && hours <= 24) item = { kind: 'slept', line, hours: Math.round(hours * 2) / 2 };
    } else {
      const cmd = parseSaveCommand(line, topics);
      // Saving the conversation isn't something /log suggests
      if (cmd.kind === 'save') item = { kind: 'save', line, topic: cmd.topic, text: cmd.text };
    }
    if (!item) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** What a /log reply says besides its commands (a question back, a caveat), else '' — shown above
    the review so nothing the AI wrote is lost */
export function logReplyNote(reply: string): string {
  return reply.split('\n')
    .map(raw => raw.replace(/`\/(?:save|took|slept)\b[^`\n]*`/gi, '').trim())
    .filter(line => !/^(?:[-*•]\s*|\d+[.)]\s*)?\/(?:save|took|slept)\b/i.test(line))
    // A bullet or number whose command was taken out
    .filter(line => !/^(?:[-*•]|\d+[.)])$/.test(line))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** How an item reads in the review: "Symptom · Migraine | severity: 7", "Took Ibuprofen", "Slept 5 h" */
export function logItemLabel(item: LogItem): string {
  if (item.kind === 'took') return `Took ${item.name}`;
  if (item.kind === 'slept') return `Slept ${item.hours} h`;
  return `${item.topic.name} · ${item.text}`;
}

export interface MedOption { id: number; title: string }
export type MedMatch = { kind: 'one'; med: MedOption } | { kind: 'several'; titles: string[] } | { kind: 'none' };

/** The medication a /took line means: the same name first, else the names it starts, else
    the names holding it. Two at the same level are never guessed between — ticking the
    wrong medication's dose is worse than asking ("vitamin" → Vitamin D3 or Vitamin B12?) */
export function matchMedication(name: string, meds: MedOption[]): MedMatch {
  const want = name.trim().toLowerCase();
  if (!want) return { kind: 'none' };
  const lower = (m: MedOption) => m.title.trim().toLowerCase();
  for (const test of [(t: string) => t === want, (t: string) => t.startsWith(want), (t: string) => t.includes(want)]) {
    const found = meds.filter(m => test(lower(m)));
    if (found.length === 1) return { kind: 'one', med: found[0] };
    if (found.length > 1) return { kind: 'several', titles: found.map(m => m.title) };
  }
  return { kind: 'none' };
}
