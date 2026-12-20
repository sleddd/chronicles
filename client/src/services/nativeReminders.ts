/*
 * Reminders as local notifications inside Smith. The bell (utils/dueReminders.ts)
 * works out what is due today; this works out the same kinds of reminder for the
 * next 7 days, as a schedule Smith turns into local notifications, so they arrive
 * with the app closed. Each sync replaces Smith's whole set (`reminders.replaceAll`).
 *
 * - medication doses at each of their times, unless already ticked;
 * - exercise sessions at each of their routine's times on its days, unless done;
 * - meetings and events 15 minutes before they start (all-day ones the morning of the day);
 * - bills on the morning of the day they are due, while unpaid;
 * - tasks on the morning of the day they are due, while not done.
 * At most 60 (iOS keeps 64 waiting), soonest first.
 *
 * Titles and bodies are what the person wrote: they stay on the device, and Smith
 * hides notification previews while the phone is locked. Pure: the data comes in,
 * the schedule goes out (hooks/useNativeReminderSync.ts does the gathering and sending).
 */
import { occurrencesBetween, type RepeatRule } from '../utils/recurrence.js';
import { routineLinkKey } from '../utils/routines.js';
import { clockLabel, EVENT_LEAD_MIN } from '../utils/dueReminders.js';
import type { NativeReminder } from './nativeFeatures.js';

export const SCHEDULE_DAYS = 7;
export const SCHEDULE_LIMIT = 60;
/** When a bill or task due on a day is brought up: the morning of that day */
export const MORNING_TIME = '09:00';

export interface ScheduleMedication { id: number; name: string; dosage: string; times: string[] }
export interface ScheduleRoutine { id: number; name: string; minutes: number; /** 0 = Sunday; none = every day */ days: number[]; times: string[] }
export interface ScheduleEvent {
  id: number;
  name: string;
  kind: 'event' | 'meeting';
  /** YYYY-MM-DD */
  startDate: string;
  rule: RepeatRule | null;
  /** HH:MM, or null for all day */
  time: string | null;
  location: string;
}
export interface ScheduleBill { id: string; name: string; /** The next unpaid due date, YYYY-MM-DD */ due: string; /** "$42.00" or "$10.00 left" */ amount: string }
export interface ScheduleTask { id: number; name: string; /** YYYY-MM-DD */ deadline: string }

export interface ScheduleSources {
  medications: ScheduleMedication[];
  /** Was this dose ticked? (Only today's ticks are known; a later day's never are yet) */
  isDoseTaken: (medicationId: number, date: string, time: string) => boolean;
  routines: ScheduleRoutine[];
  /** Was this session done? Keyed like the routine checklist (routineLinkKey) */
  isSessionDone: (slotKey: string) => boolean;
  events: ScheduleEvent[];
  bills: ScheduleBill[];
  tasks: ScheduleTask[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** "8:00" → "08:00"; anything that isn't a time of day → null */
const normalTime = (value: string): string | null => {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? `${pad(hours)}:${pad(minutes)}` : null;
};
/** The local moment for a day and a time of day */
const localMoment = (date: string, time: string): Date => {
  const [year, month, day] = date.split('-').map(Number);
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(year, month - 1, day, hours, minutes);
};
const join = (...parts: string[]) => parts.map(part => part.trim()).filter(Boolean).join(' · ');

/** The next `days` days from `now`'s day (today first), as YYYY-MM-DD. */
export function scheduleDates(now: Date, days = SCHEDULE_DAYS): string[] {
  return Array.from({ length: days + 1 }, (_, offset) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)));
}

/** The notifications for the next `days` days, soonest first, at most `limit`. */
export function reminderSchedule(sources: ScheduleSources, now: Date, { days = SCHEDULE_DAYS, limit = SCHEDULE_LIMIT } = {}): NativeReminder[] {
  const dates = scheduleDates(now, days);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  const windowEnd = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const items: { reminder: NativeReminder; at: Date }[] = [];
  const add = (id: string, at: Date, title: string, body: string) => {
    if (at <= now || at > windowEnd) return;
    items.push({ at, reminder: { id, title: title.trim() || 'Reminder', ...(body ? { body } : {}), fireAt: at.toISOString() } });
  };

  for (const medication of sources.medications) {
    const times = [...new Set(medication.times.map(normalTime).filter((time): time is string => time !== null))];
    for (const date of dates) {
      for (const time of times) {
        if (sources.isDoseTaken(medication.id, date, time)) continue;
        add(`med-${medication.id}-${date}-${time}`, localMoment(date, time), medication.name, join(medication.dosage, `Dose at ${clockLabel(time)}`));
      }
    }
  }

  for (const routine of sources.routines) {
    const times = [...new Set(routine.times.map(normalTime).filter((time): time is string => time !== null))];
    for (const date of dates) {
      if (routine.days.length > 0 && !routine.days.includes(localMoment(date, '12:00').getDay())) continue;
      for (const time of times) {
        const slotKey = routineLinkKey(routine.id, date, time);
        if (sources.isSessionDone(slotKey)) continue;
        add(`exercise-${slotKey}`, localMoment(date, time), routine.name, join(routine.minutes > 0 ? `${routine.minutes} min` : '', `Exercise at ${clockLabel(time)}`));
      }
    }
  }

  for (const event of sources.events) {
    const label = event.kind === 'meeting' ? 'Meeting' : 'Event';
    const time = event.time === null ? null : normalTime(event.time);
    for (const date of occurrencesBetween(event.startDate, event.rule, firstDate, lastDate)) {
      if (time === null) {
        add(`${event.kind}-${event.id}-${date}`, localMoment(date, MORNING_TIME), event.name, join(`${label} today`, event.location));
        continue;
      }
      const startsAt = localMoment(date, time);
      add(`${event.kind}-${event.id}-${date}-${time}`, new Date(startsAt.getTime() - EVENT_LEAD_MIN * 60_000), event.name, join(`${label} at ${clockLabel(time)}`, event.location));
    }
  }

  for (const bill of sources.bills) {
    if (bill.due < firstDate || bill.due > lastDate) continue;
    add(`bill-${bill.id}-${bill.due}`, localMoment(bill.due, MORNING_TIME), bill.name, join(bill.amount, 'Due today'));
  }

  for (const task of sources.tasks) {
    if (task.deadline < firstDate || task.deadline > lastDate) continue;
    add(`task-${task.id}-${task.deadline}`, localMoment(task.deadline, MORNING_TIME), task.name, 'Due today');
  }

  return items
    .sort((first, second) => first.at.getTime() - second.at.getTime() || first.reminder.id.localeCompare(second.reminder.id))
    .slice(0, limit)
    .map(item => item.reminder);
}
