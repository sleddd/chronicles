import { useEffect, useMemo, useRef, useState } from 'react';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useTodayDoses } from './useTodayDoses.js';
import { useFinance } from './useFinance.js';
import { stripHtml, builtinEntryName } from '../utils/stripHtml.js';
import { repeatRuleOf } from '../utils/recurrence.js';
import { activeRoutines, doneItemsOf, scheduleTopicIds } from '../utils/routines.js';
import { billCounts, formatCents, leftToPay, nextUnpaidDue, paidToward } from '../utils/finance.js';
import { toDateStr } from '../utils/dateUtils.js';
import { onAppForeground, REMINDER_PERMISSION_EVENT, remindersAvailable, replaceAllReminders } from '../services/nativeFeatures.js';
import { reminderSchedule, type ScheduleEvent, type ScheduleMedication, type ScheduleTask } from '../services/nativeReminders.js';

/** How long the data must sit still before the schedule goes to Smith */
export const REMINDER_SYNC_DEBOUNCE_MS = 2000;
/** The schedule is worked out again this often while the app is open (past items drop off) */
const REFRESH_EVERY_MS = 15 * 60 * 1000;

const fieldsOf = (metadata: unknown) => ((metadata as Record<string, unknown> | undefined)?._customFields ?? {}) as Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * Keeps Smith's local notifications in step with the journal (services/nativeReminders.ts):
 * the schedule is sent when what it is made from changes (after a short pause, so a run
 * of saves sends once) and whenever Smith comes back to the front. Inside Smith only,
 * with the journal open; the caller (App.tsx) mounts it only then.
 */
export function useNativeReminderSync(): void {
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const featureFlags = useEntriesStore(s => s.featureFlags);
  const medicationsOn = featureFlags.medicationEnabled !== false;
  const exerciseOn = featureFlags.exerciseEnabled !== false;
  const financeOn = featureFlags.financeEnabled === true;
  const doses = useTodayDoses(medicationsOn);
  const bills = useFinance('bills', { enabled: financeOn });
  const [now, setNow] = useState(() => new Date());
  // A foreground re-sends even an unchanged schedule (Smith may have been reinstalled or lost it)
  const [foregroundCount, setForegroundCount] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), REFRESH_EVERY_MS);
    const sendAgain = () => { setNow(new Date()); setForegroundCount(count => count + 1); };
    const stopListening = onAppForeground(sendAgain);
    // Notifications just allowed in Settings: the schedule goes at once, not at the next change
    window.addEventListener(REMINDER_PERMISSION_EVENT, sendAgain);
    return () => { clearInterval(timer); stopListening(); window.removeEventListener(REMINDER_PERMISSION_EVENT, sendAgain); };
  }, []);

  const today = toDateStr(now);
  const schedule = useMemo(() => {
    const topicIds = (...names: string[]) => new Set(allTopics.filter(topic => names.includes(topic.name.trim().toLowerCase())).map(topic => topic.id));
    const medicationTopic = topicIds('medication');
    const eventTopics = topicIds('event', 'events');
    const meetingTopics = topicIds('meeting', 'meetings');
    const taskTopics = topicIds('task', 'tasks');
    const medications: ScheduleMedication[] = [];
    const events: ScheduleEvent[] = [];
    const tasks: ScheduleTask[] = [];
    const sessionsByLink = new Map<string, Record<string, unknown>>();
    for (const entry of entries) {
      const metadata = (entry.metadata ?? {}) as Record<string, unknown>;
      const topicId = metadata._taxonomyId as number;
      const fields = fieldsOf(metadata);
      if (typeof metadata._routineLink === 'string') sessionsByLink.set(metadata._routineLink, fields);
      const name = () => (builtinEntryName(fields) || stripHtml(entry.content).trim()).slice(0, 80) || 'Untitled';
      if (medicationsOn && medicationTopic.has(topicId)) {
        if (fields.isActive === false || !Array.isArray(fields.scheduleTimes)) continue;
        medications.push({
          id: entry.id,
          name: text(fields.medicationName) || stripHtml(entry.content).slice(0, 120) || 'Medication',
          dosage: text(fields.dosage),
          times: (fields.scheduleTimes as unknown[]).filter((time): time is string => typeof time === 'string'),
        });
      } else if (eventTopics.has(topicId) || meetingTopics.has(topicId)) {
        events.push({
          id: entry.id,
          name: name(),
          kind: meetingTopics.has(topicId) ? 'meeting' : 'event',
          startDate: text(fields.startDate),
          rule: repeatRuleOf(fields),
          time: fields.allDay ? null : text(fields.startTime) || null,
          location: text(fields.location),
        });
      } else if (taskTopics.has(topicId) && !fields.isCompleted && text(fields.deadline)) {
        tasks.push({ id: entry.id, name: name(), deadline: text(fields.deadline) });
      }
    }
    const routines = exerciseOn ? activeRoutines(entries, scheduleTopicIds(allTopics), stripHtml) : [];
    const routineById = new Map(routines.map(routine => [routine.id, routine]));
    const unpaidBills = (financeOn ? bills.records : []).filter(billCounts).flatMap(bill => {
      const due = nextUnpaidDue(bill, today);
      return due ? [{ id: bill.id, name: bill.name, due, amount: paidToward(bill, due) > 0 ? `${formatCents(leftToPay(bill, due))} left` : formatCents(bill.amountCents) }] : [];
    });
    return reminderSchedule({
      medications,
      isDoseTaken: (medicationId, date, time) => date === today && doses.loaded
        && doses.isTaken({ medicationPostId: medicationId, medicationName: '', dosage: '', time }),
      routines: routines.map(routine => ({ id: routine.id, name: routine.name, minutes: routine.minutes, days: routine.days, times: routine.times })),
      isSessionDone: slotKey => {
        const fields = sessionsByLink.get(slotKey);
        const routine = routineById.get(Number(slotKey.split('|')[0]));
        if (!fields || !routine) return false;
        return routine.items.length === 0 || doneItemsOf(routine, fields).length >= routine.items.length;
      },
      events,
      bills: unpaidBills,
      tasks,
    }, now);
  }, [entries, allTopics, medicationsOn, exerciseOn, financeOn, bills.records, doses.loaded, doses.isTaken, today, now]);

  // Sent after the data has been still for a moment, and only when the schedule changed
  // (or Smith came back to the front)
  const scheduleKey = JSON.stringify(schedule);
  const lastSentRef = useRef<{ key: string; foregroundCount: number } | null>(null);
  useEffect(() => {
    if (!remindersAvailable()) return;
    const last = lastSentRef.current;
    if (last && last.key === scheduleKey && last.foregroundCount === foregroundCount) return;
    const timer = setTimeout(() => {
      lastSentRef.current = { key: scheduleKey, foregroundCount };
      void replaceAllReminders(JSON.parse(scheduleKey)).catch(() => {
        // Not sent: the next change or foreground tries again
        lastSentRef.current = null;
      });
    }, REMINDER_SYNC_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [scheduleKey, foregroundCount]);
}
