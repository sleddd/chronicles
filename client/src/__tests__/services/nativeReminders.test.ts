import { describe, it, expect } from 'vitest';
import { reminderSchedule, SCHEDULE_LIMIT, type ScheduleSources } from '../../services/nativeReminders.js';
import { routineLinkKey } from '../../utils/routines.js';

// Saturday 19 December 2026, 10:30 in the local time zone
const now = new Date(2026, 11, 19, 10, 30);
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes).toISOString();

const none: ScheduleSources = {
  medications: [], isDoseTaken: () => false,
  routines: [], isSessionDone: () => false,
  events: [], bills: [], tasks: [],
};

describe('reminderSchedule', () => {
  it('puts each dose at its times over the next 7 days, skipping past and ticked ones', () => {
    const schedule = reminderSchedule({
      ...none,
      medications: [{ id: 4, name: 'Vitamin D', dosage: '1,000 IU', times: ['08:00', '20:00'] }],
      isDoseTaken: (id, date, time) => id === 4 && date === '2026-12-19' && time === '20:00',
    }, now);
    // Today 08:00 is past and 20:00 is ticked; then two a day for the next 7 days, and day 8 until 10:30
    expect(schedule[0]).toEqual({ id: 'med-4-2026-12-20-08:00', title: 'Vitamin D', body: '1,000 IU · Dose at 8:00 AM', fireAt: at(20, 8) });
    expect(schedule.map(item => item.id)).not.toContain('med-4-2026-12-19-20:00');
    expect(schedule.map(item => item.id)).toContain('med-4-2026-12-26-08:00');
    expect(schedule.map(item => item.id)).not.toContain('med-4-2026-12-26-20:00');
    expect(schedule).toHaveLength(13);
  });

  it('puts exercise sessions on their routine’s days, skipping done ones', () => {
    const doneKey = routineLinkKey(9, '2026-12-21', '07:00');
    const schedule = reminderSchedule({
      ...none,
      // Mondays and Wednesdays
      routines: [{ id: 9, name: 'Morning yoga', minutes: 30, days: [1, 3], times: ['7:00'] }],
      isSessionDone: key => key === doneKey,
    }, now);
    expect(schedule).toEqual([
      { id: `exercise-${routineLinkKey(9, '2026-12-23', '07:00')}`, title: 'Morning yoga', body: '30 min · Exercise at 7:00 AM', fireAt: at(23, 7) },
    ]);
  });

  it('brings meetings up 15 minutes before, repeats included, and all-day events in the morning', () => {
    const schedule = reminderSchedule({
      ...none,
      events: [
        { id: 1, name: 'Standup', kind: 'meeting', startDate: '2026-12-01', rule: { repeat: 'daily', every: 1, days: [], until: '2026-12-21' }, time: '11:00', location: 'Room 4' },
        // Already less than 15 minutes away: the bell has it; no notification
        { id: 3, name: 'Call', kind: 'meeting', startDate: '2026-12-19', rule: null, time: '10:40', location: '' },
        { id: 2, name: 'Holiday market', kind: 'event', startDate: '2026-12-22', rule: null, time: null, location: '' },
      ],
    }, now);
    expect(schedule).toEqual([
      { id: 'meeting-1-2026-12-19-11:00', title: 'Standup', body: 'Meeting at 11:00 AM · Room 4', fireAt: at(19, 10, 45) },
      { id: 'meeting-1-2026-12-20-11:00', title: 'Standup', body: 'Meeting at 11:00 AM · Room 4', fireAt: at(20, 10, 45) },
      { id: 'meeting-1-2026-12-21-11:00', title: 'Standup', body: 'Meeting at 11:00 AM · Room 4', fireAt: at(21, 10, 45) },
      { id: 'event-2-2026-12-22', title: 'Holiday market', body: 'Event today', fireAt: at(22, 9) },
    ]);
  });

  it('brings bills and tasks up on the morning of the day they are due', () => {
    const schedule = reminderSchedule({
      ...none,
      bills: [
        { id: 'b1', name: 'Rent', due: '2026-12-24', amount: '$1,200.00' },
        { id: 'b2', name: 'Phone', due: '2026-12-10', amount: '$40.00' },
      ],
      tasks: [
        { id: 7, name: 'Call the dentist', deadline: '2026-12-21' },
        { id: 8, name: 'File taxes', deadline: '2027-04-15' },
        // Due today: its morning has passed
        { id: 9, name: 'Water plants', deadline: '2026-12-19' },
      ],
    }, now);
    expect(schedule).toEqual([
      { id: 'task-7-2026-12-21', title: 'Call the dentist', body: 'Due today', fireAt: at(21, 9) },
      { id: 'bill-b1-2026-12-24', title: 'Rent', body: '$1,200.00 · Due today', fireAt: at(24, 9) },
    ]);
  });

  it('keeps at most 60, the soonest', () => {
    const times = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
    const schedule = reminderSchedule({ ...none, medications: [{ id: 1, name: 'Hourly', dosage: '', times }] }, now);
    expect(schedule).toHaveLength(SCHEDULE_LIMIT);
    expect(schedule[0].fireAt).toBe(at(19, 11));
    const fireTimes = schedule.map(item => item.fireAt);
    expect([...fireTimes].sort()).toEqual(fireTimes);
  });

  it('ignores times that are not times of day', () => {
    const schedule = reminderSchedule({ ...none, medications: [{ id: 1, name: 'Odd', dosage: '', times: ['morning', '25:00', ''] }] }, now);
    expect(schedule).toEqual([]);
  });
});
