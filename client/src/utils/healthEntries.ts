/* Reading health entries the same way in Health → Reports and the report for
   your doctor: an entry's fields, the day it was written, and the symptoms a
   Symptom entry lists. Pure. */

import type { DecryptedPost } from '@shared/crypto/types';
import { toDateStr } from './dateUtils.js';
import { splitSymptoms } from './symptomChips.js';
import { foodRowsFrom } from './foodLog.js';
import { sessionsFrom } from './training.js';
import { inventoryDays, type InventoryAppleHealth, type InventoryDay } from './dailyInventory.js';
import { appleHealthDays, sleepHoursOf, waterGlassesOf, workoutMinutesOf } from './appleHealthDays.js';

/** An entry's own fields (`_customFields`), or none */
export const entryFields = (e: { metadata?: unknown }): Record<string, unknown> =>
  ((e.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown>) ?? {};

/** The local day an entry was written ("YYYY-MM-DD") */
export const entryCreatedDay = (e: { createdAt: Date | string }): string =>
  toDateStr(e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt));

/** The symptoms a Symptom entry lists ("Flare day, Runny nose" → two), from its name field, else its text */
export function symptomNamesOf(e: { content: string; metadata?: unknown }, stripHtml: (html: string) => string): string[] {
  const named = entryFields(e).symptomName;
  const label = ((typeof named === 'string' && named) || stripHtml(e.content)).slice(0, 120);
  const names = splitSymptoms(label);
  return names.length ? names : [label];
}

/** The daily inventory (the check-in, Meals and Exercise, scored per day) for a range, and the
    first day any of them was logged. One reading for Reports and the report for your doctor, so
    the two always agree on which days were logged. Apple Health's day records fill in sleep,
    water and exercise only where the person's own are empty (utils/appleHealthDays) */
export function inventoryFromEntries(
  entries: DecryptedPost[], topics: { meals?: number; exercise?: number },
  range: { from: string; to: string }, stripHtml: (html: string) => string,
): { inventory: InventoryDay[]; firstDay: string } {
  const wellnessDays = entries.flatMap(e => {
    const meta = e.metadata as Record<string, unknown>;
    if (meta?._widgetType !== 'wellness-checkin') return [];
    const cf = entryFields(e);
    if (typeof cf.date !== 'string') return [];
    return [{
      date: cf.date, moodScore: Number(cf.moodScore) || 0, sleepQuality: Number(cf.sleepQuality) || 0,
      sleepHours: Number(cf.sleepHours) || 0, waterGlasses: Number(cf.waterGlasses) || 0,
      wokeAtNight: typeof cf.wokeAtNight === 'boolean' ? cf.wokeAtNight : null,
      dreamed: typeof cf.dreamed === 'boolean' ? cf.dreamed : null, eating: typeof cf.eating === 'string' ? cf.eating : '',
      workDay: Number(cf.workDay) || 0, social: Number(cf.social) || 0, procrastination: Number(cf.procrastination) || 0, stress: Number(cf.stress) || 0,
      energy: Number(cf.energy) || 0, focus: Number(cf.focus) || 0, pain: Number(cf.pain) || 0, appetite: Number(cf.appetite) || 0,
    }];
  });
  const meals = foodRowsFrom(entries, topics.meals)
    .map(r => ({ day: r.day, mealType: r.mealType, healthiness: Number(r.cf.healthiness) || 0 }));
  const workouts = sessionsFrom(entries, topics.exercise, stripHtml).map(x => ({ day: x.date, minutes: x.minutes }));
  const firsts = [...wellnessDays.map(w => w.date), ...meals.map(m => m.day), ...workouts.map(w => w.day)];
  const apple: InventoryAppleHealth[] = [...appleHealthDays(entries).values()].map(d => ({
    date: d.date, sleepHours: sleepHoursOf(d), waterGlasses: waterGlassesOf(d), exerciseMinutes: workoutMinutesOf(d),
  }));
  return {
    inventory: inventoryDays(wellnessDays, meals, workouts, range, apple),
    firstDay: firsts.length ? firsts.reduce((a, b) => (b < a ? b : a)) : '',
  };
}
