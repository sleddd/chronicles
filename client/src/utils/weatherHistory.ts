/* Past weather for Health → Reports, from Open-Meteo (no key). Only the home
   city's coordinates and the dates are sent — never anything logged — and only
   once the person turns weather on in the report (remembered per browser).
   Recent days come from the forecast API (it reaches about three months back),
   older ones from the archive. Daily mean sea-level pressure is worked out here
   from the hourly readings, so it doesn't depend on a daily aggregate. */

import type { Place } from './weather.js';

/** day → mean sea-level pressure (hPa) */
export type PressureByDay = Map<string, number>;

const FORECAST_REACH_DAYS = 85;

function addDays(day: string, by: number): string {
  const d = new Date(day + 'T12:00:00');
  d.setDate(d.getDate() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Hourly readings ("2026-10-01T05:00") → the mean per day */
export function dailyMeans(times: unknown, values: unknown): PressureByDay {
  const out: PressureByDay = new Map();
  if (!Array.isArray(times) || !Array.isArray(values)) return out;
  const sums = new Map<string, { t: number; n: number }>();
  times.forEach((t, i) => {
    const v = values[i];
    if (typeof t !== 'string' || typeof v !== 'number' || !Number.isFinite(v)) return;
    const day = t.slice(0, 10);
    if (!DAY.test(day)) return;
    const s = sums.get(day) ?? { t: 0, n: 0 };
    s.t += v; s.n++;
    sums.set(day, s);
  });
  for (const [day, s] of sums) if (s.n >= 12) out.set(day, s.t / s.n);
  return out;
}

/** Days whose mean pressure fell by `drop` hPa or more from the day before */
export function pressureDropDays(pressure: PressureByDay, drop = 5): Set<string> {
  const out = new Set<string>();
  for (const [day, p] of pressure) {
    const before = pressure.get(addDays(day, -1));
    if (before !== undefined && before - p >= drop) out.add(day);
  }
  return out;
}

const coords = (p: Place) => `latitude=${p.latitude.toFixed(2)}&longitude=${p.longitude.toFixed(2)}`;

/** How long one request may take before it is given up (a stalled connection otherwise leaves
    "Getting weather…" up for minutes) */
const TIMEOUT_MS = 15_000;

/** `signal` (the caller giving up) and the time limit, whichever comes first */
function withTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
}

async function hourly(url: string, signal?: AbortSignal): Promise<PressureByDay> {
  const res = await fetch(url, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`Weather unavailable (${res.status})`);
  const data = await res.json() as { hourly?: { time?: unknown; pressure_msl?: unknown } };
  return dailyMeans(data.hourly?.time, data.hourly?.pressure_msl);
}

/** Mean pressure for each day from `from` to `to` (inclusive, never past today) */
export async function pressureHistory(place: Place, from: string, to: string, today: string, signal?: AbortSignal): Promise<PressureByDay> {
  const end = to > today ? today : to;
  // One day before the range, so the first day has something to compare with
  const start = addDays(from, -1);
  const reach = addDays(today, -FORECAST_REACH_DAYS);
  const parts: Promise<PressureByDay>[] = [];
  const recentFrom = start > reach ? start : reach;
  if (recentFrom <= end) {
    parts.push(hourly(`https://api.open-meteo.com/v1/forecast?${coords(place)}&hourly=pressure_msl&timezone=auto&start_date=${recentFrom}&end_date=${end}`, signal));
  }
  if (start < reach) {
    const archiveEnd = addDays(reach, -1) < end ? addDays(reach, -1) : end;
    parts.push(hourly(`https://archive-api.open-meteo.com/v1/archive?${coords(place)}&hourly=pressure_msl&timezone=auto&start_date=${start}&end_date=${archiveEnd}`, signal));
  }
  const out: PressureByDay = new Map();
  for (const m of await Promise.all(parts)) for (const [d, v] of m) out.set(d, v);
  return out;
}
