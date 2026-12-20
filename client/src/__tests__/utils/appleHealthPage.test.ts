import { describe, it, expect } from 'vitest';
import { appleHealthDays } from '@/utils/appleHealthDays';
import {
  appleHealthTiles, kilogramsFrom, lastSevenDays, latestDay, otherFigures, recentWorkouts, splitFigure, syncedText, usesPounds,
} from '@/utils/appleHealthPage';

const record = (id: number, fields: Record<string, unknown>) =>
  ({ id, metadata: { _widgetType: 'apple-health-day', _taxonomyId: 7, _customFields: fields } });

const TODAY = '2026-12-19';

const days = () => [...appleHealthDays([
  record(1, {
    date: '2026-12-16', steps: 4000, sleepMinutes: 420,
    workouts: [{ kind: 'running', minutes: 30, kcal: 280, start: '07:10' }],
    appleHealth: { 'Body mass': '72.5 kg', 'Heart rate variability SDNN': '41 ms' },
  }),
  record(2, {
    date: '2026-12-18', steps: 8412, sleepMinutes: 450, bedTime: '23:05', wakeTime: '06:35', waterMl: 1500, activeEnergyKcal: 420,
    workouts: [{ kind: 'other', name: 'Pilates', minutes: 45 }, { kind: 'walking', minutes: 20, start: '06:50' }],
    appleHealth: { 'Resting heart rate': '58 bpm', 'Blood oxygen saturation': '97%', 'Respiratory rate': '14 count/min' },
  }),
  // Older than 14 days: not among the recent workouts
  record(3, { date: '2026-11-30', workouts: [{ kind: 'cycling', minutes: 60 }] }),
]).values()];

const tile = (name: string, inPounds = false, list = days()) => appleHealthTiles(list, TODAY, inPounds).find(t => t.name === name)!;

describe('the Apple Health page’s tiles', () => {
  it('reads the latest synced day for steps, sleep, water, exercise and active energy', () => {
    expect(latestDay(days(), TODAY)?.date).toBe('2026-12-18');
    expect(tile('Steps')).toMatchObject({ value: '8,412' });
    expect(tile('Sleep')).toMatchObject({ value: '7.5', unit: 'h', caption: 'last night', rows: [['Bed', '11:05 PM'], ['Up', '6:35 AM']] });
    expect(tile('Water')).toMatchObject({ value: '6', unit: 'glasses', caption: '1.5 L' });
    expect(tile('Exercise')).toMatchObject({ value: '65', unit: 'min', caption: '2 workouts' });
    expect(tile('Active energy')).toMatchObject({ value: '420', unit: 'kcal' });
  });

  it('reads resting heart rate, heart rate variability and weight from the latest day that has each', () => {
    expect(tile('Resting heart rate')).toMatchObject({ value: '58', unit: 'bpm', caption: 'latest' });
    // Only the 16th has these: its date says so
    expect(tile('Heart rate variability')).toMatchObject({ value: '41', unit: 'ms', caption: 'Dec 16' });
    expect(tile('Weight')).toMatchObject({ value: '72.5', unit: 'kg', caption: 'Dec 16' });
    expect(tile('Weight', true)).toMatchObject({ value: '160', unit: 'lb' });
  });

  it('shows “—” for what isn’t known, with no unit', () => {
    const tiles = appleHealthTiles([], TODAY, false);
    expect(tiles.map(t => t.name)).toEqual(['Steps', 'Sleep', 'Water', 'Exercise', 'Active energy', 'Resting heart rate', 'Heart rate variability', 'Weight']);
    for (const t of tiles) {
      expect(t.value).toBe('—');
      expect(t.unit).toBeUndefined();
    }
  });

  it('a picked day shows its own figures, “—” where it has none, and the heart and weight from on or before it', () => {
    const on = (name: string, day: string) => appleHealthTiles(days(), TODAY, false, day).find(t => t.name === name)!;
    expect(on('Steps', '2026-12-16')).toMatchObject({ value: '4,000' });
    expect(on('Exercise', '2026-12-16')).toMatchObject({ value: '30', unit: 'min' });
    // Its own day's figure needs no note
    expect(on('Weight', '2026-12-16')).toMatchObject({ value: '72.5', caption: undefined });
    // Nothing on the 17th: its own figures are unknown, the heart and weight come from the 16th
    expect(on('Steps', '2026-12-17').value).toBe('—');
    expect(on('Water', '2026-12-17').value).toBe('—');
    expect(on('Weight', '2026-12-17')).toMatchObject({ value: '72.5', caption: 'Dec 16' });
    // Never from a later day: the 18th's resting heart rate isn't known on the 16th
    expect(on('Resting heart rate', '2026-12-16').value).toBe('—');
  });

  it('never reads a day after today', () => {
    const list = [...appleHealthDays([record(9, { date: '2026-12-20', steps: 99 }), record(10, { date: '2026-12-19', steps: 10 })]).values()];
    expect(tile('Steps', false, list).value).toBe('10');
  });
});

describe('weight', () => {
  it('reads Apple’s weight in any unit the Health app uses', () => {
    expect(kilogramsFrom('72.5 kg')).toBe(72.5);
    expect(kilogramsFrom('160 lb')).toBeCloseTo(72.57, 1);
    expect(kilogramsFrom('72500 g')).toBe(72.5);
    expect(kilogramsFrom('heavy')).toBeNull();
    expect(splitFigure('58 bpm')).toEqual({ value: 58, unit: 'bpm' });
    expect(splitFigure('97%')).toEqual({ value: 97, unit: '%' });
  });

  it('reads in pounds where the region measures that way', () => {
    expect(usesPounds('en-US')).toBe(true);
    expect(usesPounds('en-GB')).toBe(false);
    expect(usesPounds('de-DE')).toBe(false);
    expect(usesPounds(undefined)).toBe(false);
  });
});

describe('the last 7 days, workouts and other figures', () => {
  it('gives one value a day for the 7 days ending today, 0 where nothing came in', () => {
    const week = lastSevenDays(days(), TODAY);
    expect(week.dates).toEqual(['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
    expect(week.steps).toEqual([0, 0, 0, 4000, 0, 8412, 0]);
    expect(week.sleepHours).toEqual([0, 0, 0, 7, 0, 7.5, 0]);
    expect(week.labels[6]).toBe('Sat');
  });

  it('lists the last 14 days’ workouts, newest day first', () => {
    const workouts = recentWorkouts(days(), TODAY);
    expect(workouts.map(w => [w.date, w.name ?? w.kind, w.minutes])).toEqual([
      ['2026-12-18', 'Pilates', 45], ['2026-12-18', 'walking', 20], ['2026-12-16', 'running', 30],
    ]);
  });

  it('lists the latest day’s other figures, less the ones the tiles show', () => {
    expect(otherFigures(latestDay(days(), TODAY))).toEqual([
      ['Blood oxygen saturation', '97%'], ['Respiratory rate', '14 count/min'],
    ]);
    expect(otherFigures(null)).toEqual([]);
  });
});

describe('the sync’s status line', () => {
  const now = new Date(2026, 11, 19, 10, 30).getTime();
  it('says how long ago, or that it hasn’t synced', () => {
    expect(syncedText(undefined, now)).toBe('Not synced yet');
    expect(syncedText(now - 20_000, now)).toBe('Synced just now');
    expect(syncedText(now - 5 * 60_000, now)).toBe('Synced 5 minutes ago');
    expect(syncedText(now - 60 * 60_000, now)).toBe('Synced 1 hour ago');
    expect(syncedText(now - 3 * 24 * 60 * 60_000, now)).toMatch(/^Synced Dec 16, /);
  });
});
