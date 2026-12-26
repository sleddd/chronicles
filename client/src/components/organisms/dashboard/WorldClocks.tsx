import { useEffect, useState } from 'react';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { currentWeather, describeWeather, hoursFromLocal, type CurrentWeather, type Place } from '../../../utils/weather.js';
import { Muted, SectionHead } from './cardParts.js';

/* The world clocks' card: a row per city — the name (home in the accent) with
   Local / +3h under it, the weather, the time on the right */
/* A city in the list of clocks (a narrow card — the agenda's column, a third): its name on a line of
   its own, then its weather and the time under it */
const ClockRow = styled.div<{ $home: boolean }>`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas: 'city city' 'weather time';
  align-items: center;
  gap: 4px 14px;
  padding: 12px 0;
  font-family: var(--font-sans);
  & + & { border-top: 1px solid var(--border-subtle); }
  .city { grid-area: city; min-width: 0; font-size: 16px; color: ${({ $home }) => ($home ? 'var(--color-accent-link)' : 'var(--text-secondary)')}; }
  .weather { grid-area: weather; min-width: 0; overflow: hidden; }
  .time { grid-area: time; }
  .weather { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; color: var(--text-muted); white-space: nowrap; }
  .weather > span:first-child { color: var(--color-accent); }
  .time { flex: none; min-width: 84px; text-align: right; font-size: 16px; font-weight: 500; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  @media (max-width: 480px) { .weather .label { display: none; } }
`;

/** How many cities the clocks card lists before "All N cities" */
const CLOCKS_SHOWN = 3;

/* World clocks as a full-width strip under the header. Folded: one line,
   every part the same size — each city (home in the accent), Local / +3h, the
   time and the temperature, rules between — with a toggle at the end.
   Open: a card for each clock */
const ClockStrip = styled.section`
  /* (Its room above and below comes from the head row it sits in) */
  margin: 0;
  /* In a container: the panel colour with a light shadow */
  padding: 18px 26px;
  border-radius: 16px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-card);
  @media (max-width: 560px) { padding: 16px 18px; }
  font-family: var(--font-sans);
  font-size: 15px;
  /* (room at the right for the card's drag grip) */
  .bar { display: flex; align-items: center; gap: 16px; min-width: 0; padding-right: 34px; }
  .line { flex: 1; min-width: 0; display: flex; align-items: center; overflow: hidden; white-space: nowrap; }
  .line > span { flex: none; display: inline-flex; align-items: center; gap: 8px; padding: 2px 18px; box-shadow: -1px 0 0 var(--border-card); }
  .line > span:first-child { padding-left: 0; box-shadow: none; }
  .city { color: var(--text-secondary); }
  /* The home city in grey */
  .home .city { color: var(--text-muted); }
  .muted { color: var(--text-muted); }
  .time { color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .toggle { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 0; border: none; background: none; font: inherit; font-size: 14px; color: var(--text-muted); cursor: pointer; white-space: nowrap; }
  .toggle:hover { color: var(--color-accent-link); }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 16px; margin-top: 16px; }
  .card { min-width: 0; padding: 18px 20px; border-radius: 10px; background: var(--bg-tile); }
  .card .city { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card .muted { display: block; margin-top: 2px; font-size: 13px; }
  .card .big { display: block; margin-top: 10px; font-family: var(--font-display); font-size: 28px; font-weight: 300; line-height: 1.1; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .card .weather { display: inline-flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 13px; color: var(--text-muted); }
  .card .weather > span:first-child { color: var(--color-accent); }
`;

/** ["10:17", "AM"] in a time zone. Read from formatToParts — Safari / iPadOS put
 *  a narrow no-break space (U+202F), not a plain space, before AM/PM, so
 *  splitting the formatted string on ' ' fails there. An unknown zone falls
 *  back to local time. */
function clockParts(tz: string, now: Date): [string, string] {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).formatToParts(now);
  }
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return [`${get('hour')}:${get('minute')}`, get('dayPeriod')];
}

/** The cities' weather now, by name (filled in as each answers) */
function useWeather(places: Place[]): Record<string, CurrentWeather> {
  const [weather, setWeather] = useState<Record<string, CurrentWeather>>({});
  useEffect(() => {
    let live = true;
    for (const p of places) {
      currentWeather(p).then(w => { if (live) setWeather(prev => ({ ...prev, [p.name]: w })); }).catch(() => {});
    }
    return () => { live = false; };
  }, [places]);
  return weather;
}

interface ClocksProps { places: Place[]; now: Date; open: boolean; onToggle: () => void }

/** The full-width strip: the cities side by side (the first is home); open, a card for each */
export function WorldClocksStrip({ places, now, open, onToggle }: ClocksProps) {
  const weather = useWeather(places);
  if (places.length === 0) return null;
  const rows = places.map((p, i) => {
    const [t, ampm] = clockParts(p.timezone, now);
    const diff = hoursFromLocal(p.timezone, now);
    const w = weather[p.name];
    // No "Local" for the home city's zone — just the others' offsets
    return { key: `${p.name}-${i}`, home: i === 0, name: p.name, offset: diff === 0 ? '' : `${diff > 0 ? '+' : ''}${diff}h`,
      time: `${t} ${ampm}`, w, d: w ? describeWeather(w.code, w.isDay) : null };
  });
  return (
    <ClockStrip aria-label="World clocks">
      <div className="bar">
        {open ? <span className="muted">World clocks</span> : (
          <div className="line">
            {rows.map(r => (
              <span key={r.key} className={r.home ? 'home' : undefined}>
                <span className="city">{r.name}</span>
                {r.offset && <span className="muted">{r.offset}</span>}
                <span className="time">{r.time}</span>
                {r.w && <span className="muted">{r.w.tempF}°</span>}
              </span>
            ))}
          </div>
        )}
        <button type="button" className="toggle" aria-expanded={open} onClick={onToggle} style={open ? { marginLeft: 'auto' } : undefined}>
          {open ? 'Show less' : 'Expand'}
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="cards">
          {rows.map(r => (
            <div key={r.key} className={r.home ? 'card home' : 'card'}>
              <span className="city">{r.name}</span>
              {r.offset && <span className="muted">{r.offset}</span>}
              <span className="big">{r.time}</span>
              {r.d && <span className="weather"><MaterialIcon $size={16} aria-hidden="true">{r.d.icon}</MaterialIcon><span>{r.w!.tempF}° · {r.d.label}</span></span>}
            </div>
          ))}
        </div>
      )}
    </ClockStrip>
  );
}

/** A narrow card: a row per city, three until "All N cities" */
export function WorldClocksList({ places, now, open, onToggle }: ClocksProps) {
  const weather = useWeather(places);
  const shown = open ? places : places.slice(0, CLOCKS_SHOWN);
  return (
    <section aria-label="World clocks">
      <SectionHead>
        <h2>World clocks</h2>
        {places.length > CLOCKS_SHOWN && (
          <button type="button" aria-expanded={open} onClick={onToggle}>{open ? 'Show less' : `All ${places.length} cities`}</button>
        )}
      </SectionHead>
      {places.length === 0 ? <Muted>Add your city under Theme and layout (the sliders button) for the weather and world clocks.</Muted> : shown.map((p, i) => {
        const [t, ampm] = clockParts(p.timezone, now);
        const w = weather[p.name];
        const d = w ? describeWeather(w.code, w.isDay) : null;
        return (
          <ClockRow key={`${p.name}-${i}`} $home={i === 0}>
            <span className="city">{p.name}</span>
            {d && <span className="weather"><MaterialIcon $size={18} aria-hidden="true">{d.icon}</MaterialIcon><span>{w!.tempF}°<span className="label"> · {d.label}</span></span></span>}
            <span className="time">{t} {ampm}</span>
          </ClockRow>
        );
      })}
    </section>
  );
}
