/**
 * Chronicles' own information for Sam (Extended only), read from what this tab has already opened
 * — the decrypted entries and topics in the entries store — with "Don't share with AI" applied:
 * a topic on the list is never named and none of its entries go, nor does an entry hidden by its
 * own switch (`visibleToAi`, `topicHiddenFromAi`). Until the choices have been read everything
 * counts as hidden (services/aiPrivacy.ts), so nothing goes.
 *
 * Plain text only, and only what a read asks for. Nothing here touches the network itself: the
 * reader is built over the stores, so a read can't reach anything the app hasn't opened itself. The
 * one exception is the vision (Planning's Vision: their overall vision and each area's), a sealed
 * setting (`goalCategories`) the host reads through the app's own settings (`readSetting`); it is
 * kept back whole when "Your vision and goal categories" is hidden from AI.
 */
import type { ChroniclesEntry, ChroniclesReader } from '@chronicles/sam';
import type { DecryptedPost } from '@shared/crypto/types';
import { useEntriesStore } from '../stores/entriesStore.js';
import { featureHiddenFromAi, topicHiddenFromAi, visibleToAi } from './aiPrivacy.js';
import { areaInfo, goalCategoryList, orderAreas, parseGoalCategories } from '../utils/goalCategories.js';
import { stripHtml, builtinEntryName } from '../utils/stripHtml.js';
import { toDateStr } from '../utils/dateUtils.js';

type Fields = Record<string, unknown>;

/** Fields that are bookkeeping, not something the person wrote */
const SKIP_FIELD = /^(_|nutrientSource$|caloriesSource$|calorieBasis$|nutritionBasis$|photo|image|attachments?$|imageKeys?$|sortOrder$|order$)/i;

const fieldsOf = (e: DecryptedPost): Fields => ((e.metadata as Fields | undefined)?._customFields as Fields | undefined) ?? {};
const topicIdOf = (e: DecryptedPost): number | null => {
  const t = (e.metadata as Fields | undefined)?._taxonomyId;
  return typeof t === 'number' ? t : typeof t === 'string' && /^\d+$/.test(t) ? Number(t) : null;
};

function fieldText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(fieldText).filter(Boolean).join(', ');
  return '';
}

/** "key: value" for each field the person filled in */
function fieldsLine(fields: Fields): string {
  return Object.entries(fields)
    .filter(([k]) => !SKIP_FIELD.test(k))
    .map(([k, v]) => [k, fieldText(v)] as const)
    .filter(([, v]) => v && v.length <= 400)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');
}

/** The text of an entry for Sam: its name, its text and its fields */
function entryText(e: DecryptedPost): string {
  const fields = fieldsOf(e);
  const name = builtinEntryName(fields);
  const body = stripHtml(e.content ?? '').replace(/\s+/g, ' ').trim();
  const line = fieldsLine(fields);
  return [name && !body.startsWith(name) ? name : '', body, line].filter(Boolean).join(' — ').slice(0, 4000);
}

/** The entries an AI may see, with their topic's name (never a hidden topic's), newest first */
function sharedEntries(): { entry: DecryptedPost; topic: string }[] {
  const { decryptedEntries, topics } = useEntriesStore.getState();
  const names = new Map(topics.filter(t => !topicHiddenFromAi(t.id)).map(t => [t.id, t.name]));
  return visibleToAi(decryptedEntries)
    .map(entry => {
      const id = topicIdOf(entry);
      // An entry whose topic is hidden is already filtered out; one whose topic isn't known stays nameless
      return { entry, topic: id === null ? '' : names.get(id) ?? '' };
    })
    .sort((a, b) => new Date(b.entry.createdAt).getTime() - new Date(a.entry.createdAt).getTime());
}

const asEntry = ({ entry, topic }: { entry: DecryptedPost; topic: string }): ChroniclesEntry => ({
  id: entry.id,
  topic,
  date: toDateStr(new Date(entry.createdAt)),
  text: entryText(entry),
});

const named = (topic: string, ...names: string[]) => names.includes(topic.trim().toLowerCase());

/** Plain lines for a set of entries, or a line saying there are none */
const lines = (items: { entry: DecryptedPost; topic: string }[], none: string): string =>
  items.length ? items.map(i => `- ${i.topic ? `${i.topic}: ` : ''}${entryText(i.entry)}`).join('\n') : none;

export interface ChroniclesReaderDeps {
  /** A sealed setting, opened (the host's: this tab's copy, else read from the server); undefined when none. */
  readSetting?: (key: string) => Promise<unknown>;
}

/** Their vision as plain text: the overall vision, then each area's, in the order of the Planning dashboard; "" when none. */
export function visionText(raw: unknown): string {
  const config = parseGoalCategories(raw);
  const overall = config.vision?.replace(/\s+/g, ' ').trim() ?? '';
  const areas = orderAreas(goalCategoryList(config), config.areaOrder)
    .map(name => [name, areaInfo(config, name).vision?.replace(/\s+/g, ' ').trim() ?? ''] as const)
    .filter(([, vision]) => vision);
  if (!overall && !areas.length) return '';
  return [
    ...(overall ? [`Their vision: ${overall}`] : []),
    ...(areas.length ? [`Areas of life:\n${areas.map(([name, vision]) => `- ${name}: ${vision}`).join('\n')}`] : []),
  ].join('\n\n');
}

export function createChroniclesReader(deps: ChroniclesReaderDeps = {}): ChroniclesReader {
  return {
    async topics() {
      return useEntriesStore.getState().topics.filter(t => !topicHiddenFromAi(t.id)).map(t => ({ id: t.id, name: t.name }));
    },

    async recentEntries({ days, limit }) {
      const since = Date.now() - Math.max(0, days) * 86_400_000;
      return sharedEntries()
        .filter(({ entry }) => new Date(entry.createdAt).getTime() >= since)
        .slice(0, Math.max(0, Math.min(limit, 500)))
        .map(asEntry);
    },

    async searchEntries(query, options = {}) {
      const want = query.trim().toLowerCase();
      const topic = options.topic?.trim().toLowerCase();
      const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
      return sharedEntries()
        .map(asEntry)
        .filter(e => (!topic || e.topic.toLowerCase() === topic)
          && (!options.from || e.date >= options.from)
          && (!options.to || e.date <= options.to)
          && (!want || e.text.toLowerCase().includes(want) || e.topic.toLowerCase().includes(want)))
        .slice(0, limit);
    },

    async today() {
      const today = toDateStr(new Date());
      const all = sharedEntries();
      const datedToday = (f: Fields) => [f.startDate, f.date, f.performedDate, f.deadline, f.dueDate].some(d => d === today);
      const events = all.filter(i => named(i.topic, 'event', 'events', 'meeting', 'meetings') && datedToday(fieldsOf(i.entry)));
      const tasks = all.filter(i => named(i.topic, 'task', 'tasks', 'todo', 'todos')).filter(i => {
        const f = fieldsOf(i.entry);
        const due = typeof f.deadline === 'string' ? f.deadline : typeof f.dueDate === 'string' ? f.dueDate : '';
        return f.isCompleted !== true && !!due && due <= today;
      });
      const written = all.filter(i => toDateStr(new Date(i.entry.createdAt)) === today && !events.includes(i) && !tasks.includes(i));
      return [
        `Today is ${today}.`,
        `Events and meetings today:\n${lines(events, '- none')}`,
        `Tasks due today or overdue:\n${lines(tasks, '- none')}`,
        `Written today:\n${lines(written.slice(0, 30), '- nothing yet')}`,
      ].join('\n\n');
    },

    async goals() {
      const all = sharedEntries();
      const goals = all.filter(i => named(i.topic, 'goal', 'goals'));
      const milestones = all.filter(i => named(i.topic, 'milestone', 'milestones'));
      return [
        `Goals:\n${lines(goals.slice(0, 60), '- none')}`,
        `Milestones:\n${lines(milestones.slice(0, 60), '- none')}`,
      ].join('\n\n');
    },

    async health() {
      const all = sharedEntries();
      const weekAgo = Date.now() - 7 * 86_400_000;
      const recent = (i: { entry: DecryptedPost }) => new Date(i.entry.createdAt).getTime() >= weekAgo;
      const meds = all.filter(i => named(i.topic, 'medication', 'medications') && fieldsOf(i.entry).isActive !== false);
      const allergies = all.filter(i => named(i.topic, 'allergy', 'allergies'));
      const conditions = all.filter(i => named(i.topic, 'condition', 'conditions'));
      const symptoms = all.filter(i => named(i.topic, 'symptom', 'symptoms') && recent(i));
      const days = all.filter(i => (i.entry.metadata as Fields | undefined)?._widgetType === 'wellness-checkin' && recent(i));
      const meals = all.filter(i => named(i.topic, 'meals', 'meal') && recent(i));
      const exercise = all.filter(i => named(i.topic, 'exercise') && recent(i));
      return [
        `Conditions:\n${lines(conditions, '- none listed')}`,
        `Medications:\n${lines(meds, '- none listed')}`,
        `Allergies:\n${lines(allergies, '- none listed')}`,
        `Recent days (sleep, water, mood), last 7 days:\n${lines(days, '- none')}`,
        `Symptoms, last 7 days:\n${lines(symptoms, '- none')}`,
        `Meals, last 7 days:\n${lines(meals.slice(0, 40), '- none')}`,
        `Exercise, last 7 days:\n${lines(exercise, '- none')}`,
      ].join('\n\n');
    },

    // Planning's Vision: never while "Your vision and goal categories" is hidden from AI (or the choices aren't read yet)
    async vision() {
      if (featureHiddenFromAi('vision') || !deps.readSetting) return '';
      const raw = await deps.readSetting('goalCategories').catch(() => undefined);
      // Checked again: the choice may have changed while the setting was read
      if (featureHiddenFromAi('vision')) return '';
      return visionText(raw);
    },
  };
}
