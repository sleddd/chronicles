import { describe, it, expect } from 'vitest';
import {
  appleHealthDays, fillDay, readAppleHealthDay, sleepHoursOf, summarizeAppleHealth, theirsFirst, waterGlassesOf,
  withAppleWorkouts, minutesText, clockText, waterText,
} from '@/utils/appleHealthDays';
import { inventoryDays } from '@/utils/dailyInventory';
import { buildDoctorReport, withAppleHealthDays, type DrInput } from '@/utils/doctorReport';
import { metricTiles, symptomDays } from '@/utils/healthReport';
import { dashboardStats } from '@/utils/dashboardStats';

const record = (id: number, fields: Record<string, unknown>) =>
  ({ id, metadata: { _widgetType: 'apple-health-day', _taxonomyId: 7, _customFields: fields } });

describe('reading Apple Health day records', () => {
  it('reads the current format', () => {
    const day = readAppleHealthDay(record(1, {
      date: '2026-12-18', steps: 8412, sleepMinutes: 440, sleepHours: 7.5, bedTime: '23:05', wakeTime: '06:45',
      waterMl: 1500, waterGlasses: 6, activeEnergyKcal: 420,
      workouts: [{ kind: 'running', minutes: 30, kcal: 280, start: '07:10' }, { kind: 'other', name: 'Pilates', minutes: 0 }],
      doses: [{ name: 'Vitamin D', status: 'taken', time: '08:05' }, { name: 'Bad', status: 'maybe' }],
      appleHealth: { 'Resting heart rate': '58 bpm' },
    }));
    expect(day).toEqual({
      entryId: 1, date: '2026-12-18', steps: 8412, sleepMinutes: 440, bedTime: '23:05', wakeTime: '06:45',
      waterMl: 1500, activeEnergyKcal: 420,
      workouts: [{ kind: 'running', minutes: 30, kcal: 280, start: '07:10' }],
      doses: [{ name: 'Vitamin D', status: 'taken', time: '08:05' }],
      metrics: { 'Resting heart rate': '58 bpm' },
    });
  });

  it('reads the records Smith wrote before (sleep hours, glasses, steps)', () => {
    const day = readAppleHealthDay(record(2, { date: '2026-12-01', sleepHours: 7.5, waterGlasses: 4, steps: 5000 }))!;
    expect(day.sleepMinutes).toBe(450);
    expect(day.waterMl).toBe(Math.round(4 * 236.588));
    expect(day.steps).toBe(5000);
    expect(waterGlassesOf(day)).toBe(4);
    expect(sleepHoursOf(day)).toBe(7.5);
  });

  it('ignores anything that is not a day record', () => {
    expect(readAppleHealthDay({ id: 3, metadata: { _widgetType: 'wellness-checkin', _customFields: { date: '2026-12-01', sleepHours: 8 } } })).toBeNull();
    expect(readAppleHealthDay(record(4, { date: 'yesterday', steps: 10 }))).toBeNull();
  });

  it('reads a day written twice as one: the oldest record, the other filling in', () => {
    const days = appleHealthDays([record(9, { date: '2026-12-02', steps: 900, waterMl: 500 }), record(5, { date: '2026-12-02', steps: 100 })]);
    expect(days.size).toBe(1);
    expect(days.get('2026-12-02')).toMatchObject({ entryId: 5, steps: 100, waterMl: 500 });
  });
});

describe('the merge rule: theirs first, Apple fills in', () => {
  it('keeps their value and fills only an empty one', () => {
    expect(theirsFirst(6, 8)).toEqual({ value: 6, fromAppleHealth: false });
    expect(theirsFirst(0, 8)).toEqual({ value: 8, fromAppleHealth: true });
    expect(theirsFirst(null, null)).toEqual({ value: null, fromAppleHealth: false });
  });

  it('fills a day from Apple only where their card is empty, and says which', () => {
    const apple = readAppleHealthDay(record(1, { date: '2026-12-03', sleepMinutes: 420, waterMl: 2000, steps: 7000 }))!;
    expect(fillDay('2026-12-03', { sleepHours: 6, waterGlasses: 0 }, apple)).toEqual({
      date: '2026-12-03', sleepHours: 6, waterGlasses: 8, steps: 7000, fromAppleHealth: ['waterGlasses', 'steps'],
    });
    expect(fillDay('2026-12-03', null, null)).toEqual({ date: '2026-12-03', sleepHours: null, waterGlasses: null, steps: null, fromAppleHealth: [] });
  });

  it('adds Apple workouts only on days they logged no exercise', () => {
    const apple = appleHealthDays([
      record(1, { date: '2026-12-04', workouts: [{ kind: 'running', minutes: 30 }] }),
      record(2, { date: '2026-12-05', workouts: [{ kind: 'walking', minutes: 40 }] }),
    ]);
    const sessions = withAppleWorkouts([{ day: '2026-12-04', minutes: 20 }], apple, (day, w) => ({ day, minutes: w.minutes }));
    expect(sessions).toEqual([{ day: '2026-12-04', minutes: 20 }, { day: '2026-12-05', minutes: 40, fromAppleHealth: true }]);
  });

  it('fills the daily inventory without making an Apple-only day a logged one', () => {
    const days = inventoryDays(
      [{ date: '2026-10-05', moodScore: 4, sleepHours: 6 }, { date: '2026-10-06', moodScore: 3 }],
      [], [{ day: '2026-10-06', minutes: 20 }],
      { from: '2026-10-01', to: '2026-10-31' },
      [
        { date: '2026-10-05', sleepHours: 8, waterGlasses: 5, exerciseMinutes: 30 },
        { date: '2026-10-06', sleepHours: 7, exerciseMinutes: 45 },
        { date: '2026-10-07', sleepHours: 7.5, waterGlasses: 3 },
      ],
    );
    const [fifth, sixth, seventh] = days;
    // Their sleep stands; Apple's water and workout fill in, counted on a day they logged
    expect(fifth.answers).toMatchObject({ sleep: 6, water: 5, exercised: true, exerciseMinutes: 30 });
    expect(fifth.scores).toMatchObject({ sleep: 75, water: 63, exercised: 100, exerciseMinutes: 100 });
    expect(fifth.appleHealth).toEqual(['water', 'exercised', 'exerciseMinutes']);
    // Their own exercise stands
    expect(sixth.answers).toMatchObject({ sleep: 7, exerciseMinutes: 20 });
    expect(sixth.appleHealth).toEqual(['sleep']);
    // Apple alone: shown, but not a logged day
    expect(seventh.answers).toEqual({ sleep: 7.5, water: 3 });
    expect(seventh.scores).toEqual({});
    expect(seventh.score).toBeNull();
  });

  it('fills the doctor report without counting Apple-only days as logged, and labels it', () => {
    const apple = appleHealthDays([
      record(1, { date: '2026-10-02', sleepMinutes: 480, steps: 9000 }),
      record(2, { date: '2026-10-03', sleepMinutes: 300, steps: 3000 }),
    ]);
    const days = withAppleHealthDays([{ date: '2026-10-03', sleepHours: 6, mood: 3 }], apple);
    expect(days).toEqual([
      { date: '2026-10-03', sleepHours: 6, mood: 3, steps: 3000 },
      { date: '2026-10-02', sleepHours: 8, sleepFromAppleHealth: true, steps: 9000 },
    ]);
    const input: DrInput = {
      from: '2026-10-01', to: '2026-10-07', today: '2026-10-20', nowMinutes: 0,
      symptoms: [], medications: [], doses: [], days, changes: [], dosesLoaded: true,
    };
    const report = buildDoctorReport(input);
    expect(report.logged).toBe(1);
    expect(report.sleep).toEqual({ nights: 2, average: 7, short: 0, fromAppleHealth: 1 });
    expect(report.steps).toEqual({ days: 2, average: 6000 });
    expect(report.findings).toContain('Sleep averaged 7 hours over 2 nights (1 of them from Apple Health).');
    expect(report.findings).toContain('Steps averaged 6,000 a day over 2 days (from Apple Health).');
    expect(report.log.find(l => l.day === '2026-10-02')?.lines).toEqual(['Slept 8 h (Apple Health)']);
  });

  it('leaves the doctor report as it was without Apple Health', () => {
    const report = buildDoctorReport({
      from: '2026-10-01', to: '2026-10-07', today: '2026-10-20', nowMinutes: 0,
      symptoms: [], medications: [], doses: [], days: withAppleHealthDays([{ date: '2026-10-02', sleepHours: 5 }], new Map()),
      changes: [], dosesLoaded: true,
    });
    expect(report.steps).toBeNull();
    expect(report.findings).toEqual(['Sleep averaged 5 hours over 1 night, under 6 hours on 1.']);
  });
});

describe('a range summed up', () => {
  it('averages steps and energy, counts workouts, and is empty without figures', () => {
    const apple = appleHealthDays([
      record(1, { date: '2026-12-17', steps: 6000, activeEnergyKcal: 300 }),
      record(2, { date: '2026-12-18', steps: 10000, workouts: [{ kind: 'running', minutes: 30 }, { kind: 'yoga', minutes: 20 }] }),
      record(3, { date: '2026-11-01', steps: 1000 }),
    ]);
    const s = summarizeAppleHealth(apple, { from: '2026-12-01', to: '2026-12-18' }, '2026-12-18');
    expect(s.steps).toEqual({ days: 2, average: 8000, today: 10000, week: 8000 });
    expect(s.activeEnergyKcal).toEqual({ days: 1, average: 300, today: null, week: 300 });
    expect(s.workouts).toEqual({ count: 2, minutes: 50, days: 1 });
    expect(summarizeAppleHealth(new Map(), { from: '2026-12-01', to: '2026-12-18' }, '2026-12-18'))
      .toEqual({ steps: null, activeEnergyKcal: null, workouts: null });
  });

  it('writes figures plainly', () => {
    expect(minutesText(440)).toBe('7 h 20 min');
    expect(minutesText(45)).toBe('45 min');
    expect(clockText('23:05')).toBe('11:05 PM');
    expect(clockText('00:30')).toBe('12:30 AM');
    expect(waterText(1500)).toBe('1.5 L');
    expect(waterText(600)).toBe('600 ml');
  });
});

describe('where Apple Health shows', () => {
  it('labels a report tile that includes Apple figures, and only then', () => {
    const range = { from: '2026-10-01', to: '2026-10-07' };
    const scope = (apple: { date: string; sleepHours: number }[]) => ({
      today: '2026-10-07', range, symptoms: symptomDays([]),
      inventory: inventoryDays([{ date: '2026-10-05', moodScore: 4, sleepHours: 7 }], [], [], range, apple),
    });
    const sleepTile = (s: ReturnType<typeof scope>) => metricTiles(s).find(t => t.key === 'sleep')!;
    expect(sleepTile(scope([])).caption).toBe('avg per night');
    expect(sleepTile(scope([{ date: '2026-10-06', sleepHours: 8 }])).caption).toBe('avg per night · with Apple Health');
    expect(sleepTile(scope([{ date: '2026-10-06', sleepHours: 8 }])).value).toBe('7.5');
  });

  it('does not count synced days as entries written', () => {
    const today = new Date(2026, 10, 5, 12);
    const entries = [
      { createdAt: new Date('2026-11-05T12:00:00'), metadata: { _taxonomyId: 1 } },
      { createdAt: new Date('2026-11-04T12:00:00'), metadata: { _widgetType: 'apple-health-day', _taxonomyId: 9, _customFields: { date: '2026-11-04', steps: 10 } } },
    ];
    expect(dashboardStats(entries, [{ id: 1, name: 'Journal' }, { id: 9, name: 'Apple Health' }], [], 'all', today).entries).toBe(1);
  });
});
