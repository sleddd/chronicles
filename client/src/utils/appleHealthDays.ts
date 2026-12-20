/* Apple Health's figures as Chronicles keeps them, and how every reader uses them. Pure.

   Smith (the iPhone and iPad app) reads Apple Health and hands each day's figures to this
   client, which writes them as one entry a day (`_widgetType: 'apple-health-day'`) in the
   "Apple Health" topic (services/appleHealthSync.ts). Everything else only reads those
   entries, on any device and in any browser: the data is just entries.

   The rule wherever a day is read: the person's own values stand (their wellness card,
   their Exercise entries); Apple's figures fill in only where theirs are empty, and say
   so ("from Apple Health"). Apple Health never writes or creates a wellness card.

   The entry's fields (`_customFields`), as written now:
     date              'YYYY-MM-DD' (the local day; sleep is the night that ended that morning)
     steps             whole steps
     sleepMinutes      minutes asleep;  sleepHours: the same to the half hour (older readers)
     bedTime/wakeTime  'HH:MM', when known
     waterMl           millilitres;     waterGlasses: whole 8 oz glasses (older readers)
     activeEnergyKcal  active energy burned, kcal
     workouts          [{ kind, name?, minutes, kcal?, start? }]  kind: an Exercise type ('running'…)
     doses             [{ name, status: 'taken' | 'skipped', time?, scheduledTime?, dose? }]
     appleHealth       { label: 'value unit' } every other figure ("Resting heart rate": "58 bpm")
   Records Smith wrote before (only date, sleepHours, waterGlasses, steps, appleHealth,
   appleHealthProfile, appleHealthMedications) read the same way. */

export const APPLE_HEALTH_WIDGET = 'apple-health-day';
export const APPLE_HEALTH_TOPIC = 'Apple Health';
export const APPLE_HEALTH_TOPIC_ICON = 'heart-pulse';
/** A glass, as Chronicles counts water: 8 US fluid ounces */
export const GLASS_ML = 236.588;
/** What a figure filled in from Apple Health is labelled with */
export const FROM_APPLE_HEALTH = 'from Apple Health';

export interface AppleWorkout {
  /** An Exercise type ('walking', 'running', 'strength', 'other'…) */
  kind: string;
  /** Apple's own name for it, when Chronicles has no type for it ("Pilates") */
  name?: string;
  minutes: number;
  kcal?: number;
  /** 'HH:MM' it started */
  start?: string;
}

export interface AppleDose {
  name: string;
  status: 'taken' | 'skipped';
  /** 'HH:MM' it was logged */
  time?: string;
  /** 'HH:MM' it was due, for a scheduled one */
  scheduledTime?: string;
  /** "500 mg" */
  dose?: string;
}

export interface AppleHealthDay {
  entryId: number;
  date: string;
  steps: number | null;
  sleepMinutes: number | null;
  bedTime: string | null;
  wakeTime: string | null;
  waterMl: number | null;
  activeEnergyKcal: number | null;
  workouts: AppleWorkout[];
  doses: AppleDose[];
  /** Every other figure, by label */
  metrics: Record<string, string>;
}

type Meta = Record<string, unknown>;
type EntryLike = { id: number; metadata?: unknown };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const time = (v: unknown): string | null => (typeof v === 'string' && TIME.test(v) ? v : null);
const text = (v: unknown, max = 120): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Whether an entry's metadata is an Apple Health day record */
export function isAppleHealthDay(meta: unknown): boolean {
  return (meta as Meta | null | undefined)?._widgetType === APPLE_HEALTH_WIDGET;
}

/** Whether any of the entries is an Apple Health day record */
export function hasAppleHealthDays(entries: readonly EntryLike[] | null | undefined): boolean {
  return (entries ?? []).some(entry => isAppleHealthDay(entry.metadata));
}

function workoutsOf(v: unknown): AppleWorkout[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap(w => {
    const o = (w ?? {}) as Meta;
    const minutes = positive(o.minutes);
    const kind = text(o.kind, 40) || 'other';
    if (minutes === null) return [];
    const out: AppleWorkout = { kind, minutes };
    const name = text(o.name, 60);
    if (name) out.name = name;
    const kcal = positive(o.kcal);
    if (kcal !== null) out.kcal = kcal;
    const start = time(o.start);
    if (start) out.start = start;
    return [out];
  });
}

function dosesOf(v: unknown): AppleDose[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap(d => {
    const o = (d ?? {}) as Meta;
    const name = text(o.name);
    if (!name || (o.status !== 'taken' && o.status !== 'skipped')) return [];
    const out: AppleDose = { name, status: o.status };
    const at = time(o.time);
    if (at) out.time = at;
    const due = time(o.scheduledTime);
    if (due) out.scheduledTime = due;
    const dose = text(o.dose, 60);
    if (dose) out.dose = dose;
    return [out];
  });
}

function metricsOf(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [label, value] of Object.entries(v as Meta)) {
    if (typeof value === 'string' && value.trim() && label.trim()) out[label.trim().slice(0, 80)] = value.trim().slice(0, 80);
  }
  return out;
}

/** An Apple Health day record's figures (either format); null for any other entry */
export function readAppleHealthDay(entry: EntryLike): AppleHealthDay | null {
  const meta = entry.metadata as Meta | null | undefined;
  if (!isAppleHealthDay(meta)) return null;
  const cf = (meta?._customFields ?? {}) as Meta;
  const date = typeof cf.date === 'string' ? cf.date.slice(0, 10) : '';
  if (!DAY.test(date)) return null;
  const sleepHours = positive(cf.sleepHours);
  const glasses = positive(cf.waterGlasses);
  return {
    entryId: entry.id,
    date,
    steps: positive(cf.steps),
    sleepMinutes: positive(cf.sleepMinutes) ?? (sleepHours === null ? null : Math.round(sleepHours * 60)),
    bedTime: time(cf.bedTime),
    wakeTime: time(cf.wakeTime),
    waterMl: positive(cf.waterMl) ?? (glasses === null ? null : Math.round(glasses * GLASS_ML)),
    activeEnergyKcal: positive(cf.activeEnergyKcal),
    workouts: workoutsOf(cf.workouts),
    doses: dosesOf(cf.doses),
    metrics: metricsOf(cf.appleHealth),
  };
}

/** Every Apple Health day among the entries, one a day (a day written twice reads as the
    first record, the other filling in what it lacks), by date */
export function appleHealthDays(entries: readonly EntryLike[]): Map<string, AppleHealthDay> {
  const byDate = new Map<string, AppleHealthDay>();
  const records = entries.map(readAppleHealthDay).filter((d): d is AppleHealthDay => d !== null)
    .sort((a, b) => a.entryId - b.entryId);
  for (const day of records) {
    const kept = byDate.get(day.date);
    if (!kept) { byDate.set(day.date, { ...day }); continue; }
    kept.steps ??= day.steps;
    kept.sleepMinutes ??= day.sleepMinutes;
    kept.bedTime ??= day.bedTime;
    kept.wakeTime ??= day.wakeTime;
    kept.waterMl ??= day.waterMl;
    kept.activeEnergyKcal ??= day.activeEnergyKcal;
    if (!kept.workouts.length) kept.workouts = day.workouts;
    if (!kept.doses.length) kept.doses = day.doses;
    kept.metrics = { ...day.metrics, ...kept.metrics };
  }
  return byDate;
}

/* ── In the check-in's terms ── */

/** Hours asleep, to the tenth */
export const sleepHoursOf = (day: AppleHealthDay): number | null =>
  day.sleepMinutes === null ? null : Math.round(day.sleepMinutes / 6) / 10;

/** Whole glasses of water (8 oz) */
export const waterGlassesOf = (day: AppleHealthDay): number | null => {
  if (day.waterMl === null) return null;
  const glasses = Math.round(day.waterMl / GLASS_ML);
  return glasses > 0 ? glasses : null;
};

/** Minutes of workouts */
export const workoutMinutesOf = (day: AppleHealthDay): number =>
  Math.round(day.workouts.reduce((sum, w) => sum + w.minutes, 0));

/* ── The merge rule ── */

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || v === 0 || (typeof v === 'number' && !Number.isFinite(v));

/** Their own value when they have one; else Apple's, marked as Apple's */
export function theirsFirst<T>(theirs: T | null | undefined, apples: T | null | undefined): { value: T | null; fromAppleHealth: boolean } {
  if (!isEmpty(theirs)) return { value: theirs as T, fromAppleHealth: false };
  if (!isEmpty(apples)) return { value: apples as T, fromAppleHealth: true };
  return { value: null, fromAppleHealth: false };
}

/** A day's sleep, water and steps for a reader: the person's card first, Apple filling in */
export interface FilledDay {
  date: string;
  sleepHours: number | null;
  waterGlasses: number | null;
  steps: number | null;
  /** Which of the three came from Apple Health */
  fromAppleHealth: ('sleepHours' | 'waterGlasses' | 'steps')[];
}

export function fillDay(
  date: string,
  card: { sleepHours?: unknown; waterGlasses?: unknown; steps?: unknown } | null | undefined,
  apple: AppleHealthDay | null | undefined,
): FilledDay {
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : null);
  const sleep = theirsFirst(num(card?.sleepHours), apple ? sleepHoursOf(apple) : null);
  const water = theirsFirst(num(card?.waterGlasses), apple ? waterGlassesOf(apple) : null);
  const steps = theirsFirst(num(card?.steps), apple?.steps ?? null);
  const from: FilledDay['fromAppleHealth'] = [];
  if (sleep.fromAppleHealth) from.push('sleepHours');
  if (water.fromAppleHealth) from.push('waterGlasses');
  if (steps.fromAppleHealth) from.push('steps');
  return { date, sleepHours: sleep.value, waterGlasses: water.value, steps: steps.value, fromAppleHealth: from };
}

/** Exercise sessions with Apple's workouts filling in the days the person logged none */
export function withAppleWorkouts<S extends { day: string; minutes: number }>(
  sessions: readonly S[],
  apple: ReadonlyMap<string, AppleHealthDay>,
  make: (day: string, workout: AppleWorkout) => S,
): (S & { fromAppleHealth?: true })[] {
  const theirDays = new Set(sessions.map(s => s.day));
  const out: (S & { fromAppleHealth?: true })[] = [...sessions];
  for (const day of apple.values()) {
    if (theirDays.has(day.date)) continue;
    for (const w of day.workouts) out.push({ ...make(day.date, w), fromAppleHealth: true });
  }
  return out;
}

/* ── A range, summed up (Reports) ── */

export interface AppleFigureSummary {
  /** Days in the range with the figure */
  days: number;
  /** Average over those days */
  average: number;
  /** Today's, or null */
  today: number | null;
  /** The last 7 days' average, or null */
  week: number | null;
}

export interface AppleHealthSummary {
  steps: AppleFigureSummary | null;
  activeEnergyKcal: AppleFigureSummary | null;
  workouts: { count: number; minutes: number; days: number } | null;
}

/** A 'YYYY-MM-DD' day moved by some days */
export const addDays = (day: string, by: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Steps, active energy and workouts in a range (inclusive); null where there are none */
export function summarizeAppleHealth(
  apple: ReadonlyMap<string, AppleHealthDay>, range: { from: string; to: string }, today: string,
): AppleHealthSummary {
  const days = [...apple.values()].filter(d => d.date >= range.from && d.date <= range.to);
  const weekFrom = addDays(today, -6);
  const week = [...apple.values()].filter(d => d.date >= weekFrom && d.date <= today);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const figure = (pick: (d: AppleHealthDay) => number | null): AppleFigureSummary | null => {
    const values = days.map(pick).filter((v): v is number => v !== null && v > 0);
    if (!values.length) return null;
    const weekValues = week.map(pick).filter((v): v is number => v !== null && v > 0);
    const todays = apple.get(today);
    return {
      days: values.length, average: avg(values),
      today: todays ? pick(todays) : null,
      week: weekValues.length ? avg(weekValues) : null,
    };
  };
  const withWorkouts = days.filter(d => d.workouts.length > 0);
  return {
    steps: figure(d => d.steps),
    activeEnergyKcal: figure(d => d.activeEnergyKcal),
    workouts: withWorkouts.length ? {
      count: withWorkouts.reduce((n, d) => n + d.workouts.length, 0),
      minutes: withWorkouts.reduce((n, d) => n + workoutMinutesOf(d), 0),
      days: withWorkouts.length,
    } : null,
  };
}

/** Whether a summary has anything to show */
export const summaryHasFigures = (s: AppleHealthSummary) => !!(s.steps || s.activeEnergyKcal || s.workouts);

/* ── Words ── */

/** 8412 → "8,412" */
export const wholeNumber = (n: number) => Math.round(n).toLocaleString('en-US');

/** 440 → "7 h 20 min", 45 → "45 min" */
export function minutesText(minutes: number): string {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${rest} min`;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "23:05" → "11:05 PM" */
export function clockText(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** 1500 → "1.5 L", 600 → "600 ml" */
export const waterText = (ml: number) => (ml >= 1000 ? `${(Math.round(ml / 100) / 10).toString()} L` : `${Math.round(ml)} ml`);
