import { describe, it, expect } from 'vitest';
import {
  addDays, dayList, symptomDays, questionRows, habitRows, coverage, delayedEffects, inventoryFactors, reportOutcomes,
  type ReportScope, type ReportSymptom,
} from '@/utils/healthReport';
import { inventoryDays, type InventoryWellness } from '@/utils/dailyInventory';

const TODAY = '2026-10-25';
const FROM = addDays(TODAY, -19);
const DAYS = dayList(FROM, TODAY);

function scopeOf(wellness: InventoryWellness[], symptoms: ReportSymptom[]): ReportScope {
  return {
    today: TODAY, range: { from: FROM, to: TODAY },
    inventory: inventoryDays(wellness, [], [], { from: FROM, to: TODAY }),
    symptoms: symptomDays(symptoms),
  };
}

describe('coverage', () => {
  it('counts logged days of the range, never past today', () => {
    const scope = scopeOf(DAYS.slice(0, 5).map(date => ({ date, moodScore: 3 })), []);
    expect(coverage(scope)).toEqual({ logged: 5, days: 20 });
    expect(coverage({ ...scope, range: { from: FROM, to: addDays(TODAY, 5) } })).toEqual({ logged: 5, days: 20 });
  });
});

describe('evidence behind a finding', () => {
  // Short sleep (5 h) on odd days, and a headache on every odd day
  const scope = scopeOf(
    DAYS.map((date, i) => ({ date, moodScore: i % 2 ? 2 : 4, sleepHours: i % 2 ? 5 : 8 })),
    DAYS.filter((_, i) => i % 2 === 1).map(d => ({ name: 'Headache', severity: 6, occurredAt: `${d}T09:00:00` })),
  );

  it('gives both sides with their days and counts for a symptom', () => {
    const row = questionRows(scope, { kind: 'symptom', key: 'headache', name: 'Headache' }).find(r => r.key === 'sleep')!;
    expect(row.compare?.ready).toBe(true);
    const ev = row.compare && row.compare.ready ? row.compare.evidence! : null;
    expect(ev!.a.days).toHaveLength(10);
    expect(ev!.a.summary).toBe('0 of 10 days');
    expect(ev!.b.summary).toBe('10 of 10 days');
    expect(ev!.b.hits).toHaveLength(10);
  });

  it('gives the usual mood on each side', () => {
    const row = questionRows(scope, { kind: 'mood' }).find(r => r.key === 'sleep')!;
    const ev = row.compare && row.compare.ready ? row.compare.evidence! : null;
    expect(ev!.a.summary).toMatch(/^usually .+ over 10 days$/);
    expect(ev!.a.hits).toBeUndefined();
  });

  it('gives a habit’s ticked and not-ticked days', () => {
    const habits = [{ id: 1, name: 'Walk', since: FROM, count: (d: string) => (DAYS.indexOf(d) % 2 === 0 ? 1 : 0) }];
    const row = habitRows(scope, habits, { kind: 'symptom', key: 'headache', name: 'Headache' })[0];
    const ev = row.compare && row.compare.ready ? row.compare.evidence! : null;
    expect(ev!.a.label).toBe('Ticked');
    expect(ev!.a.summary).toBe('0 of 10 days');
  });
});

describe('delayed effects', () => {
  // 40 days: busy days every fourth day, fatigue two days after each; everything logged
  const from = addDays(TODAY, -39);
  const days = dayList(from, TODAY);
  const busy = new Set(days.filter((_, i) => i % 4 === 0));
  const fatigue = days.filter((_, i) => i % 4 === 2).map(d => ({ name: 'Fatigue', severity: 5, occurredAt: `${d}T10:00:00` }));
  const scope: ReportScope = {
    today: TODAY, range: { from, to: TODAY },
    inventory: inventoryDays(days.map(date => ({ date, moodScore: 3 })), [], [], { from, to: TODAY }),
    symptoms: symptomDays(fatigue),
  };
  const factors = [{ key: 'busy', name: 'a busy day', days: busy }];

  it('finds a symptom that follows two days later', () => {
    const found = delayedEffects(scope, factors, reportOutcomes(scope), 2);
    expect(found).toHaveLength(1);
    expect(found[0].sentence).toBe('You get fatigue more often in the 2 days after a busy day.');
    expect(found[0].evidence.a.hits!.length).toBe(found[0].evidence.a.days.length);
  });

  it('doesn’t count the day itself, so a one-day window misses it', () => {
    expect(delayedEffects(scope, factors, reportOutcomes(scope), 1)).toEqual([]);
  });

  it('names nothing when the symptom follows other days just as often', () => {
    const s = { ...scope, symptoms: symptomDays(days.map(d => ({ name: 'Fatigue', severity: 5, occurredAt: `${d}T10:00:00` }))) };
    expect(delayedEffects(s, factors, reportOutcomes(s), 2)).toEqual([]);
  });

  it('holds back a link that could be chance among many pairs tried', () => {
    // The fatigue link has p ≈ 0.0003: kept among 300 pairs tried, held back among 1,000
    const others = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `other-${i}`, name: 'another day', days: new Set(days.filter((_, j) => j % 2 === i % 2)) }));
    expect(delayedEffects(scope, [...factors, ...others(299)], reportOutcomes(scope), 2).map(d => d.key)).toEqual(['busy|sym:fatigue']);
    expect(delayedEffects(scope, [...factors, ...others(999)], reportOutcomes(scope), 2)).toEqual([]);
  });

  it('reads short nights and stressed days from the inventory', () => {
    const s = scopeOf([{ date: FROM, sleepHours: 5, stress: 5 }, { date: TODAY, sleepHours: 8, stress: 1 }], []);
    const f = inventoryFactors(s);
    expect([...f.find(x => x.key === 'short-sleep')!.days]).toEqual([FROM]);
    expect([...f.find(x => x.key === 'stress')!.days]).toEqual([FROM]);
  });
});
