import { describe, it, expect } from 'vitest';
import {
  dayRecordFields, dayRecordHtml, dayRecordLines, figuresChanged, isGeneratedText, parseReadDays, updatedFields,
} from '@/services/appleHealthRecord';

describe('what health.readDays answers, checked', () => {
  it('keeps well-formed days and figures and drops the rest', () => {
    const days = parseReadDays([
      {
        date: '2026-12-18', steps: 8412.4, sleepMinutes: 440, bedTime: '23:05', wakeTime: '6:45', waterMl: 1500,
        activeEnergyKcal: 420.6, workouts: [{ kind: 'Running', minutes: 30.4, kcal: 280.2, start: '07:10' }, { kind: 'yoga', minutes: -5 }],
        doses: [{ name: 'Vitamin <b>D</b>', status: 'taken', time: '08:05', dose: '2000 IU' }, { name: 'X', status: 'lost' }],
        metrics: { 'Resting heart rate': '58 bpm', '': 'nothing', Empty: '' },
      },
      { date: '2026-02-30', steps: 10 },
      { date: '2026-12-17', steps: Number.NaN, sleepMinutes: 5000, waterMl: '600' },
      'junk', null,
    ]);
    expect(days).toEqual([
      { date: '2026-12-17' },
      {
        date: '2026-12-18', steps: 8412.4, sleepMinutes: 440, bedTime: '23:05', waterMl: 1500, activeEnergyKcal: 420.6,
        workouts: [{ kind: 'running', minutes: 30, kcal: 280, start: '07:10' }],
        doses: [{ name: 'Vitamin b D /b', status: 'taken', time: '08:05', dose: '2000 IU' }],
        metrics: { 'Resting heart rate': '58 bpm' },
      },
    ]);
  });

  it('is empty for anything that is not a list', () => {
    expect(parseReadDays(null)).toEqual([]);
    expect(parseReadDays({ date: '2026-12-18' })).toEqual([]);
  });
});

describe('a day record', () => {
  it('maps figures to fields, with the check-in terms older readers use', () => {
    expect(dayRecordFields({
      date: '2026-12-18', steps: 8412.4, sleepMinutes: 440, bedTime: '23:05', wakeTime: '06:45', waterMl: 1500, activeEnergyKcal: 420.6,
      workouts: [{ kind: 'running', minutes: 30 }], doses: [{ name: 'Vitamin D', status: 'taken' }], metrics: { 'Resting heart rate': '58 bpm' },
    })).toEqual({
      date: '2026-12-18', steps: 8412, sleepMinutes: 440, sleepHours: 7.5, bedTime: '23:05', wakeTime: '06:45',
      waterMl: 1500, waterGlasses: 6, activeEnergyKcal: 421,
      workouts: [{ kind: 'running', minutes: 30 }], doses: [{ name: 'Vitamin D', status: 'taken' }],
      appleHealth: { 'Resting heart rate': '58 bpm' },
    });
  });

  it('is nothing on a day Apple Health has nothing', () => {
    expect(dayRecordFields({ date: '2026-12-18' })).toBeNull();
  });

  it('notices only a change in the figures', () => {
    const saved = { date: '2026-12-18', steps: 100, workouts: [{ kind: 'running', minutes: 30 }], appleHealthProfile: { Height: '180 cm' } };
    expect(figuresChanged(saved, { date: '2026-12-18', steps: 100, workouts: [{ minutes: 30, kind: 'running' }] })).toBe(false);
    expect(figuresChanged(saved, { date: '2026-12-18', steps: 150, workouts: [{ kind: 'running', minutes: 30 }] })).toBe(true);
    expect(figuresChanged(saved, { date: '2026-12-18', workouts: [{ kind: 'running', minutes: 30 }] })).toBe(true);
  });

  it('replaces the figures as a set and keeps anything else on the record', () => {
    expect(updatedFields(
      { date: '2026-12-18', steps: 100, waterMl: 500, appleHealthProfile: { Height: '180 cm' } },
      { date: '2026-12-18', steps: 150 },
    )).toEqual({ date: '2026-12-18', steps: 150, appleHealthProfile: { Height: '180 cm' } });
  });

  it('reads as the day and each figure on a line', () => {
    const fields = dayRecordFields({
      date: '2026-12-18', steps: 8412, sleepMinutes: 440, bedTime: '23:05', wakeTime: '06:45', waterMl: 1500, activeEnergyKcal: 420,
      workouts: [{ kind: 'running', minutes: 30, kcal: 280 }, { kind: 'other', name: 'Pilates', minutes: 20 }],
      doses: [{ name: 'Vitamin D', status: 'taken', time: '08:05' }],
    })!;
    expect(dayRecordLines(fields)).toEqual([
      'Apple Health, Fri, Dec 18, 2026',
      'Steps 8,412',
      'Sleep 7 h 20 min (11:05 PM to 6:45 AM)',
      'Water 1.5 L',
      'Active energy 420 kcal',
      'Workout: Running · 30 min · 280 kcal',
      'Workout: Pilates · 20 min',
      'Doses: Vitamin D taken 8:05 AM',
    ]);
    expect(dayRecordHtml({ date: '2026-12-18', appleHealth: { 'A<b>': '1 & 2' } })).toBe('<p>Apple Health, Fri, Dec 18, 2026</p><p>A&lt;b&gt; 1 &amp; 2</p>');
  });

  it('rewrites only its own text (or what Smith wrote before), never words the person added', () => {
    const fields = { date: '2026-12-18', steps: 100 };
    expect(isGeneratedText(dayRecordHtml(fields), fields)).toBe(true);
    expect(isGeneratedText('', fields)).toBe(true);
    expect(isGeneratedText('<p>Apple Health, 2026-12-18</p><p>Steps 100</p>', fields)).toBe(true);
    expect(isGeneratedText('<p>Long walk by the river</p>', fields)).toBe(false);
    expect(isGeneratedText(`${dayRecordHtml(fields)}<p>Felt good</p>`, fields)).toBe(false);
  });
});
