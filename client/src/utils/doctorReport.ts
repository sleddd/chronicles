/* The report to take to a doctor (Health → Reports → Report for your doctor).
   Pure: everything is worked out in the browser from decrypted entries and
   dose records, and nothing is sent anywhere — it is shown and printed.

   What it says is what was recorded, never a cause: counts of days, average
   and worst severity, doses taken, skipped and missed, what changed, and the
   daily log. A day with nothing logged is said to be unknown, not symptom-free. */

import { addDays, dayList, severityBand, type SeverityBand } from './healthReport.js';
import type { MedChange } from './healthChanges.js';
import { fillDay, type AppleHealthDay } from './appleHealthDays.js';

export interface DrSymptom {
  entryId: number;
  name: string;
  /** 1–10, or null when no severity was given */
  severity: number | null;
  day: string;
  /** "HH:MM" or '' */
  time: string;
  notes: string;
  impact: string;
  flare: boolean;
  flareRecovery: string;
  flareHelped: string;
}

export interface DrMedication {
  id: number;
  name: string;
  dosage: string;
  /** Today's daily times ("08:00"); earlier ones come from its `times` changes. None, or an as-needed / weekly one, has no adherence */
  times: string[];
  asNeeded: boolean;
  weekly: boolean;
  isActive: boolean;
  /** The day it was written */
  createdDay: string;
  changes: MedChange[];
}

export interface DrDose {
  medicationPostId: number;
  date: string;
  scheduledTime: string;
  status: string;
  asNeeded?: boolean;
}

export interface DrDay {
  date: string;
  sleepHours?: number;
  mood?: number;
  period?: boolean;
  /** Steps that day (Apple Health) */
  steps?: number;
  /** The sleep figure is Apple Health's, filling in a day the person left empty: shown, labelled,
      but it doesn't make the day a logged one */
  sleepFromAppleHealth?: boolean;
}

export interface DrInput {
  from: string;
  to: string;
  today: string;
  /** Minutes from midnight now — today's later doses aren't missed yet */
  nowMinutes: number;
  symptoms: DrSymptom[];
  medications: DrMedication[];
  doses: DrDose[];
  days: DrDay[];
  /** Other recorded changes (medication changes are read from `medications`) */
  changes: { date: string; text: string }[];
  /** False when the dose records couldn't be read: doses are left out rather than called missed */
  dosesLoaded: boolean;
  /** Days with a daily-inventory answer (utils/healthEntries `inventoryFromEntries`): with the
      symptom days, the days counted as logged — the same days Health → Reports counts */
  answeredDays?: string[];
}

export interface DrSymptomRow {
  name: string;
  days: number;
  /** Over the days with a severity given; null when none had one */
  average: number | null;
  worst: number | null;
  worstDay: string | null;
  flareDays: number;
  /** One cell per day (or week, past 31 days); 'unrated': logged with no severity given */
  cells: (SeverityBand | 'none' | 'unlogged' | 'unrated')[];
}

export type DoseCell = 'all' | 'some' | 'none' | 'off';

export interface DrMedRow {
  name: string;
  dosage: string;
  asNeeded: boolean;
  /** Scheduled doses due in the period, and what happened to them; null when it has no daily schedule */
  adherence: { due: number; taken: number; skipped: number; missed: number; percent: number } | null;
  /** As-needed takes */
  takes: number;
  takeDays: number;
  cells: DoseCell[];
  changes: string[];
}

export interface DoctorReport {
  /** The range the sheet covers: never past today, and at most the last MAX_REPORT_DAYS */
  from: string;
  to: string;
  days: string[];
  /** The squares' unit: a day, or a week past 31 days */
  unit: 'day' | 'week';
  columns: string[];
  logged: number;
  symptomEntries: number;
  findings: string[];
  symptoms: DrSymptomRow[];
  sleep: { nights: number; average: number | null; short: number; fromAppleHealth: number };
  /** Steps a day (Apple Health); null without any */
  steps: { days: number; average: number } | null;
  medications: DrMedRow[];
  impacts: { day: string; symptom: string; impact: string }[];
  flares: { day: string; symptom: string; severity: number | null; recovery: string; helped: string }[];
  changes: { date: string; text: string }[];
  log: { day: string; lines: string[] }[];
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const plural = (n: number, a: string, b: string) => (n === 1 ? a : b);
/** 6.5 → "6.5", 7 → "7" */
export const one = (x: number) => (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, '');
const minutes = (hhmm: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(hhmm); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const count = (n: number) => (n < WORDS.length ? WORDS[n] : String(n));

/** "Oct 7" */
export function drDay(day: string): string {
  return new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const CHANGE_TEXT: Record<string, string> = { started: 'Started', stopped: 'Stopped', dose: 'Dose', frequency: 'How often', times: 'Times' };

function medChangeText(name: string, c: MedChange): string {
  if (c.kind === 'started') return `Started ${name}${c.to ? ` · ${c.to}` : ''}`;
  if (c.kind === 'stopped') return `Stopped ${name}`;
  return `${name}: ${CHANGE_TEXT[c.kind].toLowerCase()} ${c.from || '—'} → ${c.to || '—'}`;
}

/** "08:00, 20:00" (how a change of times is recorded) → ["08:00", "20:00"] */
const timeList = (text: string | undefined) => (text ?? '').split(',').map(t => t.trim()).filter(t => /^\d{1,2}:\d{2}/.test(t));

/** The reminder times in effect on a day: a change of times applies from its own day on,
    so a day before a change had that change's "from" times */
function timesOn(m: DrMedication): (day: string) => string[] {
  const changes = m.changes.filter(c => c.kind === 'times').sort((a, b) => a.date.localeCompare(b.date));
  return day => {
    const next = changes.find(c => c.date > day);
    return next ? timeList(next.from) : m.times;
  };
}

/** Whether a medication was being taken on a day, from its started / stopped changes.
    A day it was started or stopped counts. With none recorded: from the day it was
    written, while it is still on; one switched off with no record of when has nothing due. */
function takingOn(m: DrMedication): (day: string) => boolean {
  const events = m.changes.filter(c => c.kind === 'started' || c.kind === 'stopped').sort((a, b) => a.date.localeCompare(b.date));
  return day => {
    if (events.some(e => e.date === day)) return true;
    const before = events.filter(e => e.date < day);
    if (before.length) return before[before.length - 1].kind === 'started';
    if (events.length) return events[0].kind === 'stopped' && day >= m.createdDay;
    return m.isActive && day >= m.createdDay;
  };
}

/** The days with Apple Health filling in: a day's own sleep stands (its last card, as the sheet
    reads it); Apple's sleep only where it has none, marked as Apple's, and Apple's steps */
export function withAppleHealthDays(days: DrDay[], apple: ReadonlyMap<string, AppleHealthDay>): DrDay[] {
  const out = days.map(d => ({ ...d }));
  const lastFor = new Map(out.map(d => [d.date, d]));
  for (const day of apple.values()) {
    const card = lastFor.get(day.date);
    const filled = fillDay(day.date, card ? { sleepHours: card.sleepHours, steps: card.steps } : null, day);
    const fromApple = filled.fromAppleHealth.includes('sleepHours');
    if (!card) {
      if (filled.sleepHours === null && filled.steps === null) continue;
      const added: DrDay = { date: day.date };
      if (filled.sleepHours !== null) { added.sleepHours = filled.sleepHours; added.sleepFromAppleHealth = true; }
      if (filled.steps !== null) added.steps = filled.steps;
      out.push(added);
      lastFor.set(day.date, added);
      continue;
    }
    if (fromApple && filled.sleepHours !== null) { card.sleepHours = filled.sleepHours; card.sleepFromAppleHealth = true; }
    if (filled.steps !== null) card.steps = filled.steps;
  }
  return out;
}

/** The longest stretch one sheet covers (dayList stops there too) */
export const MAX_REPORT_DAYS = 1000;

export function buildDoctorReport(input: DrInput): DoctorReport {
  const end = input.to < input.today ? input.to : input.today;
  // A last visit years back: the most recent MAX_REPORT_DAYS, every part of the sheet over the same days
  const earliest = addDays(end, -(MAX_REPORT_DAYS - 1));
  const from = input.from < earliest ? earliest : input.from;
  const days = dayList(from, end);
  const inRange = (d: string) => d >= from && d <= end;
  const unit: 'day' | 'week' = days.length > 31 ? 'week' : 'day';
  const chunks: string[][] = [];
  for (let i = 0; i < days.length; i += unit === 'week' ? 7 : 1) chunks.push(days.slice(i, i + (unit === 'week' ? 7 : 1)));
  const columns = chunks.map(c => drDay(c[0]));

  const symptoms = input.symptoms.filter(s => inRange(s.day));
  const dayInfo = new Map(input.days.filter(d => inRange(d.date)).map(d => [d.date, d]));
  const loggedSet = new Set<string>([
    ...symptoms.map(s => s.day),
    ...(input.answeredDays ?? []).filter(inRange),
    ...[...dayInfo.values()].filter(d => (d.sleepHours && !d.sleepFromAppleHealth) || d.mood).map(d => d.date),
  ]);

  // Symptoms by name: days, average and worst severity
  const byName = new Map<string, { name: string; perDay: Map<string, number>; flareDays: Set<string> }>();
  for (const s of symptoms) {
    const k = norm(s.name);
    if (!k) continue;
    const cur = byName.get(k) ?? { name: s.name.trim(), perDay: new Map(), flareDays: new Set() };
    // 0 = logged that day with no severity given
    cur.perDay.set(s.day, Math.max(cur.perDay.get(s.day) ?? 0, s.severity ?? 0));
    if (s.flare) cur.flareDays.add(s.day);
    byName.set(k, cur);
  }
  const symptomRows: DrSymptomRow[] = [...byName.values()].map(v => {
    const rated = [...v.perDay.values()].filter(n => n > 0);
    const worst = rated.length ? Math.max(...rated) : null;
    const worstDay = worst === null ? null : [...v.perDay].filter(([, n]) => n === worst).map(([d]) => d).sort()[0];
    return {
      name: v.name, days: v.perDay.size, average: rated.length ? avg(rated) : null, worst, worstDay, flareDays: v.flareDays.size,
      cells: chunks.map(chunk => {
        if (!chunk.some(d => loggedSet.has(d))) return 'unlogged' as const;
        const w = Math.max(0, ...chunk.map(d => v.perDay.get(d) ?? 0));
        if (w > 0) return severityBand(w);
        return chunk.some(d => v.perDay.has(d)) ? 'unrated' as const : 'none' as const;
      }),
    };
  }).sort((a, b) => b.days - a.days || (b.worst ?? 0) - (a.worst ?? 0) || a.name.localeCompare(b.name));

  // Sleep
  const slept = [...dayInfo.values()].filter(d => typeof d.sleepHours === 'number' && d.sleepHours > 0);
  const nights = slept.map(d => d.sleepHours as number);
  const sleep = {
    nights: nights.length, average: nights.length ? avg(nights) : null, short: nights.filter(h => h < 6).length,
    fromAppleHealth: slept.filter(d => d.sleepFromAppleHealth).length,
  };
  const stepDays = [...dayInfo.values()].map(d => d.steps).filter((n): n is number => typeof n === 'number' && n > 0);
  const steps = stepDays.length ? { days: stepDays.length, average: avg(stepDays) } : null;

  // Medications: scheduled doses due, taken, skipped and missed; as-needed takes.
  // Without the dose records nothing here can be said, so they are left out
  const doses = input.dosesLoaded ? input.doses.filter(d => inRange(d.date)) : [];
  const medRows: DrMedRow[] = [];
  for (const m of input.medications) {
    const mine = doses.filter(d => d.medicationPostId === m.id);
    const changes = m.changes.filter(c => inRange(c.date)).sort((a, b) => a.date.localeCompare(b.date))
      .map(c => `${drDay(c.date)} · ${medChangeText(m.name, c)}`);
    const takes = mine.filter(d => d.asNeeded && d.status === 'taken');
    const scheduled = input.dosesLoaded && !m.asNeeded && !m.weekly;
    let adherence: DrMedRow['adherence'] = null;
    const perDay = new Map<string, { due: number; taken: number }>();
    if (scheduled) {
      const logs = new Map(mine.filter(d => !d.asNeeded).map(d => [`${d.date}|${d.scheduledTime.slice(0, 5)}`, d.status]));
      const taking = takingOn(m);
      const timesFor = timesOn(m);
      let due = 0, taken = 0, skipped = 0;
      for (const day of days) {
        if (!taking(day)) continue;
        const slot = { due: 0, taken: 0 };
        for (const t of timesFor(day)) {
          if (day === input.today && minutes(t) > input.nowMinutes) continue;
          slot.due++;
          const status = logs.get(`${day}|${t.slice(0, 5)}`);
          if (status === 'taken') slot.taken++;
          else if (status === 'skipped') skipped++;
        }
        due += slot.due; taken += slot.taken;
        perDay.set(day, slot);
      }
      if (due > 0) adherence = { due, taken, skipped, missed: due - taken - skipped, percent: Math.round((taken / due) * 100) };
    }
    if (!adherence && !takes.length && !changes.length) continue;
    const takeDays = new Set(takes.map(d => d.date));
    medRows.push({
      name: m.name, dosage: m.dosage, asNeeded: m.asNeeded, adherence,
      takes: takes.length, takeDays: takeDays.size, changes,
      cells: chunks.map(chunk => {
        if (m.asNeeded || !adherence) return chunk.some(d => takeDays.has(d)) ? 'all' : 'off';
        const slots = chunk.map(d => perDay.get(d)).filter((x): x is { due: number; taken: number } => !!x && x.due > 0);
        if (!slots.length) return 'off';
        const t = slots.reduce((a, x) => a + x.taken, 0);
        const due = slots.reduce((a, x) => a + x.due, 0);
        return t === due ? 'all' : t > 0 ? 'some' : 'none';
      }),
    });
  }

  const impacts = symptoms.filter(s => s.impact.trim())
    .map(s => ({ day: s.day, symptom: s.name, impact: s.impact.trim() }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const flares = symptoms.filter(s => s.flare)
    .map(s => ({ day: s.day, symptom: s.name, severity: s.severity, recovery: s.flareRecovery.trim(), helped: s.flareHelped.trim() }))
    .sort((a, b) => a.day.localeCompare(b.day));

  const changes = [
    ...input.changes.filter(c => inRange(c.date)),
    ...input.medications.flatMap(m => m.changes.filter(c => inRange(c.date)).map(c => ({ date: c.date, text: medChangeText(m.name, c) }))),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.text.localeCompare(b.text));

  // Plain findings: counts, never causes
  const findings: string[] = [];
  if (!input.dosesLoaded) findings.push('The dose records couldn’t be loaded, so doses taken and missed aren’t included.');
  for (const r of symptomRows.slice(0, 4)) {
    const logged = `${r.name} was logged on ${r.days} of ${days.length} ${plural(days.length, 'day', 'days')}`;
    findings.push(r.average === null || r.worst === null || r.worstDay === null
      ? `${logged}, with no severity given.`
      : `${logged}, usually ${severityBand(Math.round(r.average))} (worst ${r.worst}/10 on ${drDay(r.worstDay)}).`);
  }
  if (flares.length) findings.push(`${count(flares.length)} ${plural(flares.length, 'flare was', 'flares were')} recorded.`);
  const impactDays = new Set(impacts.map(i => i.day)).size;
  if (impactDays) findings.push(`Symptoms stopped something on ${impactDays} ${plural(impactDays, 'day', 'days')}.`);
  for (const m of medRows) {
    if (m.adherence && m.adherence.missed > 0) findings.push(`${count(m.adherence.missed)} ${plural(m.adherence.missed, 'dose', 'doses')} of ${m.name} ${plural(m.adherence.missed, 'was', 'were')} not marked taken (${m.adherence.percent}% taken).`);
    if (m.takes) findings.push(`${m.name} was taken as needed ${m.takes} ${plural(m.takes, 'time', 'times')} on ${m.takeDays} ${plural(m.takeDays, 'day', 'days')}.`);
  }
  if (sleep.average !== null) {
    const apple = sleep.fromAppleHealth === sleep.nights ? ' (from Apple Health)'
      : sleep.fromAppleHealth ? ` (${sleep.fromAppleHealth} of them from Apple Health)` : '';
    findings.push(`Sleep averaged ${one(sleep.average)} hours over ${sleep.nights} ${plural(sleep.nights, 'night', 'nights')}${sleep.short ? `, under 6 hours on ${sleep.short}` : ''}${apple}.`);
  }
  if (steps) findings.push(`Steps averaged ${Math.round(steps.average).toLocaleString('en-US')} a day over ${steps.days} ${plural(steps.days, 'day', 'days')} (from Apple Health).`);

  // The daily log, newest first
  const lines = new Map<string, { at: string; text: string }[]>();
  const add = (day: string, at: string, text: string) => { const l = lines.get(day) ?? []; l.push({ at, text }); lines.set(day, l); };
  for (const s of symptoms) {
    const bits = [s.severity ? `${s.name} ${s.severity}/10` : s.name];
    if (s.flare) bits.push('flare');
    if (s.impact.trim()) bits.push(`stopped: ${s.impact.trim()}`);
    if (s.notes.trim()) bits.push(s.notes.trim());
    add(s.day, s.time, `${s.time ? `${s.time} · ` : ''}${bits.join(' · ')}`);
  }
  const medName = new Map(input.medications.map(m => [m.id, m.name]));
  for (const d of doses) {
    if (d.status !== 'skipped' && !d.asNeeded) continue;
    const name = medName.get(d.medicationPostId) ?? 'Medication';
    const t = d.scheduledTime.slice(0, 5);
    add(d.date, t, d.asNeeded ? `${t} · Took ${name} (as needed)` : `${t} · Skipped ${name}`);
  }
  for (const c of changes) add(c.date, '', `Changed · ${c.text}`);
  for (const d of dayInfo.values()) {
    const bits: string[] = [];
    if (d.sleepHours) bits.push(`Slept ${one(d.sleepHours)} h${d.sleepFromAppleHealth ? ' (Apple Health)' : ''}`);
    if (d.period) bits.push('Period');
    if (bits.length) add(d.date, '', bits.join(' · '));
  }
  const log = [...lines].sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, l]) => ({ day, lines: l.sort((a, b) => a.at.localeCompare(b.at)).map(x => x.text) }));

  return {
    from, to: end, days, unit, columns, logged: days.filter(d => loggedSet.has(d)).length, symptomEntries: symptoms.length,
    findings, symptoms: symptomRows, sleep, steps, medications: medRows, impacts, flares, changes, log,
  };
}
