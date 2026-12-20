/* One day of Apple Health as Chronicles writes it: what Smith hands over (`health.readDays`),
   checked and turned into the day record's fields and text, and whether a record's figures
   changed. Pure. The format is described in utils/appleHealthDays.ts. */

import {
  APPLE_HEALTH_WIDGET, GLASS_ML, clockText, minutesText, waterText, wholeNumber,
  type AppleDose, type AppleWorkout,
} from '../utils/appleHealthDays.js';
import { exerciseTypeLabel } from '../utils/exerciseSummary.js';

/** A day as Smith's `health.readDays` returns it (docs/SMITH_REBUILD_PLAN.md, "The bridge") */
export interface BridgeHealthDay {
  date: string;
  steps?: number;
  sleepMinutes?: number;
  bedTime?: string;
  wakeTime?: string;
  waterMl?: number;
  activeEnergyKcal?: number;
  workouts?: AppleWorkout[];
  doses?: AppleDose[];
  /** Every other figure Apple Health shares, by label, with its unit ("Resting heart rate": "58 bpm") */
  metrics?: Record<string, string>;
}

/* What a day can hold: anything past these is a mistake, not a figure */
const LIMITS = { steps: 200_000, sleepMinutes: 24 * 60, waterMl: 20_000, activeEnergyKcal: 20_000, workoutMinutes: 24 * 60, kcal: 20_000 };
const MAX_DAYS = 400;
const MAX_WORKOUTS = 50;
const MAX_DOSES = 100;
const MAX_METRICS = 200;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
type Raw = Record<string, unknown>;

const figure = (v: unknown, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : undefined;
const clock = (v: unknown): string | undefined => (typeof v === 'string' && TIME.test(v) ? v : undefined);
const words = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  // One line, no markup characters a list could trip on
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return t || undefined;
};
const validDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DAY.test(v)) return false;
  const d = new Date(`${v}T12:00:00`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** What `health.readDays` answered, checked: only well-formed days and figures are kept
    (one per date, the last given), anything else is dropped */
export function parseReadDays(raw: unknown): BridgeHealthDay[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, BridgeHealthDay>();
  for (const item of raw.slice(0, MAX_DAYS)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Raw;
    if (!validDay(o.date)) continue;
    const day: BridgeHealthDay = { date: o.date };
    const steps = figure(o.steps, LIMITS.steps);
    if (steps !== undefined) day.steps = steps;
    const sleep = figure(o.sleepMinutes, LIMITS.sleepMinutes);
    if (sleep !== undefined) day.sleepMinutes = sleep;
    const bed = clock(o.bedTime);
    if (bed) day.bedTime = bed;
    const wake = clock(o.wakeTime);
    if (wake) day.wakeTime = wake;
    const water = figure(o.waterMl, LIMITS.waterMl);
    if (water !== undefined) day.waterMl = water;
    const energy = figure(o.activeEnergyKcal, LIMITS.activeEnergyKcal);
    if (energy !== undefined) day.activeEnergyKcal = energy;
    if (Array.isArray(o.workouts)) {
      const workouts = o.workouts.slice(0, MAX_WORKOUTS).flatMap((w): AppleWorkout[] => {
        if (!w || typeof w !== 'object') return [];
        const x = w as Raw;
        const minutes = figure(x.minutes, LIMITS.workoutMinutes);
        if (minutes === undefined) return [];
        const out: AppleWorkout = { kind: words(x.kind, 40)?.toLowerCase() ?? 'other', minutes: Math.round(minutes) };
        const name = words(x.name, 60);
        if (name) out.name = name;
        const kcal = figure(x.kcal, LIMITS.kcal);
        if (kcal !== undefined) out.kcal = Math.round(kcal);
        const start = clock(x.start);
        if (start) out.start = start;
        return [out];
      });
      if (workouts.length) day.workouts = workouts;
    }
    if (Array.isArray(o.doses)) {
      const doses = o.doses.slice(0, MAX_DOSES).flatMap((d): AppleDose[] => {
        if (!d || typeof d !== 'object') return [];
        const x = d as Raw;
        const name = words(x.name, 120);
        if (!name || (x.status !== 'taken' && x.status !== 'skipped')) return [];
        const out: AppleDose = { name, status: x.status };
        const at = clock(x.time);
        if (at) out.time = at;
        const due = clock(x.scheduledTime);
        if (due) out.scheduledTime = due;
        const amount = words(x.dose, 60);
        if (amount) out.dose = amount;
        return [out];
      });
      if (doses.length) day.doses = doses;
    }
    if (o.metrics && typeof o.metrics === 'object' && !Array.isArray(o.metrics)) {
      const metrics: Record<string, string> = {};
      for (const [label, value] of Object.entries(o.metrics as Raw).slice(0, MAX_METRICS)) {
        const l = words(label, 80);
        const v = words(value, 80);
        if (l && v) metrics[l] = v;
      }
      if (Object.keys(metrics).length) day.metrics = metrics;
    }
    byDate.set(day.date, day);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The fields the sync owns on a day record: replaced as a set on every update (anything else
    on the record, such as an older sync's profile, is kept) */
export const FIGURE_FIELDS = [
  'steps', 'sleepMinutes', 'sleepHours', 'bedTime', 'wakeTime', 'waterMl', 'waterGlasses',
  'activeEnergyKcal', 'workouts', 'doses', 'appleHealth',
] as const;

/** A day's record fields; null when Apple Health has nothing for the day */
export function dayRecordFields(day: BridgeHealthDay): Record<string, unknown> | null {
  const fields: Record<string, unknown> = {};
  if (day.steps) fields.steps = Math.round(day.steps);
  if (day.sleepMinutes) {
    fields.sleepMinutes = Math.round(day.sleepMinutes);
    // The check-in's terms, for readers that know only those: half hours, up to 12
    fields.sleepHours = Math.min(12, Math.round(day.sleepMinutes / 30) / 2);
    if (day.bedTime) fields.bedTime = day.bedTime;
    if (day.wakeTime) fields.wakeTime = day.wakeTime;
  }
  if (day.waterMl) {
    fields.waterMl = Math.round(day.waterMl);
    const glasses = Math.min(20, Math.round(day.waterMl / GLASS_ML));
    if (glasses > 0) fields.waterGlasses = glasses;
  }
  if (day.activeEnergyKcal) fields.activeEnergyKcal = Math.round(day.activeEnergyKcal);
  if (day.workouts?.length) fields.workouts = day.workouts;
  if (day.doses?.length) fields.doses = day.doses;
  if (day.metrics && Object.keys(day.metrics).length) fields.appleHealth = day.metrics;
  if (!Object.keys(fields).length) return null;
  return { date: day.date, ...fields };
}

/** A value written out the same way whatever order its keys were made in */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Raw).sort().map(k => `${JSON.stringify(k)}:${stable((value as Raw)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Whether the figures differ between what a record holds and what was just read */
export function figuresChanged(saved: Record<string, unknown>, next: Record<string, unknown>): boolean {
  return FIGURE_FIELDS.some(k => stable(saved[k]) !== stable(next[k])) || saved.date !== next.date;
}

/** A record's fields brought up to date: the figures replaced as a set, anything else kept */
export function updatedFields(saved: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const kept = Object.fromEntries(Object.entries(saved).filter(([k]) => !(FIGURE_FIELDS as readonly string[]).includes(k)));
  return { ...kept, ...next };
}

/* ── The record's text ── */

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "Thu, Dec 18, 2026" */
const longDay = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

const workoutText = (w: AppleWorkout) => {
  const label = (w.kind !== 'other' && exerciseTypeLabel(w.kind)) || w.name || 'Workout';
  return [label, minutesText(w.minutes), w.kcal ? `${wholeNumber(w.kcal)} kcal` : ''].filter(Boolean).join(' · ');
};

const doseText = (d: AppleDose) =>
  `${d.name}${d.dose ? ` ${d.dose}` : ''} ${d.status}${d.time ? ` ${clockText(d.time)}` : ''}`;

/** The record's text, as it reads in a list: the day, then each figure on a line */
export function dayRecordLines(fields: Record<string, unknown>): string[] {
  const num = (k: string) => (typeof fields[k] === 'number' ? (fields[k] as number) : 0);
  const date = typeof fields.date === 'string' ? fields.date : '';
  const lines = [`Apple Health, ${date ? longDay(date) : ''}`.trim()];
  if (num('steps')) lines.push(`Steps ${wholeNumber(num('steps'))}`);
  const sleep = num('sleepMinutes') || num('sleepHours') * 60;
  if (sleep) {
    const bed = typeof fields.bedTime === 'string' ? fields.bedTime : '';
    const wake = typeof fields.wakeTime === 'string' ? fields.wakeTime : '';
    lines.push(`Sleep ${minutesText(sleep)}${bed && wake ? ` (${clockText(bed)} to ${clockText(wake)})` : ''}`);
  }
  const water = num('waterMl') || num('waterGlasses') * GLASS_ML;
  if (water) lines.push(`Water ${waterText(water)}`);
  if (num('activeEnergyKcal')) lines.push(`Active energy ${wholeNumber(num('activeEnergyKcal'))} kcal`);
  const workouts = Array.isArray(fields.workouts) ? (fields.workouts as AppleWorkout[]) : [];
  for (const w of workouts) lines.push(`Workout: ${workoutText(w)}`);
  const doses = Array.isArray(fields.doses) ? (fields.doses as AppleDose[]) : [];
  if (doses.length) lines.push(`Doses: ${doses.map(doseText).join(', ')}`);
  const metrics = fields.appleHealth && typeof fields.appleHealth === 'object' ? (fields.appleHealth as Record<string, string>) : {};
  for (const label of Object.keys(metrics).sort()) lines.push(`${label} ${metrics[label]}`);
  return lines;
}

export const dayRecordHtml = (fields: Record<string, unknown>): string =>
  dayRecordLines(fields).map(line => `<p>${escapeHtml(line)}</p>`).join('');

/** Text the sync may replace: what it wrote itself, or what Smith's own sync wrote before
    (its first line is "Apple Health, YYYY-MM-DD"). Anything else the person wrote is kept */
export function isGeneratedText(content: string, savedFields: Record<string, unknown>): boolean {
  if (!content.trim() || content === dayRecordHtml(savedFields)) return true;
  return /^<p>Apple Health, \d{4}-\d{2}-\d{2}<\/p>/.test(content);
}

/** A new day record's metadata (the topic and when it was made are added by the sync) */
export const newRecordMetadata = (fields: Record<string, unknown>): Record<string, unknown> =>
  ({ _widgetType: APPLE_HEALTH_WIDGET, _customFields: fields });
