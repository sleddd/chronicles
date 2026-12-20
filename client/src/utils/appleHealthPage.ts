/* Health → Apple Health, worked out from the Apple Health day records (utils/appleHealthDays.ts).
   Pure: the page (views/AppleHealthView.tsx) only lays these out.

   - The tiles: the latest synced day's (or the day picked on the page's) steps, sleep, water, exercise and active energy; then
     resting heart rate, heart rate variability and weight from the latest day that has each
     among its other figures (`metrics`), since Apple doesn't record those every day
   - The last 7 days (ending on the day picked): steps and hours asleep, one value a day (0 where nothing came in)
   - Workouts in the last 14 days, newest first
   - The latest day's other figures, less the three the tiles show */

import {
  addDays, clockText, minutesText, sleepHoursOf, waterGlassesOf, waterText, wholeNumber, workoutMinutesOf,
  type AppleHealthDay, type AppleWorkout,
} from './appleHealthDays.js';

/** The tiles' "unknown" */
export const UNKNOWN = '—';

/** A figure Apple keeps among a day's other figures, found by its label */
interface MetricKind {
  /** The tile's name */
  name: string;
  /** Whether a label is this figure ("Heart rate variability SDNN" is heart rate variability) */
  matches: (label: string) => boolean;
}

const RESTING_HEART_RATE: MetricKind = { name: 'Resting heart rate', matches: label => label.toLowerCase() === 'resting heart rate' };
const HEART_RATE_VARIABILITY: MetricKind = { name: 'Heart rate variability', matches: label => label.toLowerCase().startsWith('heart rate variability') };
const WEIGHT: MetricKind = { name: 'Weight', matches: label => ['body mass', 'weight'].includes(label.toLowerCase()) };

/** The figures the tiles show, so the list of other figures leaves them out */
const TILE_METRICS = [RESTING_HEART_RATE, HEART_RATE_VARIABILITY, WEIGHT];

export interface MetricReading {
  label: string;
  /** As Apple wrote it: "58 bpm" */
  text: string;
  /** The day it's from */
  date: string;
}

/** The newest day first */
export function newestFirst(days: Iterable<AppleHealthDay>): AppleHealthDay[] {
  return [...days].sort((a, b) => b.date.localeCompare(a.date));
}

/** The latest day on or before today; null when there's none */
export function latestDay(days: Iterable<AppleHealthDay>, today: string): AppleHealthDay | null {
  return newestFirst(days).find(day => day.date <= today) ?? null;
}

/** A figure from the latest day (on or before today) that has it among its other figures */
export function latestMetric(days: Iterable<AppleHealthDay>, today: string, kind: MetricKind): MetricReading | null {
  for (const day of newestFirst(days)) {
    if (day.date > today) continue;
    const label = Object.keys(day.metrics).find(kind.matches);
    if (label) return { label, text: day.metrics[label], date: day.date };
  }
  return null;
}

/** "58 bpm" → { value: 58, unit: 'bpm' }; null when it doesn't start with a number */
export function splitFigure(text: string): { value: number; unit: string } | null {
  const match = /^\s*(-?\d+(?:[.,]\d+)?)\s*(.*)$/.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) ? { value, unit: match[2].trim() } : null;
}

/** Kilograms, from Apple's weight in whatever unit the Health app uses */
export function kilogramsFrom(text: string): number | null {
  const figure = splitFigure(text);
  if (!figure || figure.value <= 0) return null;
  const unit = figure.unit.toLowerCase();
  if (unit === 'kg' || unit === '') return figure.value;
  if (unit === 'lb' || unit === 'lbs') return figure.value * 0.45359237;
  if (unit === 'g') return figure.value / 1000;
  if (unit === 'st') return figure.value * 6.35029318;
  return null;
}

/** Whether weight reads in pounds where this browser's region measures that way (the US, Liberia, Myanmar) */
export function usesPounds(locale: string | undefined): boolean {
  if (!locale) return false;
  let region: string | undefined;
  try { region = new Intl.Locale(locale).maximize().region; } catch { region = locale.split(/[-_]/)[1]?.toUpperCase(); }
  return region === 'US' || region === 'LR' || region === 'MM';
}

export interface AppleTile {
  name: string;
  /** The figure, or "—" when unknown */
  value: string;
  /** Its unit (none when unknown) */
  unit?: string;
  /** The note at the top right: "last night", "1.5 L", the day it's from */
  caption?: string;
  /** Lines under the figure: sleep's bed and wake times */
  rows?: [string, string][];
}

/** "Today", "Yesterday", or "Dec 16" */
export function dayWord(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === addDays(today, -1)) return 'Yesterday';
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** The figure tile for a metric: its number and unit, and the day when it isn't the latest synced day's */
function metricTile(name: string, reading: MetricReading | null, latestDate: string | null, today: string, sameDay: string | undefined = 'latest'): AppleTile {
  const figure = reading ? splitFigure(reading.text) : null;
  if (!reading || !figure) return { name, value: UNKNOWN };
  return {
    name,
    value: String(figure.value),
    unit: figure.unit || undefined,
    caption: reading.date === latestDate ? sameDay : dayWord(reading.date, today),
  };
}

/** The day record for one date; null when nothing came in that day */
export function dayOn(days: Iterable<AppleHealthDay>, date: string): AppleHealthDay | null {
  for (const day of days) if (day.date === date) return day;
  return null;
}

/** The page's eight tiles, in order; "—" for what isn't known. With `on` (a day picked on the page)
    the first five are that day's own, and the heart and weight tiles the latest on or before it */
export function appleHealthTiles(days: Iterable<AppleHealthDay>, today: string, inPounds: boolean, on?: string): AppleTile[] {
  const list = [...days];
  const day = on ? dayOn(list, on) : latestDay(list, today);
  const latestDate = on ?? day?.date ?? null;
  const asOf = on ?? today;
  // A figure from the picked day itself needs no note; from the latest synced day it says "latest"
  const sameDay = on ? undefined : 'latest';

  const steps: AppleTile = day?.steps ? { name: 'Steps', value: wholeNumber(day.steps) } : { name: 'Steps', value: UNKNOWN };

  const sleepHours = day ? sleepHoursOf(day) : null;
  const sleep: AppleTile = sleepHours !== null && day
    ? {
      name: 'Sleep', value: String(sleepHours), unit: 'h', caption: 'last night',
      rows: day.bedTime && day.wakeTime ? [['Bed', clockText(day.bedTime)], ['Up', clockText(day.wakeTime)]] : undefined,
    }
    : { name: 'Sleep', value: UNKNOWN, caption: 'last night' };

  const glasses = day ? waterGlassesOf(day) : null;
  const water: AppleTile = day?.waterMl
    ? { name: 'Water', value: String(glasses ?? 0), unit: glasses === 1 ? 'glass' : 'glasses', caption: waterText(day.waterMl) }
    : { name: 'Water', value: UNKNOWN };

  const exerciseMinutes = day ? workoutMinutesOf(day) : 0;
  const exercise: AppleTile = day && exerciseMinutes > 0
    ? { name: 'Exercise', value: String(exerciseMinutes), unit: 'min', caption: `${day.workouts.length} ${day.workouts.length === 1 ? 'workout' : 'workouts'}` }
    : { name: 'Exercise', value: UNKNOWN };

  const energy: AppleTile = day?.activeEnergyKcal
    ? { name: 'Active energy', value: wholeNumber(day.activeEnergyKcal), unit: 'kcal' }
    : { name: 'Active energy', value: UNKNOWN };

  const restingHeartRate = metricTile('Resting heart rate', latestMetric(list, asOf, RESTING_HEART_RATE), latestDate, today, sameDay);
  const variability = metricTile('Heart rate variability', latestMetric(list, asOf, HEART_RATE_VARIABILITY), latestDate, today, sameDay);

  const weightReading = latestMetric(list, asOf, WEIGHT);
  const kilograms = weightReading ? kilogramsFrom(weightReading.text) : null;
  const weight: AppleTile = weightReading && kilograms !== null
    ? {
      name: 'Weight',
      value: inPounds ? String(Math.round(kilograms * 2.20462262)) : (Math.round(kilograms * 10) / 10).toFixed(1),
      unit: inPounds ? 'lb' : 'kg',
      caption: weightReading.date === latestDate ? sameDay : dayWord(weightReading.date, today),
    }
    : { name: 'Weight', value: UNKNOWN };

  return [steps, sleep, water, exercise, energy, restingHeartRate, variability, weight];
}

/** The 7 days ending `today` (or the day picked): each day's short name, steps and hours asleep (0 where none came in) */
export function lastSevenDays(days: Iterable<AppleHealthDay>, today: string): { labels: string[]; steps: number[]; sleepHours: number[]; dates: string[] } {
  const byDate = new Map([...days].map(day => [day.date, day]));
  const dates = Array.from({ length: 7 }, (_, index) => addDays(today, index - 6));
  return {
    dates,
    labels: dates.map(date => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })),
    steps: dates.map(date => Math.round(byDate.get(date)?.steps ?? 0)),
    sleepHours: dates.map(date => {
      const day = byDate.get(date);
      return day ? sleepHoursOf(day) ?? 0 : 0;
    }),
  };
}

export interface RecentWorkout extends AppleWorkout {
  date: string;
}

/** Workouts in the 14 days ending `today` (or the day picked), newest first (a day's own in the order they started) */
export function recentWorkouts(days: Iterable<AppleHealthDay>, today: string, span = 14): RecentWorkout[] {
  const from = addDays(today, -(span - 1));
  return newestFirst(days)
    .filter(day => day.date >= from && day.date <= today)
    .flatMap(day => [...day.workouts]
      .sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
      .map(workout => ({ ...workout, date: day.date })));
}

/** The latest day's other figures, by label, less the ones the tiles show */
export function otherFigures(day: AppleHealthDay | null): [string, string][] {
  if (!day) return [];
  return Object.keys(day.metrics)
    .filter(label => !TILE_METRICS.some(kind => kind.matches(label)))
    .sort((a, b) => a.localeCompare(b))
    .map(label => [label, day.metrics[label]]);
}

/** "Synced just now", "Synced 5 minutes ago", "Synced 3 hours ago", "Synced Dec 16, 9:05 AM"; "Not synced yet" */
export function syncedText(lastSyncedAt: number | undefined, now: number): string {
  if (!lastSyncedAt) return 'Not synced yet';
  const minutes = Math.floor((now - lastSyncedAt) / 60000);
  if (minutes < 1) return 'Synced just now';
  if (minutes < 60) return `Synced ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Synced ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return `Synced ${new Date(lastSyncedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
}

/** A workout's line: "Running · 32 min · 280 kcal" */
export function workoutFigures(workout: AppleWorkout): string {
  return [minutesText(workout.minutes), workout.kcal ? `${wholeNumber(workout.kcal)} kcal` : null].filter(Boolean).join(' · ');
}
