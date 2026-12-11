import { describe, it, expect } from 'vitest';
import { buildDoctorReport, type DrInput, type DrSymptom, type DrMedication } from '@/utils/doctorReport';

const sym = (day: string, name: string, severity: number | null, extra: Partial<DrSymptom> = {}): DrSymptom => ({
  entryId: 1, name, severity, day, time: '09:00', notes: '', impact: '', flare: false, flareRecovery: '', flareHelped: '', ...extra,
});
const med = (extra: Partial<DrMedication> = {}): DrMedication => ({
  id: 10, name: 'Amitriptyline', dosage: '10 mg', times: ['21:00'], asNeeded: false, weekly: false, isActive: true,
  createdDay: '2026-01-01', changes: [], ...extra,
});

function input(extra: Partial<DrInput> = {}): DrInput {
  return {
    from: '2026-10-01', to: '2026-10-07', today: '2026-10-20', nowMinutes: 12 * 60,
    symptoms: [], medications: [], doses: [], days: [], changes: [], dosesLoaded: true, ...extra,
  };
}

describe('report for a doctor', () => {
  it('counts symptoms by day with their average and worst', () => {
    const r = buildDoctorReport(input({ symptoms: [
      sym('2026-10-01', 'Fatigue', 4), sym('2026-10-01', 'Fatigue', 6), sym('2026-10-03', 'Fatigue', 8, { flare: true, flareRecovery: '2 days', impact: 'Left work early' }),
      sym('2026-10-05', 'Headache', 3),
    ] }));
    expect(r.days).toHaveLength(7);
    expect(r.logged).toBe(3);
    const fatigue = r.symptoms[0];
    expect(fatigue).toMatchObject({ name: 'Fatigue', days: 2, worst: 8, worstDay: '2026-10-03', flareDays: 1 });
    expect(fatigue.average).toBe(7);
    expect(fatigue.cells).toEqual(['moderate', 'unlogged', 'severe', 'unlogged', 'none', 'unlogged', 'unlogged']);
    expect(r.findings[0]).toBe('Fatigue was logged on 2 of 7 days, usually severe (worst 8/10 on Oct 3).');
    expect(r.flares).toEqual([{ day: '2026-10-03', symptom: 'Fatigue', severity: 8, recovery: '2 days', helped: '' }]);
    expect(r.impacts).toEqual([{ day: '2026-10-03', symptom: 'Fatigue', impact: 'Left work early' }]);
  });

  it('works out doses taken, skipped and not marked', () => {
    const r = buildDoctorReport(input({
      medications: [med()],
      doses: [
        { medicationPostId: 10, date: '2026-10-01', scheduledTime: '21:00:00', status: 'taken' },
        { medicationPostId: 10, date: '2026-10-02', scheduledTime: '21:00', status: 'taken' },
        { medicationPostId: 10, date: '2026-10-03', scheduledTime: '21:00', status: 'skipped' },
      ],
    }));
    expect(r.medications[0].adherence).toEqual({ due: 7, taken: 2, skipped: 1, missed: 4, percent: 29 });
    expect(r.medications[0].cells.slice(0, 4)).toEqual(['all', 'all', 'none', 'none']);
    expect(r.findings).toContain('Four doses of Amitriptyline were not marked taken (29% taken).');
  });

  it('only counts doses due since a medication started and today’s that are due by now', () => {
    const r = buildDoctorReport(input({
      from: '2026-10-18', to: '2026-10-20',
      medications: [med({ changes: [{ date: '2026-10-19', kind: 'started' }] })],
    }));
    // Oct 19 only: today's 9 PM dose isn't due at noon
    expect(r.medications[0].adherence?.due).toBe(1);
  });

  it('counts as-needed takes and lists changes', () => {
    const r = buildDoctorReport(input({
      medications: [med({ id: 11, name: 'Ibuprofen', asNeeded: true, times: [], changes: [{ date: '2026-10-02', kind: 'dose', from: '200 mg', to: '400 mg' }] })],
      doses: [
        { medicationPostId: 11, date: '2026-10-02', scheduledTime: '10:00:00', status: 'taken', asNeeded: true },
        { medicationPostId: 11, date: '2026-10-02', scheduledTime: '18:00:00', status: 'taken', asNeeded: true },
      ],
      changes: [{ date: '2026-10-04', text: 'Cut out dairy' }],
    }));
    expect(r.medications[0]).toMatchObject({ adherence: null, takes: 2, takeDays: 1 });
    expect(r.changes.map(c => c.text)).toEqual(['Ibuprofen: dose 200 mg → 400 mg', 'Cut out dairy']);
    expect(r.log[r.log.length - 1].lines).toContain('10:00 · Took Ibuprofen (as needed)');
  });

  it('uses a square a week past 31 days', () => {
    const r = buildDoctorReport(input({ from: '2026-08-01', to: '2026-10-01' }));
    expect(r.unit).toBe('week');
    expect(r.columns.length).toBe(9);
  });

  it('reads each day against the reminder times it had then', () => {
    // 21:00 until Oct 4, then 08:00 from Oct 4 on
    const r = buildDoctorReport(input({
      medications: [med({ times: ['08:00'], changes: [{ date: '2026-10-04', kind: 'times', from: '21:00', to: '08:00' }] })],
      doses: [
        ...['01', '02', '03'].map(d => ({ medicationPostId: 10, date: `2026-10-${d}`, scheduledTime: '21:00', status: 'taken' })),
        ...['04', '05', '06', '07'].map(d => ({ medicationPostId: 10, date: `2026-10-${d}`, scheduledTime: '08:00', status: 'taken' })),
      ],
    }));
    expect(r.medications[0].adherence).toEqual({ due: 7, taken: 7, skipped: 0, missed: 0, percent: 100 });
  });

  it('counts only the days it was being taken, across a stop and a restart', () => {
    const r = buildDoctorReport(input({
      medications: [med({ changes: [{ date: '2026-10-02', kind: 'stopped' }, { date: '2026-10-05', kind: 'started' }] })],
    }));
    // Oct 1–2 (the stop day counts), then Oct 5–7: Oct 3 and 4 had nothing due
    expect(r.medications[0].adherence?.due).toBe(5);
  });

  it('never calls doses missed when the dose records couldn’t be read', () => {
    const r = buildDoctorReport(input({ medications: [med()], dosesLoaded: false }));
    expect(r.medications).toEqual([]);
    expect(r.findings[0]).toMatch(/couldn’t be loaded/);
  });

  it('gives no severity to a symptom logged without one', () => {
    const r = buildDoctorReport(input({ symptoms: [sym('2026-10-01', 'Nausea', null), sym('2026-10-02', 'Nausea', null)] }));
    expect(r.symptoms[0]).toMatchObject({ days: 2, average: null, worst: null, worstDay: null });
    expect(r.symptoms[0].cells.slice(0, 2)).toEqual(['unrated', 'unrated']);
    expect(r.findings[0]).toBe('Nausea was logged on 2 of 7 days, with no severity given.');
    expect(r.log.find(d => d.day === '2026-10-01')?.lines).toEqual(['09:00 · Nausea']);
  });

  it('counts a day with only an inventory answer as logged, like Health → Reports', () => {
    const r = buildDoctorReport(input({ symptoms: [sym('2026-10-01', 'Fatigue', 4)], answeredDays: ['2026-10-02', '2026-10-03', '2026-09-01'] }));
    // Two answered days in the range, one symptom day; the answer outside the range doesn't count
    expect(r.logged).toBe(3);
    expect(r.symptoms[0].cells.slice(0, 3)).toEqual(['moderate', 'none', 'none']);
  });

  it('covers at most the last 1,000 days, and says which', () => {
    const r = buildDoctorReport(input({ from: '2020-01-01', to: '2026-10-20', symptoms: [sym('2021-06-01', 'Old', 5), sym('2026-10-01', 'New', 5)] }));
    expect(r.days).toHaveLength(1000);
    expect(r.to).toBe('2026-10-20');
    expect(r.from).toBe(r.days[0]);
    // A symptom before the sheet's first day isn't counted
    expect(r.symptoms.map(x => x.name)).toEqual(['New']);
  });
});
