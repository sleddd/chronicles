import { useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import { WellnessPanel, WATER_GOAL, SLEEP_GOAL, MOODS, type FlowIntensity } from '../molecules/WellnessPanel.js';
import { MoodFace } from '../atoms/MoodFace.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { WidgetHead } from '../../styles/widgetHead.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import { DayInventory, type DayInventoryValues } from '../molecules/DayInventory.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { useUIStore } from '../../stores/uiStore.js';
import { entries as entriesApi, topics as topicsApi } from '../../services/api.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { predictNextPeriod } from '../../utils/cyclePrediction.js';
import { moodFields, moodOf } from '../../utils/moodFields.js';

type Flow = FlowIntensity;

/* ── Helpers ── */

function isTodaysCheckIn(meta: Record<string, unknown>, day: string): boolean {
  if (meta._widgetType !== 'wellness-checkin') return false;
  const cf = meta._customFields as Record<string, unknown> | undefined;
  return cf?.date === day;
}

/* ── Component ── */

/**
 * Today's wellness check-in (the shared WellnessPanel) — water, sleep, mood
 * and period flow, with the next expected period; on both dashboards,
 * "Your day" under it (DayInventory: rested, woke in the night,
 * ate, work day, social time, procrastinated). Saves the same `wellness-checkin` entry the journal edits
 * (debounced 600ms, optimistic store updates), so values stay in sync both
 * ways.
 */
/* The home dashboard's title row (the widget card styles its h2 and draws its fold arrow and grip) */
const TitleRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
  h2 { margin: 0; }
`;

/* The titled card: the widget card's own padding is the room under it — Your day's bar (its last
   row) adds none of its own */
const Titled = styled.section`
  /* …and less of the card's padding under it, too */
  margin-bottom: -16px;
  & [role='region'][aria-label='Your day'] > button:first-child { padding-bottom: 0; }
`;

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
/** `summary` (with `titled`, the home dashboard's card): one row — Water, Sleep, Mood, each stretching across it with its choices — over Your day's bar */
export function WellnessCheckIn({ title, quad, bare, strip, foldable, titled, summary }: { title?: string; quad?: boolean; bare?: boolean; strip?: boolean; foldable?: boolean; titled?: boolean; summary?: boolean } = {}) {
  const { encryptPost, encryptNewPost } = useEncryption();
  const decryptedEntries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const setTopics = useEntriesStore(s => s.setTopics);
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  const updateDecryptedEntry = useEntriesStore(s => s.updateDecryptedEntry);
  const today = toDateStr(new Date());
  // Folded: which of the three is open (its choices under the row)
  const [picking, setPicking] = useState<'water' | 'sleep' | 'mood' | 'cycle' | null>(null);

  // Derived from the store — reactive to journal edits
  const entry = useMemo(
    () => decryptedEntries.find(e => isTodaysCheckIn(e.metadata as Record<string, unknown>, today)) ?? null,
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
      const existing = useEntriesStore.getState().decryptedEntries
        .find(e => isTodaysCheckIn(e.metadata as Record<string, unknown>, today));
      if (existing) entryIdRef.current = existing.id;
    }
    let topicId = wellnessTopicId;
    if (!topicId) {
      try {
        const created = await topicsApi.create({ name: 'Wellness', icon: 'heart' });
        setTopics([...useEntriesStore.getState().allTopics, created]);
        topicId = created.id;
      } catch { topicId = null; }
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
    ? (strip
      // The strip (both dashboards): short, beside the word Cycle
      ? `Estimated: ${new Date(`${prediction.next}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}${prediction.next < today ? ' (late)' : ''}`
      : `Next period est. ${new Date(`${prediction.next}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}${prediction.next < today ? ' (late)' : ''}`)
    : 'Log a period day to estimate the next';

  // Settings → Features → Cycle tracking: off hides the Cycle cell
  const cycleTracking = useUIStore(s => s.cycleTrackingEnabled);
  const panel = (
    <WellnessPanel
      water={water} sleep={sleep} mood={mood} flow={flow}
      onWater={setWater} onSleep={setSleep} onMood={setMood} onFlow={setFlow}
      cycleNote={nextPeriod}
      showCycle={cycleTracking}
      compact={!quad && !strip}
      strip={strip}
      flat={strip && (foldable || titled)}
      quad={!strip && quad && (bare || foldable || !title)}
      row={!strip && !!title && !bare && !foldable}
      smallFaces={bare}
      footer={<DayInventory values={day} onChange={setDay} inside />}
    />
  );
  // Titled (the home dashboard's widget card): its title row, then the strip
  if (titled && summary) {
    const goal = Math.max(WATER_GOAL, water);
    const face = MOODS.find(m => m.value === mood);
    const flowWord = flow ? flow[0].toUpperCase() + flow.slice(1) : '';
    return (
      <section aria-label={title ?? 'Wellness check-in'}>
        <WidgetHead>
          <div className="title">
            <MaterialIcon $size={24} aria-hidden="true">favorite</MaterialIcon>
            <h2>{title ?? 'Wellness check-in'}</h2>
          </div>
        </WidgetHead>
        <Summary>
          <div className="row" data-open={picking ? '' : undefined}>
            {picking === 'water' ? (
              <div className="open" role="group" aria-label="Glasses of water">
                <div>
                  {/* A glass counts up to it; the last one counted takes it back. Choosing closes it */}
                  <div className="choices">
                    {Array.from({ length: goal }, (_, i) => i + 1).map(n => (
                      <button key={n} type="button" className="glass" aria-pressed={n <= water}
                        aria-label={n === water ? `Take back glass ${n}` : `${n} glass${n === 1 ? '' : 'es'} of water`}
                        onClick={() => { setWater(n === water ? n - 1 : n); setPicking(null); }}>
                        <Glass full={n <= water} />
                      </button>
                    ))}
                  </div>
                  <p className="note">{water} of {WATER_GOAL} glasses</p>
                </div>
              </div>
            ) : (
              <button type="button" className="item" data-set={water > 0 ? '' : undefined} aria-expanded={false}
                aria-label={`Water: ${water} of ${WATER_GOAL} glasses`} onClick={() => setPicking('water')}>
                <span><Glass full={water > 0} /></span>{water > 0 ? `${water} of ${WATER_GOAL}` : 'Water'}
              </button>
            )}
            {picking === 'sleep' ? (
              <div className="open" role="group" aria-label="Hours of sleep">
                <div>
                  <div className="choices">
                    {/* A moon an hour: tap one to count up to it, the last one counted to take it back */}
                    {Array.from({ length: Math.max(SLEEP_MOONS, Math.ceil(sleep)) }, (_, i) => i + 1).map(h => (
                      <button key={h} type="button" className="moon" aria-pressed={h <= sleep}
                        aria-label={h === sleep ? `Take back hour ${h}` : `${h} hour${h === 1 ? '' : 's'} of sleep`} title={`${h} h`}
                        onClick={() => { setSleep(h === sleep ? h - 1 : h); setPicking(null); }}>
                        <MaterialIcon $size={20} aria-hidden="true">bedtime</MaterialIcon>
                      </button>
                    ))}
                  </div>
                  <p className="note">{sleep} of {SLEEP_GOAL} hours</p>
                </div>
              </div>
            ) : (
              <button type="button" className="item" data-set={sleep > 0 ? '' : undefined} aria-expanded={false}
                aria-label={sleep > 0 ? `Sleep: ${sleep} hours` : 'Sleep'} onClick={() => setPicking('sleep')}>
                <MaterialIcon $size={22} aria-hidden="true">bed</MaterialIcon>{sleep > 0 ? `${sleep} h` : 'Sleep'}
              </button>
            )}
            {picking === 'mood' ? (
              <div className="open" role="group" aria-label="Mood">
                <div>
                  <div className="choices">
                    {MOODS.map(m => (
                      <button key={m.value} type="button" className="face" aria-pressed={mood === m.value} aria-label={m.label} title={m.label}
                        onClick={() => { setMood(m.value); setPicking(null); }}>
                        <MoodFace name={m.icon} />
                      </button>
                    ))}
                  </div>
                  <p className="note">{face ? face.label : 'How are you feeling?'}</p>
                </div>
              </div>
            ) : (
              <button type="button" className="item" data-set={face ? '' : undefined} aria-expanded={false}
                aria-label={face ? `Mood: ${face.label}` : 'Mood'} onClick={() => setPicking('mood')}>
                <span><MoodFace name={face?.icon ?? 'sentiment_satisfied'} /></span>{face ? face.label : 'Mood'}
              </button>
            )}
            {/* Cycle (while cycle tracking is on in Settings → Features) */}
            {cycleTracking && (picking === 'cycle' ? (
              <div className="open" role="group" aria-label="Cycle">
                <div>
                  <div className="choices">
                    {FLOW_CHOICES.map(f => {
                      const on = flow === f.value || (f.value === 'light' && flow === 'spotting');
                      return (
                        <button key={f.value || 'none'} type="button" className="flow" aria-pressed={on} aria-label={`Cycle: ${f.label}`} title={f.label}
                          onClick={() => { setFlow(f.value); setPicking(null); }}>
                          {f.drops === 0
                            ? <MaterialIcon $size={20} aria-hidden="true">format_color_reset</MaterialIcon>
                            : Array.from({ length: f.drops }, (_, i) => <MaterialIcon key={i} $size={18} aria-hidden="true">water_drop</MaterialIcon>)}
                        </button>
                      );
                    })}
                  </div>
                  <p className="note">{nextPeriod}</p>
                </div>
              </div>
            ) : (
              <button type="button" className="item" data-set={flow ? '' : undefined} aria-expanded={false}
                aria-label={flow ? `Cycle: ${flowWord}` : 'Cycle'} onClick={() => setPicking('cycle')}>
                <MaterialIcon $size={22} aria-hidden="true">water_drop</MaterialIcon>{flow ? flowWord : 'Cycle'}
              </button>
            ))}
          </div>
          {/* The day's questions stay under the row, in their own bar */}
          <div className="day"><DayInventory values={day} onChange={setDay} inside accordion /></div>
        </Summary>
      </section>
    );
  }
  if (titled) return (
    <Titled aria-label={title ?? 'Wellness check-in'}>
      <TitleRow><h2>{title ?? 'Wellness check-in'}</h2></TitleRow>
      {panel}
    </Titled>
  );
  // Foldable (the Health dashboard): the four squares in a panel with its title, folded by its chevron
  if (foldable) return (
    <DashPanel aria-label={title ?? 'Wellness check-in'}>
      <DashPanelHead title={title ?? 'Wellness check-in'} />
      {panel}
    </DashPanel>
  );
  // Bare (home dashboard): no panel or heading; a grid so the card stretches
  // to the height of the card beside it
  if (bare) return (
    <section aria-label={title ?? 'Wellness check-in'} style={{ display: 'grid' }}>{panel}</section>
  );
  if (!title) return panel;
  return (
    <DashPanel aria-label={title}>
      <DashPanelHead title={title} />
      {panel}
    </DashPanel>
  );
}
