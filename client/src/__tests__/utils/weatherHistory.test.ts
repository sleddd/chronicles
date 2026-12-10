import { describe, it, expect } from 'vitest';
import { dailyMeans, pressureDropDays } from '@/utils/weatherHistory';

describe('weather history', () => {
  it('averages hourly readings per day and skips days with too few', () => {
    const times = [...Array.from({ length: 24 }, (_, h) => `2026-10-01T${String(h).padStart(2, '0')}:00`), '2026-10-02T00:00'];
    const values = [...Array.from({ length: 24 }, (_, h) => 1010 + (h % 2)), 1000];
    const m = dailyMeans(times, values);
    expect(m.get('2026-10-01')).toBeCloseTo(1010.5);
    expect(m.has('2026-10-02')).toBe(false);
    expect(dailyMeans('nope', null).size).toBe(0);
  });

  it('marks days whose pressure fell 5 hPa or more from the day before', () => {
    const p = new Map([['2026-10-01', 1020], ['2026-10-02', 1014], ['2026-10-03', 1012], ['2026-10-05', 1000]]);
    expect([...pressureDropDays(p)]).toEqual(['2026-10-02']);
  });
});
