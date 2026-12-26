import { wokeTimesOf } from '../../utils/dailyInventory.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import styled from 'styled-components';
import { WellnessPanel, WATER_GOAL, SLEEP_GOAL, MOODS, type FlowIntensity } from '../molecules/WellnessPanel.js';
import { MoodFace } from '../atoms/MoodFace.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { WidgetHead } from '../../styles/widgetHead.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import { DayInventory, type DayInventoryValues } from '../molecules/DayInventory.js';
import { WellnessPage, type WellnessAnswers, type WellnessTrends } from '../molecules/WellnessPage.js';
import { addDays } from '../../utils/planner.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useUIStore } from '../../stores/uiStore.js';
import { entries as entriesApi } from '../../services/api.js';
import { isCheckInFor, findCheckIn, ensureWellnessTopic } from '../../services/wellnessCheckIn.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { predictNextPeriod } from '../../utils/cyclePrediction.js';
import { moodFields, moodOf } from '../../utils/moodFields.js';

type Flow = FlowIntensity;

/* ── Component ── */

/**
 * Today's wellness check-in (the shared WellnessPanel) — water, sleep, mood
 * and period flow, with the next expected period; on both dashboards,
 * "Your day" under it (DayInventory: rested, woke in the night,
 * ate, work day, social time, procrastinated). Saves the same `wellness-checkin` entry the journal edits
 * (debounced 600ms, optimistic store updates), so values stay in sync both
 * ways.
 */

/* The home dashboard's wellness card: one row of three — Water, Sleep, Mood — each an icon over its word
   (or what's logged), rules between. Tapping one opens it over the whole row with its choices (the
   glasses, the hours, the faces), the others out of sight; only choosing closes it again (no ×).
   Your day's questions stay under the row, in their own bar that opens and closes */
const Summary = styled.div`
  container-type: inline-size;
  font-family: var(--font-sans);
  .row { display: flex; align-items: stretch; min-height: 64px; }
  .row > * + * { margin-left: 12px; padding-left: 12px; border-left: 1px solid var(--border-subtle); }
  /* Closed: the icon over its word */
  .item { flex: 1 1 0; min-width: 44px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding-block: 4px; border-block: none; border-right: none; background: none; font: inherit; font-size: 14px; color: var(--text-secondary); cursor: pointer; white-space: nowrap; }
  .item > :first-child { display: grid; place-items: center; height: 26px; font-size: 22px; color: var(--text-muted); }
  .item[data-set] > :first-child { color: var(--color-accent-soft); }
  .item:hover { color: var(--text-primary); }
  /* With one open, it takes the whole row: the others are out of sight until it closes */
  .row[data-open] > .item { display: none; }
  .row[data-open] > * { margin-left: 0; padding-left: 0; border-left: none; }
  /* Open: the choices across the row, then a line of text. No × — it closes when a choice is made */
  .open { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; justify-content: center; }
  .open > div { min-width: 0; }
  .choices { display: flex; align-items: center; justify-content: space-between; gap: 2px; }
  .note { margin: 4px 0 0; font-size: 14px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .glass, .face, .moon { flex: 0 1 auto; min-width: 0; display: grid; place-items: center; padding: 0; border: none; background: none; cursor: pointer; }
  .glass { height: 34px; color: var(--control-border); }
  .glass[aria-pressed="true"] { color: var(--color-accent-fill, var(--color-accent)); }
  .face { height: 34px; font-size: 26px; color: var(--text-muted); }
  .face[aria-pressed="true"] { color: var(--color-accent); }
  .moon { flex: 1 1 0; height: 34px; color: var(--control-border); }
  .moon[aria-pressed="true"] { color: var(--color-accent-fill, var(--color-accent)); }
  .glass:hover, .face:hover, .moon:hover { color: var(--color-accent-soft); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
  .glass svg { width: 100%; max-width: 20px; height: auto; }
  .glass { flex: 1 1 0; }
  /* Cycle's choices: none, then one, two and three drops */
  .flow { flex: 0 1 auto; min-width: 0; display: flex; align-items: center; height: 34px; padding: 0 2px; border: none; background: none; color: var(--text-muted); cursor: pointer; }
  .flow[aria-pressed="true"] { color: var(--color-accent); }
  .flow:hover { color: var(--color-accent-soft); }
  /* Your day, under the row: flush with the card's sides, ruled off from the row */
  .day { --cell-x: 0px; margin-top: 14px; border-top: 1px solid var(--border-subtle); }
`;

/** Cycle's choices, as on the check-in's strip (a day logged as Spotting lights the one drop) */
const FLOW_CHOICES: { value: Flow; drops: number; label: string }[] = [
  { value: '', drops: 0, label: 'None' }, { value: 'light', drops: 1, label: 'Light' },
  { value: 'medium', drops: 2, label: 'Medium' }, { value: 'heavy', drops: 3, label: 'Heavy' },
];

/** Sleep's choices: a moon an hour, ten of them (half hours are set on the Health dashboard or in the journal) */
const SLEEP_MOONS = 10;

/** A tumbler: an outline, with water in it once drunk */
function Glass({ full }: { full: boolean }) {
  return (
    <svg width="20" height="28" viewBox="0 0 20 28" fill="none" aria-hidden="true">
      {full && <path d="M4.4 10h11.2l-1.3 15H5.7z" fill="currentColor" opacity="0.35" />}
      <path d="M3 2.5h14l-2 23H5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

/** `titled` (home dashboard): a section with its title row, the strip flat under it — the widget card
 *  around it is the panel */
/** `summary`: the home dashboard's card — one row (Water, Sleep, Mood, Cycle), each stretching across it with
 *  its choices, over the Daily questions. `panel`: the Health dashboard's — the four-cell strip in a foldable panel */
/** `page`: the dashboard's tab view — the four as cards to tap, a card a daily question, and at the side
 *  how much of today is done and the week's trends (molecules/WellnessPage) */
export function WellnessCheckIn({ title, variant, onLogSymptoms, onOpenHealth }: {
  title?: string; variant: 'summary' | 'panel' | 'page';
  /** `page` only: Cycle's Log symptoms, and Trends' Open Health */
  onLogSymptoms?: () => void; onOpenHealth?: () => void;
}) {
  const { encryptPost, encryptNewPost } = useEncryption();
  const decryptedEntries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  const updateDecryptedEntry = useEntriesStore(s => s.updateDecryptedEntry);
  const today = toDateStr(new Date());
  // Folded: which of the three is open (its choices under the row)
  const [picking, setPicking] = useState<'water' | 'sleep' | 'mood' | 'cycle' | null>(null);
  // Keyboard focus follows it: into the choices when one opens, back to its item once a choice closes it
  // (the item's button is replaced by its choices, so focus would otherwise be dropped)
  const summaryRowRef = useRef<HTMLDivElement>(null);
  const lastPickingRef = useRef<typeof picking>(null);
  useEffect(() => {
    const row = summaryRowRef.current;
    if (!row) return;
    if (picking) {
      lastPickingRef.current = picking;
      row.querySelector<HTMLElement>('.open button')?.focus();
    } else if (lastPickingRef.current) {
      row.querySelector<HTMLElement>(`[data-item="${lastPickingRef.current}"]`)?.focus();
      lastPickingRef.current = null;
    }
  }, [picking]);

  // Derived from the store — reactive to journal edits
  const entry = useMemo(
    () => decryptedEntries.find(e => isCheckInFor(e.metadata as Record<string, unknown>, today)) ?? null,
    [decryptedEntries, today],
  );
  const stored = useMemo(
    () => (entry ? ((entry.metadata as Record<string, unknown>)._customFields as Record<string, unknown>) ?? {} : null),
    [entry],
  );

  // Pending values — used only until the first entry exists
  const [pendingWater, setPendingWater] = useState(0);
  const [pendingMood, setPendingMood] = useState(0);
  const [pendingSleep, setPendingSleep] = useState(0);
  const [pendingFlow, setPendingFlow] = useState<Flow>('');
  const [pendingDay, setPendingDay] = useState<Partial<DayInventoryValues>>({});

  const water = stored ? (Number(stored.waterGlasses) || 0) : pendingWater;
  const sleep = stored ? (Number(stored.sleepHours) || 0) : pendingSleep;
  const flow = stored ? ((stored.flowIntensity as Flow) || '') : pendingFlow;
  const mood = stored ? moodOf(stored) : pendingMood;
  // The rest of the daily inventory ("Your day")
  const day: DayInventoryValues = stored
    ? {
        sleepQuality: Number(stored.sleepQuality) || 0,
        wokeAtNight: typeof stored.wokeAtNight === 'boolean' ? stored.wokeAtNight : null,
        dreamed: typeof stored.dreamed === 'boolean' ? stored.dreamed : null,
        eating: (stored.eating as DayInventoryValues['eating']) || '',
        workDay: Number(stored.workDay) || 0,
        social: Number(stored.social) || 0,
        procrastination: Number(stored.procrastination) || 0,
        stress: Number(stored.stress) || 0,
        notes: typeof stored.notes === 'string' ? stored.notes : '',
      }
    : { sleepQuality: 0, wokeAtNight: null, dreamed: null, eating: '', workDay: 0, social: 0, procrastination: 0, stress: 0, notes: '', ...pendingDay };

  // The page's own questions: the answers it shares with Your day (rested, woke, stress, social) and its own
  const more = (stored ?? pendingDay) as Record<string, unknown>;
  const answers: WellnessAnswers = {
    sleepQuality: day.sleepQuality ?? 0,
    wokeTimes: wokeTimesOf(day.wokeAtNight, more.wokeTimes),
    energy: Number(more.energy) || 0, stress: day.stress ?? 0, focus: Number(more.focus) || 0,
    pain: Number(more.pain) || 0, appetite: Number(more.appetite) || 0, social: day.social ?? 0,
  };

  // The last seven days' check-ins, averaged (the page's Trends; today's live values included)
  const trends = useMemo<WellnessTrends>(() => {
    if (variant !== 'page') return { days: 0, sleep: null, mood: null, water: null };
    const from = addDays(today, -6);
    const byDay = new Map<string, { sleep: number; mood: number; water: number }>();
    for (const e of decryptedEntries) {
      const meta = e.metadata as Record<string, unknown>;
      if (meta._widgetType !== 'wellness-checkin') continue;
      const cf = (meta._customFields as Record<string, unknown>) ?? {};
      if (typeof cf.date !== 'string' || cf.date < from || cf.date > today) continue;
      const score = Number(cf.moodScore) || 0;
      byDay.set(cf.date, { sleep: Number(cf.sleepHours) || 0, mood: score >= 1 && score <= 5 ? score : 0, water: Number(cf.waterGlasses) || 0 });
    }
    const days = [...byDay.values()];
    const average = (key: 'sleep' | 'mood' | 'water') => {
      const set = days.map(each => each[key]).filter(value => value > 0);
      return set.length ? set.reduce((sum, value) => sum + value, 0) / set.length : null;
    };
    return { days: days.length, sleep: average('sleep'), mood: average('mood'), water: average('water') };
  }, [decryptedEntries, today, variant]);

  // Next period from every logged check-in, with today's live value overlaid
  const prediction = useMemo(() => {
    const days = decryptedEntries.flatMap(e => {
      const meta = e.metadata as Record<string, unknown>;
      if (meta._widgetType !== 'wellness-checkin') return [];
      const cf = (meta._customFields as Record<string, unknown>) ?? {};
      return typeof cf.date === 'string' ? [{ date: cf.date, period: !!cf.periodToday }] : [];
    });
    return predictNextPeriod([...days, { date: today, period: flow !== '' }]);
  }, [decryptedEntries, today, flow]);

  const entryIdRef = useRef<number | null>(null);
  useEffect(() => { if (entry) entryIdRef.current = entry.id; }, [entry]);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Leaving the page with a change still waiting (a tap less than 600ms ago) saves
  // it now. Deferred a tick: the notes box hands over what's typed in its own
  // unmount, which runs after this one, and both go in the one save
  useEffect(() => () => {
    setTimeout(() => {
      if (!debounceRef.current) return;
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
      void doSaveRef.current();
    }, 0);
  }, []);
  const latestRef = useRef({ water: 0, sleep: 0, flow: '' as Flow, mood: 0, extra: {} as Partial<DayInventoryValues> });

  const wellnessTopicId = useMemo(
    () => allTopics.find(t => t.name.toLowerCase() === 'wellness')?.id ?? null,
    [allTopics],
  );

  // doSaveRef — the debounce timer always calls the latest version (no stale closures)
  const doSaveRef = useRef<() => Promise<void>>(async () => {});
  doSaveRef.current = async () => {
    const { water: w, sleep: s, flow: f, mood: m, extra } = latestRef.current;
    // "Your day" answers are written once; after that they live on the entry
    latestRef.current = { ...latestRef.current, extra: {} };
    // Scan the store directly in case the effect hasn't synced the id yet (prevents duplicates)
    if (!entryIdRef.current) {
      const existing = findCheckIn(today);
      if (existing) entryIdRef.current = existing.id;
    }
    let topicId = wellnessTopicId;
    if (!topicId) {
      try { topicId = await ensureWellnessTopic(); } catch { topicId = null; }
    }
    const prevCf = entryIdRef.current
      ? ((useEntriesStore.getState().decryptedEntries.find(e => e.id === entryIdRef.current)?.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown> | undefined) ?? {}
      : {};
    const metadata: Record<string, unknown> = {
      _widgetType: 'wellness-checkin',
      _customFields: {
        sleepQuality: 0, ...prevCf, ...extra,
        date: today, waterGlasses: w, waterGoal: WATER_GOAL, ...moodFields(m), sleepHours: s,
        periodToday: f !== '', flowIntensity: f,
      },
    };
    if (topicId) metadata._taxonomyId = topicId;
    try {
      const existingId = entryIdRef.current;
      const encrypted = existingId
        ? { ...(await encryptPost(existingId, '', metadata)), id: existingId }
        : await encryptNewPost('', metadata);
      const payload = {
        id: encrypted.id,
        contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
        metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
        isEncrypted: true as const,
        taxonomyIds: topicId ? [topicId] : [] as number[],
      };
      if (existingId) {
        await entriesApi.update(existingId, payload);
        // Changes made while this save was on its way are already in the store
        // (optimistic) — keep them rather than putting back what was sent
        const nowMeta = useEntriesStore.getState().decryptedEntries.find(e => e.id === existingId)?.metadata as Record<string, unknown> | undefined;
        const nowCf = (nowMeta?._customFields as Record<string, unknown> | undefined) ?? {};
        updateDecryptedEntry(existingId, {
          content: '',
          metadata: { ...metadata, _customFields: { ...(metadata._customFields as Record<string, unknown>), ...nowCf } },
        });
      } else {
        const result = await entriesApi.create(payload);
        const id = result.id as number;
        entryIdRef.current = id;
        const created = new Date(result.createdAt as string);
        addDecryptedEntry({ id, content: '', metadata, isEncrypted: true, createdAt: created, updatedAt: created });
      }
    } catch (err) {
      console.error('Failed to save wellness check-in:', err);
    }
  };

  const scheduleSave = (next: Partial<{ water: number; sleep: number; flow: Flow; mood: number; extra: Partial<DayInventoryValues> }>) => {
    latestRef.current = { water, sleep, flow, mood, ...next, extra: { ...(entry ? {} : pendingDay), ...latestRef.current.extra, ...next.extra } };
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => { debounceRef.current = null; void doSaveRef.current(); }, 600);
  };

  const optimistic = (updates: Record<string, unknown>) => {
    if (!entryIdRef.current) return;
    const e = useEntriesStore.getState().decryptedEntries.find(x => x.id === entryIdRef.current);
    if (!e) return;
    const meta = e.metadata as Record<string, unknown>;
    const cf = (meta._customFields as Record<string, unknown>) ?? {};
    updateDecryptedEntry(entryIdRef.current, { metadata: { ...meta, _customFields: { ...cf, ...updates } } });
  };

  const setWater = (v: number) => {
    if (entry) optimistic({ waterGlasses: v }); else setPendingWater(v);
    scheduleSave({ water: v });
  };

  const setMood = (v: number) => {
    if (entry) optimistic(moodFields(v)); else setPendingMood(v);
    scheduleSave({ mood: v });
  };

  const setSleep = (v: number) => {
    if (entry) optimistic({ sleepHours: v }); else setPendingSleep(v);
    scheduleSave({ sleep: v });
  };

  const setFlow = (v: Flow) => {
    if (entry) optimistic({ periodToday: v !== '', flowIntensity: v }); else setPendingFlow(v);
    scheduleSave({ flow: v });
  };

  const setDay = (patch: Partial<DayInventoryValues>) => {
    if (entry) optimistic(patch); else setPendingDay(p => ({ ...p, ...patch }));
    scheduleSave({ extra: patch });
  };

  const nextPeriod = prediction
    ? `Estimated: ${new Date(`${prediction.next}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}${prediction.next < today ? ' (late)' : ''}`
    : 'Log a period day to estimate the next';

  // Settings → Features → Cycle tracking: off hides the Cycle cell
  const cycleTracking = useUIStore(s => s.cycleTrackingEnabled);
  const heading = title ?? 'Wellness check-in';

  // The dashboard's tab view: the check-in as a page
  if (variant === 'page') return (
    <WellnessPage
      water={water} sleep={sleep} mood={mood} flow={flow}
      onWater={setWater} onSleep={setSleep} onMood={setMood} onFlow={setFlow}
      showCycle={cycleTracking} cycleNote={prediction ? nextPeriod : ''}
      answers={answers} trends={trends}
      onAnswer={patch => setDay(patch as Partial<DayInventoryValues>)}
      onLogSymptoms={onLogSymptoms ?? (() => {})} onOpenHealth={onOpenHealth ?? (() => {})}
    />
  );

  // The Health dashboard: the strip in a panel with its title, folded by its chevron
  if (variant === 'panel') return (
    <DashPanel aria-label={heading}>
      <DashPanelHead title={heading} />
      <WellnessPanel
        water={water} sleep={sleep} mood={mood} flow={flow}
        onWater={setWater} onSleep={setSleep} onMood={setMood} onFlow={setFlow}
        cycleNote={nextPeriod}
        showCycle={cycleTracking}
        strip flat
        footer={<DayInventory values={day} onChange={setDay} inside />}
      />
    </DashPanel>
  );

  // The home dashboard's card: one row of items, each opening its choices across the row
  const face = MOODS.find(m => m.value === mood);
  const flowWord = flow ? flow[0].toUpperCase() + flow.slice(1) : '';
  /** A choice was made: saved, and the row closes again */
  const choose = (save: () => void) => () => { save(); setPicking(null); };
  type SummaryItem = {
    key: NonNullable<typeof picking>;
    /** Closed: its icon over its word (or what's logged), and how a screen reader names it */
    icon: ReactNode; word: string; name: string; set: boolean;
    /** Open: the group's name, its choices in one line and the line of text under them */
    group: string; choices: ReactNode; note: string;
  };
  const items: SummaryItem[] = [
    {
      key: 'water', set: water > 0, icon: <span><Glass full={water > 0} /></span>,
      word: water > 0 ? `${water} of ${WATER_GOAL}` : 'Water', name: `Water: ${water} of ${WATER_GOAL} glasses`,
      group: 'Glasses of water', note: `${water} of ${WATER_GOAL} glasses`,
      // A glass counts up to it; the last one counted takes it back
      choices: Array.from({ length: Math.max(WATER_GOAL, water) }, (_, i) => i + 1).map(n => (
        <button key={n} type="button" className="glass" aria-pressed={n <= water}
          aria-label={n === water ? `Take back glass ${n}` : `${n} glass${n === 1 ? '' : 'es'} of water`}
          onClick={choose(() => setWater(n === water ? n - 1 : n))}>
          <Glass full={n <= water} />
        </button>
      )),
    },
    {
      key: 'sleep', set: sleep > 0, icon: <MaterialIcon $size={22} aria-hidden="true">bed</MaterialIcon>,
      word: sleep > 0 ? `${sleep} h` : 'Sleep', name: sleep > 0 ? `Sleep: ${sleep} hours` : 'Sleep',
      group: 'Hours of sleep', note: `${sleep} of ${SLEEP_GOAL} hours`,
      // A moon an hour: tap one to count up to it, the last one counted to take it back
      choices: Array.from({ length: Math.max(SLEEP_MOONS, Math.ceil(sleep)) }, (_, i) => i + 1).map(h => (
        <button key={h} type="button" className="moon" aria-pressed={h <= sleep}
          aria-label={h === sleep ? `Take back hour ${h}` : `${h} hour${h === 1 ? '' : 's'} of sleep`} title={`${h} h`}
          onClick={choose(() => setSleep(h === sleep ? h - 1 : h))}>
          <MaterialIcon $size={20} aria-hidden="true">bedtime</MaterialIcon>
        </button>
      )),
    },
    {
      key: 'mood', set: !!face, icon: <span><MoodFace name={face?.icon ?? 'sentiment_satisfied'} /></span>,
      word: face ? face.label : 'Mood', name: face ? `Mood: ${face.label}` : 'Mood',
      group: 'Mood', note: face ? face.label : 'How are you feeling?',
      choices: MOODS.map(m => (
        <button key={m.value} type="button" className="face" aria-pressed={mood === m.value} aria-label={m.label} title={m.label}
          onClick={choose(() => setMood(m.value))}>
          <MoodFace name={m.icon} />
        </button>
      )),
    },
    // Cycle (while cycle tracking is on in Settings → Features)
    ...(cycleTracking ? [{
      key: 'cycle' as const, set: !!flow, icon: <MaterialIcon $size={22} aria-hidden="true">water_drop</MaterialIcon>,
      word: flow ? flowWord : 'Cycle', name: flow ? `Cycle: ${flowWord}` : 'Cycle',
      group: 'Cycle', note: nextPeriod,
      choices: FLOW_CHOICES.map(f => (
        <button key={f.value || 'none'} type="button" className="flow" aria-label={`Cycle: ${f.label}`} title={f.label}
          aria-pressed={flow === f.value || (f.value === 'light' && flow === 'spotting')}
          onClick={choose(() => setFlow(f.value))}>
          {f.drops === 0
            ? <MaterialIcon $size={20} aria-hidden="true">format_color_reset</MaterialIcon>
            : Array.from({ length: f.drops }, (_, i) => <MaterialIcon key={i} $size={18} aria-hidden="true">water_drop</MaterialIcon>)}
        </button>
      )),
    }] : []),
  ];
  return (
    <section aria-label={heading}>
      <WidgetHead>
        <div className="title">
          <MaterialIcon $size={24} aria-hidden="true">favorite</MaterialIcon>
          <h2>{heading}</h2>
        </div>
      </WidgetHead>
      <Summary>
        {/* Choosing closes the open item; so does Escape */}
        <div className="row" ref={summaryRowRef} data-open={picking ? '' : undefined}
          onKeyDown={e => { if (e.key === 'Escape' && picking) { e.preventDefault(); setPicking(null); } }}>
          {items.map(it => (picking === it.key ? (
            <div key={it.key} className="open" role="group" aria-label={it.group}>
              <div>
                <div className="choices">{it.choices}</div>
                <p className="note">{it.note}</p>
              </div>
            </div>
          ) : (
            <button key={it.key} type="button" className="item" data-item={it.key} data-set={it.set ? '' : undefined}
              aria-label={it.name} onClick={() => setPicking(it.key)}>
              {it.icon}{it.word}
            </button>
          )))}
        </div>
        {/* The day's questions stay under the row, in their own bar */}
        <div className="day"><DayInventory values={day} onChange={setDay} inside accordion /></div>
      </Summary>
    </section>
  );
}
