import { describe, it, expect } from 'vitest';
import { buildDoctorReport, type DrInput, type DrSymptom, type DrMedication } from '@/utils/doctorReport';

const sym = (day: string, name: string, severity: number, extra: Partial<DrSymptom> = {}): DrSymptom => ({
  entryId: 1, name, severity, day, time: '09:00', notes: '', impact: '', flare: false, flareRecovery: '', flareHelped: '', ...extra,
});
const med = (extra: Partial<DrMedication> = {}): DrMedication => ({
  id: 10, name: 'Amitriptyline', dosage: '10 mg', times: ['21:00'], asNeeded: false, weekly: false, isActive: true,
  createdDay: '2026-01-01', changes: [], ...extra,
});

function input(extra: Partial<DrInput> = {}): DrInput {
  return {
    from: '2026-10-01', to: '2026-10-07', today: '2026-10-20', nowMinutes: 12 * 60,
    symptoms: [], medications: [], doses: [], days: [], changes: [], ...extra,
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
});
