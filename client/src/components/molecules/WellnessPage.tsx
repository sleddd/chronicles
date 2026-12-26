import { useState, type ReactNode } from 'react';
import styled from 'styled-components';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { MoodFace } from '../atoms/MoodFace.js';
import { WATER_GOAL, type FlowIntensity } from './WellnessPanel.js';

/*
 * The wellness check-in as a page of its own (the dashboard's tab view → Wellness): Water, Sleep,
 * Mood and Cycle as four cards to tap, the Daily questions as a card each in two columns, and at
 * the side how much of today's check-in is done and the week's trends. Props only: the organism
 * (WellnessCheckIn, variant "page") reads and saves today's check-in entry.
 */

export interface WellnessAnswers {
  sleepQuality: number;
  /** Times woken in the night: 0 (no), 1, 2, 3 (three or more); null = not answered */
  wokeTimes: number | null;
  energy: number;
  stress: number;
  focus: number;
  pain: number;
  appetite: number;
  social: number;
}

export interface WellnessTrends {
  /** Days with a check-in in the last seven */
  days: number;
  sleep: number | null;
  mood: number | null;
  water: number | null;
}

type ScaleKey = Exclude<keyof WellnessAnswers, 'wokeTimes'>;
type Question =
  | { kind: 'scale'; key: ScaleKey; label: string; low: string; high: string }
  | { kind: 'woke'; label: string };

/** The eight daily questions, in the order they read across the two columns */
export const WELLNESS_QUESTIONS: Question[] = [
  { kind: 'scale', key: 'sleepQuality', label: 'Rested when you woke', low: 'Not at all', high: 'Fully' },
  { kind: 'woke', label: 'Woke in the night' },
  { kind: 'scale', key: 'energy', label: 'Energy', low: 'Drained', high: 'Energized' },
  { kind: 'scale', key: 'stress', label: 'Stress', low: 'Calm', high: 'Very stressed' },
  { kind: 'scale', key: 'focus', label: 'Focus', low: 'Scattered', high: 'Locked in' },
  { kind: 'scale', key: 'pain', label: 'Pain or discomfort', low: 'None', high: 'A lot' },
  { kind: 'scale', key: 'appetite', label: 'Appetite', low: 'Low', high: 'Normal' },
  { kind: 'scale', key: 'social', label: 'Felt connected to people', low: 'Not at all', high: 'Very' },
];

const WOKE = ['No', 'Once', 'Twice', '3+'];
const MOOD_NAMES = ['Very low', 'Low', 'Okay', 'Good', 'Great'];
const MOOD_FACES = ['sentiment_sad', 'sentiment_dissatisfied', 'sentiment_neutral', 'sentiment_satisfied', 'sentiment_excited'] as const;
const MOOD_WORD_NAMES: Record<number, string> = { 6: 'Calm', 7: 'Stressed', 8: 'Sick' };
const SLEEP_HOURS = [4, 5, 6, 7, 8, 9];
const FLOWS: { value: FlowIntensity; label: string; name: string }[] = [
  { value: 'light', label: 'Light', name: 'Light' }, { value: 'medium', label: 'Medium', name: 'Medium' }, { value: 'heavy', label: 'Heavy', name: 'Heavy' },
];

/** How many of the eight questions are answered */
export function answeredCount(a: WellnessAnswers): number {
  return WELLNESS_QUESTIONS.filter(q => (q.kind === 'woke' ? a.wokeTimes !== null : a[q.key] > 0)).length;
}

const Root = styled.div`
  container: wellness / inline-size;
  font-family: var(--font-sans);
  color: var(--text-primary);
  --w-water: var(--chart-blue);
  --w-sleep: var(--chart-violet);
  --w-mood: var(--chart-amber);
  --w-cycle: var(--mood-1);
  --w-questions: var(--chart-green);

  .layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(280px, 25%); gap: 30px; align-items: start; }
  @container wellness (max-width: 1040px) { .layout { grid-template-columns: minmax(0, 1fr); } }

  /* The four: two across, two rows (one a row on a narrow phone). Their choices are circles, their
     wide buttons round-ended */
  .four { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  @container wellness (max-width: 460px) { .four { grid-template-columns: minmax(0, 1fr); } }
  /* Spread across the card, with room above and below */
  .four .row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; margin-block: 12px 16px; }
  .four .glasses { justify-content: space-between; margin-block: 24px 18px; }
  .four .row .opt { flex: none; width: 48px; height: 48px; min-height: 0; padding: 0; border-radius: 50%; }
  .four .wide { border-radius: 999px; }

  .card { padding: 18px 18px 20px; border: 1px solid var(--border-subtle); border-radius: 16px; background: var(--bg-panel); min-width: 0; }
  .card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
  .card-head .icon { flex: none; display: grid; place-items: center; width: 22px; height: 22px; font-size: 20px; }
  .card-head h3 { flex: 1; min-width: 0; margin: 0; font-size: 16px; font-weight: 500; }
  .card-head .state { flex: none; font-size: 14px; color: var(--text-muted); white-space: nowrap; }
  .hint { margin: 0 0 12px; font-size: 14px; color: var(--text-muted); }

  /* Every choice: a tile a step up from its card, outlined in the accent once chosen */
  .opt {
    min-width: 0; min-height: 40px; padding: 0 8px; border: 1px solid var(--border-subtle); border-radius: 10px;
    background: var(--bg-tile); font: 500 15px var(--font-sans); color: var(--text-primary); cursor: pointer; white-space: nowrap;
  }
  .opt[aria-pressed='true'] {
    border-color: var(--color-accent-line, var(--color-accent));
    background: color-mix(in srgb, var(--color-accent) 16%, var(--bg-tile));
    color: var(--color-accent-soft, var(--color-accent));
  }
  @media (hover: hover) { .opt:hover { border-color: var(--border-strong); } .opt[aria-pressed='true']:hover { border-color: var(--color-accent); } }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .wide { width: 100%; min-height: 42px; }
  .row { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 6px; }
  .ends { display: flex; justify-content: space-between; gap: 8px; margin-top: 10px; font-size: 12px; color: var(--text-muted); }

  /* Water: eight glasses to fill, and + Glass */
  .glasses { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  /* A tumbler a glass: an outline, water in it once drunk */
  .glass { flex: none; display: grid; place-items: center; width: 30px; height: 40px; padding: 0; border: none; border-radius: 6px; background: none; color: var(--control-border, var(--border-strong)); cursor: pointer; }
  .glass[aria-pressed='true'] { color: var(--w-water); }
  /* Mood: a face a step, bare, the chosen one in the accent */
  .four .row .face { width: 44px; height: 44px; border: none; background: none; font-size: 34px; color: var(--text-muted); }
  .four .row .face[aria-pressed='true'] { background: none; color: var(--color-accent-soft, var(--color-accent)); }
  @media (hover: hover) { .glass:hover, .four .row .face:hover { color: var(--text-primary); } .glass[aria-pressed='true']:hover { color: var(--w-water); } }
  .add-glass { border-color: color-mix(in srgb, var(--w-water) 30%, var(--border-subtle)); background: color-mix(in srgb, var(--w-water) 14%, var(--bg-tile)); color: color-mix(in srgb, var(--w-water) 55%, var(--text-primary)); }

  .sleep-other { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
  .sleep-other input {
    flex: 1; min-width: 0; height: 42px; padding: 0 12px; border: 1px solid var(--color-accent-line, var(--color-accent)) !important; border-radius: 10px;
    background: transparent; font: 400 15px var(--font-sans); color: var(--text-primary); outline: none;
  }
  .sleep-other span { font-size: 14px; color: var(--text-muted); }

  /* Cycle: a rose button, pressed while today is a period day */
  .period { border-color: color-mix(in srgb, var(--w-cycle) 40%, var(--border-subtle)); background: color-mix(in srgb, var(--w-cycle) 14%, var(--bg-tile)); color: color-mix(in srgb, var(--w-cycle) 60%, var(--text-primary)); }
  .period[aria-pressed='true'] { border-color: var(--w-cycle); background: color-mix(in srgb, var(--w-cycle) 28%, var(--bg-tile)); color: var(--text-primary); }
  .stack { display: flex; flex-direction: column; gap: 10px; }
  .note { margin: 10px 0 0; font-size: 12px; font-style: italic; color: var(--text-muted); }

  /* Daily questions */
  .questions { margin-top: 26px; padding: 24px 22px 22px; }
  .q-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
  .q-head h2 { margin: 0; font-family: var(--font-display); font-size: 20px; font-weight: 300; }
  .q-head .count { display: flex; align-items: center; gap: 12px; font-size: 14px; color: var(--text-muted); }
  .bar { width: 120px; height: 5px; border-radius: 3px; background: var(--progress-track, var(--border-strong)); overflow: hidden; }
  .bar i { display: block; height: 100%; min-width: 4px; border-radius: 3px; background: var(--color-accent); }
  .q-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  @container wellness (max-width: 700px) { .q-grid { grid-template-columns: minmax(0, 1fr); } .questions { padding: 18px 14px 14px; } }
  .q { padding: 16px 14px 14px; border: 1px solid var(--border-subtle); border-radius: 14px; min-width: 0; }
  .q h3 { margin: 0 0 12px; font-size: 16px; font-weight: 500; }

  /* The side: how much is done, and the week's trends */
  .side { display: flex; flex-direction: column; gap: 26px; }
  .done { padding: 22px 20px 12px; }
  .ring-row { display: flex; align-items: center; gap: 18px; padding-bottom: 18px; }
  .ring-row .big { font-family: var(--font-display); font-size: 24px; font-weight: 400; }
  .ring-row .small { font-size: 14px; color: var(--text-muted); }
  .line { display: flex; align-items: center; gap: 12px; padding: 13px 0; border-top: 1px solid var(--border-subtle); font-size: 15px; }
  .line i { flex: none; width: 8px; height: 8px; border-radius: 50%; }
  .line span:nth-of-type(1) { flex: 1; min-width: 0; font-weight: 500; }
  .line span:nth-of-type(2) { color: var(--text-muted); white-space: nowrap; }
  .trends { padding: 22px 20px; }
  .trends h3 { margin: 0 0 10px; font-size: 16px; font-weight: 500; }
  .trends p { margin: 0 0 12px; font-size: 14px; line-height: 1.5; color: var(--text-muted); }
  .trends .line:first-of-type { border-top: none; padding-top: 4px; }
  .link { padding: 0; border: none; background: none; font: 500 15px var(--font-sans); color: var(--color-accent-soft, var(--color-accent)); cursor: pointer; }
  .link:hover { text-decoration: underline; }
`;

export function Ring({ done, total }: { done: number; total: number }) {
  const r = 28;
  const around = 2 * Math.PI * r;
  // Nothing done yet still shows where the ring starts
  const part = Math.max(done / total, 0.004);
  return (
    <svg width="68" height="68" viewBox="0 0 68 68" aria-hidden="true" style={{ flex: 'none' }}>
      <circle cx="34" cy="34" r={r} fill="none" stroke="var(--progress-track, var(--border-strong))" strokeWidth="5" />
      <circle cx="34" cy="34" r={r} fill="none" stroke="var(--color-accent)" strokeWidth="5" strokeLinecap="round"
        strokeDasharray={`${around * part} ${around}`} transform="rotate(-90 34 34)" />
    </svg>
  );
}

function Card({ icon, color, title, state, label, children }: { icon: ReactNode; color: string; title: string; state: string; label: string; children: ReactNode }) {
  return (
    <section className="card" aria-label={label}>
      <div className="card-head">
        <span className="icon" style={{ color }} aria-hidden="true">{icon}</span>
        <h3>{title}</h3>
        <span className="state">{state}</span>
      </div>
      {children}
    </section>
  );
}

const hours = (h: number) => `${h} h`;
const round1 = (n: number) => String(Math.round(n * 10) / 10);

export function WellnessPage({ water, sleep, mood, flow, showCycle, cycleNote, answers, trends, onWater, onSleep, onMood, onFlow, onAnswer, onLogSymptoms, onOpenHealth }: {
  water: number; sleep: number; mood: number; flow: FlowIntensity;
  showCycle: boolean; cycleNote: string;
  answers: WellnessAnswers; trends: WellnessTrends;
  onWater: (v: number) => void; onSleep: (v: number) => void; onMood: (v: number) => void; onFlow: (v: FlowIntensity) => void;
  /** A daily question answered (or cleared): the fields to save on today's check-in */
  onAnswer: (patch: Record<string, unknown>) => void;
  onLogSymptoms: () => void; onOpenHealth: () => void;
}) {
  const otherSleep = sleep > 0 && !SLEEP_HOURS.includes(sleep);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const commitSleep = () => {
    const value = Number(draft);
    if (draft.trim() && Number.isFinite(value) && value >= 0 && value <= 24) onSleep(Math.round(value * 2) / 2);
    setTyping(false);
  };

  const answered = answeredCount(answers);
  const moodName = MOOD_NAMES[mood - 1] ?? MOOD_WORD_NAMES[mood] ?? '';
  const flowName = FLOWS.find(each => each.value === flow)?.label ?? (flow ? flow[0].toUpperCase() + flow.slice(1) : '');
  const states = {
    water: `${water} of ${WATER_GOAL}`,
    sleep: sleep > 0 ? hours(sleep) : 'Not logged',
    mood: moodName || 'Not logged',
    cycle: flowName,
    questions: `${answered} of ${WELLNESS_QUESTIONS.length}`,
  };
  const total = 3 + (showCycle ? 1 : 0) + WELLNESS_QUESTIONS.length;
  const done = (water > 0 ? 1 : 0) + (sleep > 0 ? 1 : 0) + (mood > 0 ? 1 : 0) + (showCycle && flow ? 1 : 0) + answered;

  return (
    <Root>
      <div className="layout">
        <div>
          <div className="four">
            <Card title="Water" label="Water" state={states.water} color="var(--w-water)"
              icon={<svg width="16" height="22" viewBox="0 0 20 28" fill="none"><path d="M3 2.5h14l-2 23H5z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>}>
              <div className="glasses" role="group" aria-label="Glasses of water">
                {Array.from({ length: Math.max(WATER_GOAL, water) }, (_, i) => i + 1).slice(0, 16).map(n => (
                  // A glass counts up to it; the last one counted takes it back
                  <button key={n} type="button" className="glass" aria-pressed={n <= water}
                    aria-label={n === water ? `Take back glass ${n}` : `${n} glass${n === 1 ? '' : 'es'} of water`}
                    onClick={() => onWater(n === water ? n - 1 : n)}>
                    <svg width="22" height="30" viewBox="0 0 20 28" fill="none" aria-hidden="true">
                      {n <= water && <path d="M4.4 10h11.2l-1.3 15H5.7z" fill="currentColor" opacity="0.45" />}
                      <path d="M3 2.5h14l-2 23H5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    </svg>
                  </button>
                ))}
              </div>
              <button type="button" className="opt wide add-glass" onClick={() => onWater(water + 1)}>Log Glass</button>
            </Card>

            <Card title="Sleep" label="Sleep" state={states.sleep} color="var(--w-sleep)" icon={<MaterialIcon $size={22}>bed</MaterialIcon>}>
              <div className="row" role="group" aria-label="Hours last night" style={{ marginTop: 24 }}>
                {SLEEP_HOURS.map(h => (
                  <button key={h} type="button" className="opt" aria-pressed={sleep === h} aria-label={`${h} hours`}
                    onClick={() => { setTyping(false); onSleep(sleep === h ? 0 : h); }}>{h}h</button>
                ))}
              </div>
              {typing ? (
                <form className="sleep-other" onSubmit={event => { event.preventDefault(); commitSleep(); }}>
                  <input autoFocus type="number" inputMode="decimal" min={0} max={24} step={0.5} value={draft} data-underline="" aria-label="Hours slept"
                    onChange={event => setDraft(event.target.value)} onBlur={commitSleep}
                    onKeyDown={event => { if (event.key === 'Escape') setTyping(false); }} />
                  <span>hours</span>
                </form>
              ) : (
                <button type="button" className="opt wide" style={{ marginTop: 8 }} aria-pressed={otherSleep}
                  aria-label={otherSleep ? `${sleep} hours. Change` : 'Another number of hours'}
                  onClick={() => { setDraft(otherSleep ? String(sleep) : ''); setTyping(true); }}>
                  {otherSleep ? `${sleep}h` : 'Other'}
                </button>
              )}
            </Card>

            <Card title="Mood" label="Mood" state={states.mood} color="var(--w-mood)" icon={<MoodFace name="sentiment_satisfied" />}>
              <div className="row" role="group" aria-label="Mood, 1 to 5" style={{ marginTop: 24 }}>
                {MOOD_NAMES.map((name, i) => (
                  <button key={name} type="button" className="opt face" aria-pressed={mood === i + 1} aria-label={`${i + 1}: ${name}`} title={name}
                    onClick={() => onMood(mood === i + 1 ? 0 : i + 1)}><MoodFace name={MOOD_FACES[i]} /></button>
                ))}
              </div>
              <div className="ends" aria-hidden="true"><span>Rough</span><span>Great</span></div>
            </Card>

            {showCycle && (
              <Card title="Cycle" label="Cycle" state={states.cycle} color="var(--w-cycle)" icon={<MaterialIcon $size={22}>water_drop</MaterialIcon>}>
                <div className="stack" style={{ marginTop: 24 }}>
                  <button type="button" className="opt wide period" aria-pressed={!!flow} onClick={() => onFlow(flow ? '' : 'medium')}>
                    {flow ? 'Period day' : 'Period started'}
                  </button>
                  {flow && (
                    <div className="row" role="group" aria-label="Flow" style={{ justifyContent: 'center' }}>
                      {FLOWS.map(each => (
                        <button key={each.value} type="button" className="opt" style={{ width: 'auto', height: 40, padding: '0 14px', borderRadius: 10, fontSize: 14 }}
                          aria-pressed={flow === each.value || (each.value === 'light' && flow === 'spotting')}
                          aria-label={each.name} title={each.name} onClick={() => onFlow(each.value)}>{each.label}</button>
                      ))}
                    </div>
                  )}
                  <button type="button" className="opt wide" onClick={onLogSymptoms}>Log symptoms</button>
                </div>
                {cycleNote && <p className="note">{cycleNote}</p>}
              </Card>
            )}
          </div>

          <section className="card questions" aria-label="Daily questions">
            <div className="q-head">
              <h2>Daily questions</h2>
              <div className="count">
                <span>{answered} of {WELLNESS_QUESTIONS.length} answered</span>
                <span className="bar" aria-hidden="true"><i style={{ width: `${(answered / WELLNESS_QUESTIONS.length) * 100}%` }} /></span>
              </div>
            </div>
            <div className="q-grid">
              {WELLNESS_QUESTIONS.map(q => (q.kind === 'woke' ? (
                <div key="woke" className="q" role="group" aria-label={q.label}>
                  <h3>{q.label}</h3>
                  <div className="row">
                    {WOKE.map((word, n) => (
                      // Tapping the chosen answer again clears it
                      <button key={word} type="button" className="opt" aria-pressed={answers.wokeTimes === n}
                        onClick={() => onAnswer(answers.wokeTimes === n ? { wokeTimes: null, wokeAtNight: null } : { wokeTimes: n, wokeAtNight: n > 0 })}>{word}</button>
                    ))}
                  </div>
                </div>
              ) : (
                <div key={q.key} className="q" role="group" aria-label={q.label}>
                  <h3>{q.label}</h3>
                  <div className="row">
                    {[1, 2, 3, 4, 5].map(n => (
                      <button key={n} type="button" className="opt" aria-pressed={answers[q.key] === n}
                        aria-label={n === 1 ? `1: ${q.low}` : n === 5 ? `5: ${q.high}` : String(n)}
                        onClick={() => onAnswer({ [q.key]: answers[q.key] === n ? 0 : n })}>{n}</button>
                    ))}
                  </div>
                  <div className="ends" aria-hidden="true"><span>{q.low}</span><span>{q.high}</span></div>
                </div>
              )))}
            </div>
          </section>
        </div>

        <aside className="side" aria-label="Today’s check-in so far">
          <div className="card done">
            <div className="ring-row">
              <Ring done={done} total={total} />
              <div>
                <div className="big">{done} of {total}</div>
                <div className="small">check-ins done today</div>
              </div>
            </div>
            <div className="line"><i style={{ background: 'var(--w-water)' }} /><span>Water</span><span>{states.water}</span></div>
            <div className="line"><i style={{ background: 'var(--w-sleep)' }} /><span>Sleep</span><span>{states.sleep}</span></div>
            <div className="line"><i style={{ background: 'var(--w-mood)' }} /><span>Mood</span><span>{states.mood}</span></div>
            {showCycle && <div className="line"><i style={{ background: 'var(--w-cycle)' }} /><span>Cycle</span><span>{states.cycle}</span></div>}
            <div className="line"><i style={{ background: 'var(--w-questions)' }} /><span>Daily questions</span><span>{states.questions}</span></div>
          </div>

          <div className="card trends">
            <h3>Trends</h3>
            {trends.days < 3 ? (
              <p>After three days of check-ins, sleep, mood and water trends show up here.</p>
            ) : (<>
              <p>Your averages over the last 7 days.</p>
              <div className="line"><i style={{ background: 'var(--w-sleep)' }} /><span>Sleep</span><span>{trends.sleep === null ? 'Not logged' : `${round1(trends.sleep)} h a night`}</span></div>
              <div className="line"><i style={{ background: 'var(--w-mood)' }} /><span>Mood</span><span>{trends.mood === null ? 'Not logged' : `${round1(trends.mood)} of 5`}</span></div>
              <div className="line" style={{ marginBottom: 12 }}><i style={{ background: 'var(--w-water)' }} /><span>Water</span><span>{trends.water === null ? 'Not logged' : `${round1(trends.water)} of ${WATER_GOAL} glasses`}</span></div>
            </>)}
            <button type="button" className="link" onClick={onOpenHealth}>Open Health</button>
          </div>
        </aside>
      </div>
    </Root>
  );
}
