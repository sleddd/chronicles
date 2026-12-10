/* The report to take to a doctor (Health → Reports → Report for your doctor).
   Pure: everything is worked out in the browser from decrypted entries and
   dose records, and nothing is sent anywhere — it is shown and printed.

   What it says is what was recorded, never a cause: counts of days, average
   and worst severity, doses taken, skipped and missed, what changed, and the
   daily log. A day with nothing logged is said to be unknown, not symptom-free. */

import { dayList, severityBand, type SeverityBand } from './healthReport.js';
import type { MedChange } from './healthChanges.js';

export interface DrSymptom {
  entryId: number;
  name: string;
  severity: number;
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
  /** Daily times ("08:00") — none, or an as-needed / weekly one, has no adherence */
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
}

export interface DrSymptomRow {
  name: string;
  days: number;
  average: number;
  worst: number;
  worstDay: string;
  flareDays: number;
  /** One cell per day (or week, past 31 days) */
  cells: (SeverityBand | 'none' | 'unlogged')[];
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
  days: string[];
  /** The squares' unit: a day, or a week past 31 days */
  unit: 'day' | 'week';
  columns: string[];
  logged: number;
  symptomEntries: number;
  findings: string[];
  symptoms: DrSymptomRow[];
  sleep: { nights: number; average: number | null; short: number };
  medications: DrMedRow[];
  impacts: { day: string; symptom: string; impact: string }[];
  flares: { day: string; symptom: string; severity: number; recovery: string; helped: string }[];
  changes: { date: string; text: string }[];
  log: { day: string; lines: string[] }[];
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const plural = (n: number, a: string, b: string) => (n === 1 ? a : b);
const one = (x: number) => (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, '');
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

/** The days a medication was due: from when it started (or was written) until it stopped */
function dueSpan(m: DrMedication, from: string, to: string): [string, string] | null {
  const started = m.changes.filter(c => c.kind === 'started').map(c => c.date).sort().pop();
  const stopped = m.changes.filter(c => c.kind === 'stopped').map(c => c.date).sort().pop();
  const start = [from, started ?? m.createdDay].sort()[1];
  let end = to;
  if (stopped && (!started || stopped >= started)) end = stopped < end ? stopped : end;
  else if (!m.isActive) return null; // off now with no record of when it stopped: nothing to call missed
  return start <= end ? [start, end] : null;
}

export function buildDoctorReport(input: DrInput): DoctorReport {
  const end = input.to < input.today ? input.to : input.today;
  const days = dayList(input.from, end);
  const inRange = (d: string) => d >= input.from && d <= end;
  const unit: 'day' | 'week' = days.length > 31 ? 'week' : 'day';
  const chunks: string[][] = [];
  for (let i = 0; i < days.length; i += unit === 'week' ? 7 : 1) chunks.push(days.slice(i, i + (unit === 'week' ? 7 : 1)));
  const columns = chunks.map(c => drDay(c[0]));

  const symptoms = input.symptoms.filter(s => inRange(s.day));
  const dayInfo = new Map(input.days.filter(d => inRange(d.date)).map(d => [d.date, d]));
  const loggedSet = new Set<string>([...symptoms.map(s => s.day), ...[...dayInfo.values()].filter(d => d.sleepHours || d.mood).map(d => d.date)]);

  // Symptoms by name: days, average and worst severity
  const byName = new Map<string, { name: string; perDay: Map<string, number>; flareDays: Set<string> }>();
  for (const s of symptoms) {
    const k = norm(s.name);
    if (!k) continue;
    const cur = byName.get(k) ?? { name: s.name.trim(), perDay: new Map(), flareDays: new Set() };
    cur.perDay.set(s.day, Math.max(cur.perDay.get(s.day) ?? 0, s.severity || 5));
    if (s.flare) cur.flareDays.add(s.day);
    byName.set(k, cur);
  }
  const symptomRows: DrSymptomRow[] = [...byName.values()].map(v => {
    const sevs = [...v.perDay.values()];
    const worst = Math.max(...sevs);
    const worstDay = [...v.perDay].filter(([, n]) => n === worst).map(([d]) => d).sort()[0];
    return {
      name: v.name, days: v.perDay.size, average: avg(sevs), worst, worstDay, flareDays: v.flareDays.size,
      cells: chunks.map(chunk => {
        if (!chunk.some(d => loggedSet.has(d))) return 'unlogged' as const;
        const w = Math.max(0, ...chunk.map(d => v.perDay.get(d) ?? 0));
        return w > 0 ? severityBand(w) : 'none' as const;
      }),
    };
  }).sort((a, b) => b.days - a.days || b.worst - a.worst || a.name.localeCompare(b.name));

  // Sleep
  const nights = [...dayInfo.values()].map(d => d.sleepHours).filter((h): h is number => typeof h === 'number' && h > 0);
  const sleep = { nights: nights.length, average: nights.length ? avg(nights) : null, short: nights.filter(h => h < 6).length };

  // Medications: scheduled doses due, taken, skipped and missed; as-needed takes
  const doses = input.doses.filter(d => inRange(d.date));
  const medRows: DrMedRow[] = [];
  for (const m of input.medications) {
    const mine = doses.filter(d => d.medicationPostId === m.id);
    const changes = m.changes.filter(c => inRange(c.date)).sort((a, b) => a.date.localeCompare(b.date))
      .map(c => `${drDay(c.date)} · ${medChangeText(m.name, c)}`);
    const takes = mine.filter(d => d.asNeeded && d.status === 'taken');
    const scheduled = !m.asNeeded && !m.weekly && m.times.length > 0;
    const span = scheduled ? dueSpan(m, input.from, end) : null;
    let adherence: DrMedRow['adherence'] = null;
    const perDay = new Map<string, { due: number; taken: number }>();
    if (span) {
      const logs = new Map(mine.filter(d => !d.asNeeded).map(d => [`${d.date}|${d.scheduledTime.slice(0, 5)}`, d.status]));
      let due = 0, taken = 0, skipped = 0;
      for (const day of dayList(span[0], span[1])) {
        const slot = { due: 0, taken: 0 };
        for (const t of m.times) {
          if (day === input.today && minutes(t) > input.nowMinutes) continue;
          slot.due++;
          const st = logs.get(`${day}|${t.slice(0, 5)}`);
          if (st === 'taken') slot.taken++;
          else if (st === 'skipped') skipped++;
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
  for (const r of symptomRows.slice(0, 4)) {
    findings.push(`${r.name} was logged on ${r.days} of ${days.length} ${plural(days.length, 'day', 'days')}, usually ${severityBand(Math.round(r.average))} (worst ${r.worst}/10 on ${drDay(r.worstDay)}).`);
  }
  if (flares.length) findings.push(`${count(flares.length)} ${plural(flares.length, 'flare was', 'flares were')} recorded.`);
  if (impacts.length) findings.push(`Symptoms stopped something on ${new Set(impacts.map(i => i.day)).size} ${plural(new Set(impacts.map(i => i.day)).size, 'day', 'days')}.`);
  for (const m of medRows) {
    if (m.adherence && m.adherence.missed > 0) findings.push(`${count(m.adherence.missed)} ${plural(m.adherence.missed, 'dose', 'doses')} of ${m.name} ${plural(m.adherence.missed, 'was', 'were')} not marked taken (${m.adherence.percent}% taken).`);
    if (m.takes) findings.push(`${m.name} was taken as needed ${m.takes} ${plural(m.takes, 'time', 'times')} on ${m.takeDays} ${plural(m.takeDays, 'day', 'days')}.`);
  }
  if (sleep.average !== null) findings.push(`Sleep averaged ${one(sleep.average)} hours over ${sleep.nights} ${plural(sleep.nights, 'night', 'nights')}${sleep.short ? `, under 6 hours on ${sleep.short}` : ''}.`);

  // The daily log, newest first
  const lines = new Map<string, { at: string; text: string }[]>();
  const add = (day: string, at: string, text: string) => { const l = lines.get(day) ?? []; l.push({ at, text }); lines.set(day, l); };
  for (const s of symptoms) {
    const bits = [`${s.name} ${s.severity}/10`];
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
    if (d.sleepHours) bits.push(`Slept ${one(d.sleepHours)} h`);
    if (d.period) bits.push('Period');
    if (bits.length) add(d.date, '', bits.join(' · '));
  }
  const log = [...lines].sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, l]) => ({ day, lines: l.sort((a, b) => a.at.localeCompare(b.at)).map(x => x.text) }));

  return {
    days, unit, columns, logged: days.filter(d => loggedSet.has(d)).length, symptomEntries: symptoms.length,
    findings, symptoms: symptomRows, sleep, medications: medRows, impacts, flares, changes, log,
  };
}
