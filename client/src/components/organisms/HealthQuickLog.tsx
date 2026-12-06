import { AsNeededList } from './AsNeededMeds.js';
import { useAsNeededDoses } from '../../hooks/useAsNeededDoses.js';
import { useMemo, useRef, useState } from 'react';
import { parseEstimate, estimateLabel } from '../../utils/planner.js';
import { WidgetHead } from '../../styles/widgetHead.js';
import { useRoutineChecklist } from '../../hooks/useRoutineChecklist.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { useTimeStore } from '../../stores/timeStore.js';
import { startTimer } from '../../utils/timeTracking.js';
import { Link } from 'react-router-dom';
import { Icon } from '../atoms/core/Icon.jsx';
import { useEncryptedSetting } from '../../hooks/useEncryptedSetting.js';
import { EMPTY_SYMPTOM_CHIPS, symptomChipList, hasSymptom, toggleSymptom, addSymptomChip, splitSymptoms, frequentSymptoms, matchSymptoms, type SymptomChipConfig } from '../../utils/symptomChips.js';
import { SeveritySection } from '../molecules/fields/SymptomFields.js';
import styled from 'styled-components';
import { cardLabel } from '../../styles/cardLabel.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { entries as entriesApi, topics as topicsApi } from '../../services/api.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { mealForNow, nowTime } from '../../utils/foodLog.js';
import { useAiReady } from '../../hooks/useAiReady.js';
import { useNewEntryInJournal } from '../../hooks/useOpenInJournal.js';
import { estimateEntryCalories } from '../../services/aiAssistant.js';
import { isHiddenFromAi } from '../../services/aiPrivacy.js';
import { exerciseSummary, EXERCISE_TYPES } from '../../utils/exerciseSummary.js';
import { useFoodLogActions } from './FoodLog.js';
import { PillButton } from '../atoms/PillButton.js';
import { DashPanel, DashPanelHead } from './FoldingDashPanel.js';
import {
  Section, Chips, Chip, DateTimeBox, DateTimeField, Unit, BoxText, FieldNote,
} from '../molecules/fields/formKit.js';

/* Health dashboard "Quick meal log" / "Quick exercise log": a Meal | Exercise
   switch, then the few fields you need right now. Meal: the name, the meal
   types as plain words (the chosen one in the accent over a 2px rule), then
   one row — "Today, 5:26 PM" (tap to change the day and time), More details
   and the Log meal pill. Exercise: activity chips, a date | time | min box,
   then the Log pill.
   Notes live under "More details", which opens the full form in the
   journal with what's typed so far. Unset date/time = now. */

/* ── Styled ── */


const QChip = styled(Chip)`
  height: 28px;
  padding: 0 13px;
  font-size: 14px;
`;

const QField = styled(DateTimeField)`
  && { height: 38px; padding: 0 14px; font-size: 14px; }
`;

const QNotes = styled(BoxText)`
  && { min-height: 64px; padding: 10px 14px; font-size: 13px; }
`;

const QNote = styled(FieldNote)`
  font-size: 12px;
  margin-top: 8px;
`;

/* Log a change, one line: what changed | Today ⌄ | Log in one outlined box.
   On phones the text gets its own line, the buttons under it on the right */
const ChangeBox = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 50px;
  padding: 6px 6px 6px 16px;
  border: 1px solid var(--border-card);
  border-radius: 8px;
  background: var(--bg-control, transparent);
  &:focus-within { border-color: var(--color-accent); }
  @media (max-width: 560px) {
    flex-wrap: wrap;
    padding: 8px 8px 8px 16px;
    & > label { margin-left: auto; }
  }
`;

const ChangeInput = styled.input`
  && {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-primary);
    @media (max-width: 560px) { flex-basis: 100%; height: 40px; }
  }
  &::placeholder { color: var(--text-hint); }
`;

/* The grey buttons inside the box */
const BoxBtn = styled.button`
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
  border: none;
  border-radius: 6px;
  background: color-mix(in srgb, var(--text-muted) 14%, transparent);
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-primary);
  white-space: nowrap;
  cursor: pointer;
  &:disabled { color: var(--text-muted); cursor: default; }
  &:not(:disabled):hover { background: color-mix(in srgb, var(--text-muted) 22%, transparent); }
  &:focus-within, &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

const LogBtn = styled(BoxBtn)`
  &:not(:disabled) { color: var(--color-accent-link); font-weight: 500; }
`;

/* The real date input, invisible over "Today ⌄" — a click opens its picker */
const HiddenDate = styled.input`
  && {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    opacity: 0;
    cursor: pointer;
  }
`;

const ChangeNote = styled.p`
  margin: 14px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  a { color: var(--color-accent-link); text-decoration: none; }
  a:hover { text-decoration: underline; }
`;

/** "Today", "Yesterday", else "Oct 12" */
function dayWord(date: string): string {
  const t = today();
  const y = new Date(t + 'T12:00:00');
  y.setDate(y.getDate() - 1);
  if (date === t) return 'Today';
  if (date === toDateStr(y)) return 'Yesterday';
  return new Date(date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}


const QChips = styled(Chips)`
  gap: 8px;
`;

const Switch = styled.div`
  display: flex;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--border-card);
  border-radius: 10px;
`;

const SwitchBtn = styled.button<{ $active: boolean }>`
  height: 30px;
  padding: 0 13px;
  border: none;
  border-radius: 8px;
  background: ${({ $active }) => ($active ? 'var(--bg-tab-active)' : 'transparent')};
  font-family: var(--font-sans);
  font-size: 13px;
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-muted)')};
  cursor: pointer;
  &:hover { color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-secondary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

/* date | time | amount */
/* Time | Distance | the timer's clock, in one outlined box */
const ExBox = styled(DateTimeBox)`
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) auto;
  & > button { display: grid; place-items: center; width: 46px; padding: 0; border: none; border-left: 1px solid var(--border-card); background: none; color: var(--color-accent-soft); cursor: pointer; }
  & > button:hover:not(:disabled) { color: var(--color-accent); }
  & > button:disabled { color: var(--text-muted); cursor: default; }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  /* A time or distance it can't read: said in the danger colour */
  & input[aria-invalid='true'] { color: var(--color-danger); }
`;

const Amount = styled.label`
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 16px;
  cursor: text;
  &:focus-within { box-shadow: inset 0 0 0 1px var(--color-accent); }
`;

const AmountInput = styled(QField)`
  && { flex: 1; padding-right: 0; }
  &&:focus { box-shadow: none; }
  &::placeholder { color: var(--text-hint); }
`;

/* The meal's name: a standard outlined text box, like the symptom search. The
   outline is on the box — the global rule strips every input's own border */
const MealBox = styled.label`
  display: flex;
  align-items: center;
  height: 48px;
  padding: 0 16px;
  border: 1px solid var(--border-card);
  border-radius: 10px;
  background: var(--bg-control, transparent);
  cursor: text;
  &:focus-within { border-color: var(--color-accent); }
`;

const MealName = styled.input`
  && {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-primary);
  }
  &::placeholder { color: var(--text-hint); }
`;

/* Meal types as plain words; the chosen one in the accent over a 2px accent rule */
const MealTabs = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin-top: 28px;
`;

const MealTab = styled.button<{ $active: boolean }>`
  padding: 0 0 5px;
  border: none;
  border-bottom: 2px solid ${({ $active }) => ($active ? 'var(--color-accent-line)' : 'transparent')};
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  color: ${({ $active }) => ($active ? 'var(--color-accent-soft)' : 'var(--text-muted)')};
  cursor: pointer;
  &:hover { color: ${({ $active }) => ($active ? 'var(--color-accent-soft)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; border-radius: 2px; }
`;

const MealFooter = styled.div`
  display: flex;
  align-items: center;
  gap: 12px 18px;
  flex-wrap: wrap;
  margin-top: 20px;
  > :last-child { margin-left: auto; }
`;

const Footer = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 24px;
`;

const MoreLink = styled.button`
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--color-accent-link);
  cursor: pointer;
  &:hover { text-decoration: underline; }
`;

const Status = styled.span`
  flex: 1;
  min-width: 0;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--text-muted);
`;


/* ── Helpers ── */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Topic id by name — recreated if deleted. */
async function getOrCreateTopicId(name: string, icon: string): Promise<number> {
  const { allTopics, setTopics } = useEntriesStore.getState();
  let topic = allTopics.find(t => t.name.toLowerCase() === name.toLowerCase());
  if (!topic) {
    topic = await topicsApi.create({ name, icon });
    setTopics([...allTopics, topic]);
  }
  return topic.id;
}

/** Encrypt + create an entry tagged with the topic, and add it to the store. */
function useCreateEntry() {
  const { encryptPost, encryptNewPost } = useEncryption();
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  return async (topicId: number, content: string, customFields: Record<string, unknown>): Promise<number> => {
    const metadata: Record<string, unknown> = { _taxonomyId: topicId, _customFields: customFields };
    const encrypted = await encryptNewPost(content, metadata);
    const result = await entriesApi.create({ id: encrypted.id,
      contentEncrypted: encrypted.contentEncrypted, contentIv: encrypted.contentIv,
      metadataEncrypted: encrypted.metadataEncrypted, metadataIv: encrypted.metadataIv,
      isEncrypted: true, taxonomyIds: [topicId],
    });
    addDecryptedEntry({
      id: result.id as number, content, metadata, isEncrypted: true,
      createdAt: new Date(result.createdAt as string),
      updatedAt: new Date((result.updatedAt || result.createdAt) as string),
    });
    return result.id as number;
  };
}

const MEALS = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
];

const ACTIVITY_LABEL: Record<string, string> = { strength: 'Strength' };

const today = () => toDateStr(new Date());

/* ── Meal ── */

function MealQuick() {
  const aiReady = useAiReady();
  const actions = useFoodLogActions('Meals');
  const openNew = useNewEntryInJournal();
  const blank = () => ({ name: '', mealType: mealForNow(), date: today(), time: nowTime(), calories: '', notes: '' });
  const [v, setV] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const set = (patch: Partial<typeof v>) => setV(prev => ({ ...prev, ...patch }));

  const fields = () => ({
    mealDescription: v.name.trim(), mealType: v.mealType,
    // Logged now (no day / time picker here — More details has one)
    consumedDate: today(), consumedTime: nowTime(),
    calories: v.calories.trim(), ...(v.calories.trim() ? { caloriesSource: 'manual' } : {}),
    ingredients: '', notes: v.notes.trim(),
  });

  const log = async () => {
    const name = v.name.trim();
    if (!name || saving) return;
    setSaving(true); setStatus('');
    try {
      const f = fields();
      const id = await actions.create(f.consumedDate, name, f);
      if (aiReady) void actions.fill(id);
      setV(blank());
      setStatus(`Logged ${name}`);
      setTimeout(() => setStatus(''), 2600);
    } catch (err) {
      console.error('Failed to log meal:', err);
      setStatus('That didn’t save — try again');
    } finally { setSaving(false); }
  };

  const more = async () => openNew(await getOrCreateTopicId('Meals', 'utensils'), fields());

  return (
    <>
      <MealBox>
        <MealName value={v.name} placeholder="What did you eat?" aria-label="What did you eat?"
          onChange={e => set({ name: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void log(); } }} />
      </MealBox>
      <MealTabs role="radiogroup" aria-label="Meal">
        {MEALS.map(m => (
          <MealTab key={m.value} type="button" role="radio" aria-checked={v.mealType === m.value}
            $active={v.mealType === m.value} onClick={() => set({ mealType: m.value })}>{m.label}</MealTab>
        ))}
      </MealTabs>
      <MealFooter>
        <MoreLink type="button" onClick={() => void more()}>More details</MoreLink>
        {status && <Status role="status" aria-live="polite">{status}</Status>}
        <PillButton type="button" onClick={() => void log()} disabled={saving || !v.name.trim()}>
          {saving ? 'Logging…' : 'Log meal'}
        </PillButton>
      </MealFooter>
    </>
  );
}

/* ── Exercise ── */

function ExerciseQuick() {
  const aiReady = useAiReady();
  const createEntry = useCreateEntry();
  const openNew = useNewEntryInJournal();
  // Time is typed as it's said ("30m", "1 hr", "1:15"; a bare number is minutes) and distance with its
  // unit ("3 mi", "5 km"; miles when none); logged at the moment you log (More details sets another day or time)
  const blank = () => ({ type: 'walking', duration: '', distance: '', notes: '', routineId: null as number | null });
  // Your exercise schedule's routines as chips beside the activities
  const schedule = useRoutineChecklist();
  const routines = schedule.routines;
  const [v, setV] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const set = (patch: Partial<typeof v>) => setV(prev => ({ ...prev, ...patch }));
  const timeLoaded = useTimeStore(st => st.loaded);

  const routine = routines.find(r => r.id === v.routineId) ?? null;
  const typedMins = parseEstimate(v.duration);
  const minutes = typeof typedMins === 'number' && typedMins > 0 ? String(typedMins) : '';
  const dist = /^(\d+(?:\.\d+)?)\s*(km|k|kilometers?|kilometres?|mi|miles?|m)?$/i.exec(v.distance.trim());
  const fields = (): Record<string, unknown> => ({
    exerciseType: v.type, duration: minutes, intensity: 'medium',
    distance: dist ? dist[1] : '', distanceUnit: dist?.[2]?.toLowerCase().startsWith('k') ? 'km' : 'miles',
    calories: '', performedDate: today(), performedTime: nowTime(), notes: v.notes.trim(),
    ...(routine?.trainingCategory ? { trainingCategory: routine.trainingCategory } : {}),
  });
  const pickRoutine = (id: number) => {
    const r = routines.find(x => x.id === id);
    if (!r) return;
    if (v.routineId === id) { set({ routineId: null }); return; }
    set({ routineId: id, type: r.exerciseType || v.type, duration: r.minutes ? estimateLabel(Number(r.minutes)) : v.duration });
  };
  // Today's session of the chosen routine still to do, when logging it as scheduled (same day, its usual minutes)
  const openSlot = () => (routine && minutes === String(routine.minutes)
    ? schedule.slots.find(sl => sl.routine.id === routine.id && !schedule.isDone(sl)) : undefined);

  const log = async () => {
    if (!minutes || saving) return;
    setSaving(true); setStatus('');
    try {
      // A scheduled routine logged today: tick its session, like the schedule does
      const slot = openSlot();
      if (slot) {
        await schedule.setDone(slot, true);
        setV(blank());
        setStatus(`Logged ${slot.routine.name}`);
        setTimeout(() => setStatus(''), 2600);
        return;
      }
      let f = fields();
      let note = '';
      const topicId = await getOrCreateTopicId('Exercise', 'dumbbell');
      // An Exercise topic kept from AI: nothing is sent for an estimate
      if (aiReady && !isHiddenFromAi({ _taxonomyId: topicId })) {
        setStatus('Calculating calories burned…');
        try { f = await estimateEntryCalories('exercise', v.notes.trim(), f); }
        catch (err) { note = ` — calories not calculated (${err instanceof Error ? err.message : 'error'})`; }
      }
      await createEntry(topicId, `<p>${escapeHtml(exerciseSummary(f))}</p>`, f);
      setV(blank());
      setStatus(f.calories ? `Logged · ${String(f.calories)} cal burned` : `Logged${note}`);
      setTimeout(() => setStatus(''), note ? 5000 : 2600);
    } catch (err) {
      console.error('Failed to log exercise:', err);
      setStatus('That didn’t save — try again');
    } finally { setSaving(false); }
  };

  // Log it now and time it: the session's minutes go in later ("Use N min as the duration")
  const startTimed = async () => {
    if (saving) return;
    setSaving(true); setStatus('');
    try {
      // A routine is timed as itself (like its schedule row); anything else is logged now and timed
      let id: number;
      if (routine) id = routine.id;
      else {
        const f = { ...fields(), performedDate: today(), performedTime: nowTime() };
        const topicId = await getOrCreateTopicId('Exercise', 'dumbbell');
        id = await createEntry(topicId, `<p>${escapeHtml(exerciseSummary(f))}</p>`, f);
      }
      useTimeStore.getState().apply(list => startTimer(list, id, new Date(), crypto.randomUUID()));
      setV(blank());
      setStatus('Timing it — stop from the timer');
      setTimeout(() => setStatus(''), 4000);
    } catch (err) {
      console.error('Failed to start the exercise timer:', err);
      setStatus('That didn’t start — try again');
    } finally { setSaving(false); }
  };

  const more = async () => openNew(await getOrCreateTopicId('Exercise', 'dumbbell'), fields());

  /* The activity: one box that completes as you type — your schedule's routines first, then the
     activities. Focused, it lists them all; the chosen one shows in the box */
  const [query, setQuery] = useState<string | null>(null);
  const [hi, setHi] = useState(0);
  const choices = [
    ...routines.map(r => ({ key: `r${r.id}`, label: r.name, hint: r.minutes ? `${r.minutes} min` : 'Routine', pick: () => { if (v.routineId !== r.id) pickRoutine(r.id); } })),
    ...EXERCISE_TYPES.map(t => ({ key: t.value, label: ACTIVITY_LABEL[t.value] ?? t.label, hint: '', pick: () => set({ type: t.value, routineId: null }) })),
  ];
  const chosenLabel = routine?.name ?? ACTIVITY_LABEL[v.type] ?? EXERCISE_TYPES.find(t => t.value === v.type)?.label ?? '';
  const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const matching = choices.filter(c => words.every(w => c.label.toLowerCase().includes(w)));
  // Names starting with what's typed come first
  const options = words.length
    ? [...matching.filter(c => c.label.toLowerCase().startsWith(words[0])), ...matching.filter(c => !c.label.toLowerCase().startsWith(words[0]))]
    : matching;
  const choose = (c: typeof choices[number], el: HTMLInputElement | null) => { c.pick(); setQuery(null); setHi(0); el?.blur(); };

  return (
    <>
      <SymBox>
        <SymInput value={query ?? chosenLabel} aria-label="Activity" role="combobox" aria-expanded={query !== null && options.length > 0} aria-autocomplete="list"
          placeholder={chosenLabel || 'Search activities'}
          onChange={e => { setQuery(e.target.value); setHi(0); }}
          onFocus={() => { setQuery(''); setHi(0); }}
          onBlur={() => setTimeout(() => setQuery(null), 120)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' && options.length) { e.preventDefault(); setHi(h => (h + 1) % options.length); }
            else if (e.key === 'ArrowUp' && options.length) { e.preventDefault(); setHi(h => (h - 1 + options.length) % options.length); }
            else if (e.key === 'Enter') { e.preventDefault(); const o = options[Math.min(hi, options.length - 1)]; if (o) choose(o, e.currentTarget); }
            else if (e.key === 'Escape') { e.currentTarget.blur(); }
          }} />
        {query !== null && options.length > 0 && (
          <SymMenu role="listbox" aria-label="Activities" style={{ maxHeight: 280, overflowY: 'auto' }}>
            {options.map((o, i) => (
              <SymOption key={o.key} role="option" aria-selected={i === hi} $active={i === hi}
                onMouseDown={e => { e.preventDefault(); choose(o, (e.currentTarget.closest('div')?.querySelector('input')) ?? null); }} onMouseEnter={() => setHi(i)}>
                {o.label}{o.hint && <small style={{ marginLeft: 10, color: 'var(--text-muted)' }}>{o.hint}</small>}
              </SymOption>
            ))}
          </SymMenu>
        )}
      </SymBox>
      <Section style={{ marginTop: 20 }}>
        {/* Time | Distance | the timer (logs it now and times it) */}
        <ExBox>
          <AmountInput value={v.duration} placeholder="Time, e.g. 30m" aria-label="Time (30m, 1 hr)"
            aria-invalid={!!v.duration.trim() && !minutes}
            onChange={e => set({ duration: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void log(); } }} />
          <AmountInput value={v.distance} placeholder="Distance" aria-label="Distance (3 mi, 5 km)"
            aria-invalid={!!v.distance.trim() && !dist}
            onChange={e => set({ distance: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void log(); } }} />
          <button type="button" aria-label="Start timer" title="Start timer" disabled={saving || !timeLoaded} onClick={() => void startTimed()}>
            <MaterialIcon $size={20} aria-hidden="true">timer</MaterialIcon>
          </button>
        </ExBox>
        {aiReady && <QNote>Calories burned are calculated by AI when you log.</QNote>}
      </Section>
      <Footer>
        <MoreLink type="button" onClick={() => void more()}>More details</MoreLink>
        <Status role="status" aria-live="polite">{status}</Status>
        <PillButton type="button" onClick={() => void log()} disabled={saving || !minutes}>
          {saving ? 'Logging…' : 'Log exercise'}
        </PillButton>
      </Footer>
    </>
  );
}

/* ── Symptom ── */

/* A link in a panel's head ("Symptoms") */
const PanelLink = styled(Link)`
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 500;
  color: var(--color-accent-link);
  text-decoration: none;
  &:hover { text-decoration: underline; }
`;

/* Log a symptom: one outlined search box — your picks as tokens in it (×
   takes one out), type-ahead from your symptom list in a floating menu, or
   "Add “…”" for a new one (saved as a chip of your own) — over your most
   logged symptoms as chips and an "All N" link for the rest. Severity, notes
   and Log symptom appear once something is picked. */
const SymBox = styled.div`
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 48px;
  padding: 6px 12px;
  border: 1px solid var(--border-card);
  border-radius: 10px;
  background: var(--bg-control, transparent);
  cursor: text;
  &:focus-within { border-color: var(--color-accent); }
`;

const Token = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 6px 0 12px;
  border-radius: 999px;
  background: var(--color-accent-subtle);
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--color-accent-link);
  button {
    display: inline-flex;
    padding: 3px;
    border: none;
    border-radius: 50%;
    background: none;
    color: inherit;
    cursor: pointer;
  }
  button:hover { background: color-mix(in srgb, var(--color-accent) 18%, transparent); }
`;

const SymInput = styled.input`
  && {
    flex: 1 1 160px;
    min-width: 120px;
    height: 34px;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-primary);
  }
  &::placeholder { color: var(--text-hint); }
`;

const SymMenu = styled.ul`
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 20;
  margin: 0;
  padding: 6px;
  list-style: none;
  border: 1px solid var(--border-pop, var(--border-card));
  border-radius: 10px;
  background: var(--bg-menu, var(--bg-tile, var(--bg-panel)));
  box-shadow: var(--shadow-lg);
`;

const SymOption = styled.li<{ $active: boolean }>`
  padding: 9px 12px;
  border-radius: 6px;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-secondary);
  background: ${({ $active }) => ($active ? 'var(--bg-hover)' : 'transparent')};
  cursor: pointer;
  &[data-add='true'] { color: var(--color-accent-link); }
`;

/* Done, at the foot of the symptom list (it stays in view while the list scrolls) */
const SymDone = styled.li`
  position: sticky;
  bottom: -6px;
  display: flex;
  justify-content: flex-end;
  margin: 6px -6px -6px;
  padding: 8px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-menu, var(--bg-tile, var(--bg-panel)));
  button { height: 30px; padding: 0 16px; border: 1px solid var(--color-accent-line); border-radius: 999px; background: none; font-family: var(--font-sans); font-size: 14px; color: var(--color-accent-soft); cursor: pointer; }
  button:hover { border-color: var(--color-accent); }
`;

const AllLink = styled.button`
  align-self: center;
  padding: 0 4px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--color-accent-link);
  cursor: pointer;
  &:hover { text-decoration: underline; }
`;

/** The quick symptom form (see above). "More details" opens the full form in
 *  the journal. Used by the Health dashboard (QuickSymptom) and the home
 *  dashboard's Log a symptom section. */
/** `noChips` (the home dashboard's Quick log): just the box and its drop-down — no row of chips under it */
export function QuickSymptomForm({ noChips = false }: { noChips?: boolean } = {}) {
  const createEntry = useCreateEntry();
  const openNew = useNewEntryInJournal();
  const [chipConfig, saveChips, chipsLoaded] = useEncryptedSetting<SymptomChipConfig>('symptomChips', EMPTY_SYMPTOM_CHIPS);
  const chips = symptomChipList(chipConfig);
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const blank = () => ({ name: '', severity: 5, notes: '' });
  const [v, setV] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const set = (patch: Partial<typeof v>) => setV(prev => ({ ...prev, ...patch }));
  const picked = splitSymptoms(v.name);

  // Your most logged symptoms first
  const frequent = useMemo(() => {
    const tid = (allTopics ?? []).find(t => t.name.toLowerCase() === 'symptom')?.id;
    const names = (entries ?? []).flatMap(e => {
      const meta = e.metadata as Record<string, unknown> | undefined;
      if (tid === undefined || meta?._taxonomyId !== tid) return [];
      const cf = (meta._customFields as Record<string, unknown>) ?? {};
      return typeof cf.symptomName === 'string' ? [cf.symptomName] : [];
    });
    return frequentSymptoms(chips, names);
  }, [entries, allTopics, chips.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  // Typed: the matches. With no chips under the box, an empty box lists them all — your most logged first
  const matches = query.trim() || !noChips ? matchSymptoms(chips, query, picked)
    : [...frequent, ...chips.filter(c => !frequent.includes(c))].filter(c => !picked.some(p => p.toLowerCase() === c.toLowerCase()));
  const typed = query.trim().replace(/\s+/g, ' ').slice(0, 40);
  const canAdd = !!typed && !chips.some(c => c.toLowerCase() === typed.toLowerCase())
    && !picked.some(p => p.toLowerCase() === typed.toLowerCase());
  const options = [...matches.map(m => ({ label: m, add: false })), ...(canAdd ? [{ label: typed, add: true }] : [])];

  const fields = (): Record<string, unknown> => ({
    symptomName: v.name.trim(), severity: v.severity,
    occurredDate: today(), occurredTime: nowTime(), duration: '', notes: v.notes.trim(),
  });

  const log = async () => {
    const name = v.name.trim();
    if (!name || saving) return;
    setSaving(true); setStatus('');
    try {
      const topicId = await getOrCreateTopicId('Symptom', 'flask');
      await createEntry(topicId, `<p>${escapeHtml(name)}</p>`, fields());
      setV(blank());
      setStatus(`Logged ${name}`);
      setTimeout(() => setStatus(''), 2600);
    } catch (err) {
      console.error('Failed to log symptom:', err);
      setStatus('That didn’t save. Try again.');
    } finally { setSaving(false); }
  };

  const more = async () => openNew(await getOrCreateTopicId('Symptom', 'flask'), fields());

  const toggle = (label: string) => setV(prev => ({ ...prev, name: toggleSymptom(prev.name, label) }));

  /* Pick a match, or add a new one (saved as a chip of your own) */
  const choose = (o: { label: string; add: boolean }) => {
    if (o.add && chipsLoaded) void saveChips(addSymptomChip(chipConfig, o.label)).catch(err => console.warn('Symptom chip not saved:', err));
    setV(prev => (hasSymptom(prev.name, o.label) ? prev : { ...prev, name: toggleSymptom(prev.name, o.label) }));
    setQuery('');
    setHi(0);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && options.length) { e.preventDefault(); setMenuOpen(true); setHi(h => (h + 1) % options.length); }
    else if (e.key === 'ArrowUp' && options.length) { e.preventDefault(); setHi(h => (h - 1 + options.length) % options.length); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const o = options[Math.min(hi, options.length - 1)];
      if (o) choose(o);
    } else if (e.key === 'Escape') { setQuery(''); setMenuOpen(false); }
    else if (e.key === 'Backspace' && !query && picked.length) toggle(picked[picked.length - 1]);
  };

  const shown = showAll ? chips : frequent;
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <SymBox onClick={() => inputRef.current?.focus()}>
        {picked.map(p => (
          <Token key={p}>
            {p}
            <button type="button" aria-label={`Remove ${p}`} onClick={e => { e.stopPropagation(); toggle(p); }}>
              <Icon name="x" size={12} strokeWidth={2.2} />
            </button>
          </Token>
        ))}
        <SymInput ref={inputRef} value={query} aria-label="Search symptoms"
          role="combobox" aria-expanded={menuOpen && options.length > 0} aria-autocomplete="list"
          placeholder={picked.length ? 'Add another' : `Search ${chips.length} symptoms or add one`}
          onChange={e => { setQuery(e.target.value); setMenuOpen(true); setHi(0); }}
          onFocus={() => setMenuOpen(true)}
          onBlur={() => setTimeout(() => setMenuOpen(false), 120)}
          onKeyDown={onKey} />
        {menuOpen && options.length > 0 && (
          <SymMenu role="listbox" aria-label="Symptoms" style={noChips ? { maxHeight: 280, overflowY: 'auto' } : undefined}>
            {options.map((o, i) => (
              <SymOption key={`${o.add ? '+' : ''}${o.label}`} role="option" aria-selected={i === hi} $active={i === hi}
                data-add={o.add} onMouseDown={e => { e.preventDefault(); choose(o); }} onMouseEnter={() => setHi(i)}>
                {o.add ? `Add “${o.label}”` : o.label}
              </SymOption>
            ))}
            {/* The list stays open to pick several: Done closes it */}
            {noChips && (
              <SymDone role="none">
                <button type="button" onMouseDown={e => { e.preventDefault(); setMenuOpen(false); setQuery(''); inputRef.current?.blur(); }}>Done</button>
              </SymDone>
            )}
          </SymMenu>
        )}
      </SymBox>
      {!noChips && <QChips role="group" aria-label="Your symptoms" style={{ marginTop: 16 }}>
        {shown.map(c => (
          <QChip key={c} type="button" aria-pressed={hasSymptom(v.name, c)} $active={hasSymptom(v.name, c)}
            onClick={() => toggle(c)}>{c}</QChip>
        ))}
        {chips.length > frequent.length && (
          <AllLink type="button" onClick={() => setShowAll(a => !a)}>{showAll ? 'Fewer' : `All ${chips.length}`}</AllLink>
        )}
      </QChips>}
      {picked.length > 0 && (
        <>
          <div style={{ marginTop: 24 }}>
            <SeveritySection value={v.severity} onChange={n => set({ severity: n })} />
          </div>
          <Section style={{ marginTop: 20 }}>
            <QNotes value={v.notes} placeholder="Notes (optional)" aria-label="Notes"
              onChange={e => set({ notes: e.target.value })} />
          </Section>
          <Footer>
            <MoreLink type="button" onClick={() => void more()}>More details</MoreLink>
            <Status role="status" aria-live="polite">{status}</Status>
            <PillButton type="button" onClick={() => void log()} disabled={saving}>
              {saving ? 'Logging…' : 'Log symptom'}
            </PillButton>
          </Footer>
        </>
      )}
      {picked.length === 0 && status && <Status role="status" aria-live="polite" style={{ display: 'block', marginTop: 14 }}>{status}</Status>}
    </>
  );
}

/* ── Change ── */

/** Log a change — something you changed that the app can't see ("Cut out
 *  dairy"): what changed and when (today by default), saved to the Changes
 *  topic. Reports line these up against the data. */
export function QuickChangeForm() {
  const createEntry = useCreateEntry();
  const blank = () => ({ what: '', date: today() });
  const [v, setV] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const set = (patch: Partial<typeof v>) => setV(prev => ({ ...prev, ...patch }));

  const log = async () => {
    const what = v.what.trim();
    if (!what || saving) return;
    setSaving(true); setStatus('');
    try {
      const topicId = await getOrCreateTopicId('Changes', 'clock');
      await createEntry(topicId, `<p>${escapeHtml(what)}</p>`, { changeWhat: what, changeDate: v.date || today(), notes: '' });
      setV(blank());
      setStatus('Logged');
      setTimeout(() => setStatus(''), 2600);
    } catch (err) {
      console.error('Failed to log change:', err);
      setStatus('That didn’t save. Try again.');
    } finally { setSaving(false); }
  };

  return (
    <>
      <ChangeBox>
        <ChangeInput value={v.what} placeholder="What changed? e.g. Cut out dairy" aria-label="What changed?"
          onChange={e => set({ what: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void log(); } }} />
        <BoxBtn as="label">
          {dayWord(v.date || today())}
          <Icon name="chevron-down" size={13} strokeWidth={2} />
          <HiddenDate type="date" value={v.date} max={today()} aria-label="When did it change?"
            onChange={e => set({ date: e.target.value || today() })}
            onClick={e => { try { e.currentTarget.showPicker?.(); } catch { /* not supported */ } }} />
        </BoxBtn>
        <LogBtn type="button" onClick={() => void log()} disabled={saving || !v.what.trim()}>
          {saving ? 'Logging…' : 'Log'}
        </LogBtn>
      </ChangeBox>
      <ChangeNote>
        {status ? <span role="status">{status}</span> : <>Med changes are recorded automatically. <Link to="/health/meds">Med list</Link></>}
      </ChangeNote>
    </>
  );
}

/** Health dashboard panel around the quick change form */
export function QuickChange() {
  return (
    <DashPanel aria-label="Log a change">
      <DashPanelHead title="Log a change" />
      <QuickChangeForm />
    </DashPanel>
  );
}

/** Health dashboard panel around the quick symptom form */
export function QuickSymptom() {
  return (
    <DashPanel aria-label="Log a symptom">
      <DashPanelHead title="Log a symptom" aside={<PanelLink to="/health/symptoms">Symptoms</PanelLink>} />
      <QuickSymptomForm />
    </DashPanel>
  );
}

/* ── Panel ── */

/* `bare` (the home dashboard's widget card): no panel of its own, the title
   over a light rule like the dashboard's other widgets */
const BareHead = styled.div`
  display: flex;
  /* In a narrow card (a third of the row) the switch goes under the title */
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  & > [role="tablist"] { max-width: 100%; overflow-x: auto; }
  padding-bottom: 12px;
  margin-bottom: 24px;
  border-bottom: 1px solid var(--border-subtle);
  h2 { margin: 0; ${cardLabel} }
`;

/* A little more room above the meal name / activity chips than the card's usual gap */
const BareBody = styled.div`
  padding-top: 12px;
`;

/* Meal | Exercise | Medication. Medication is the as-needed medications, each
   with Take one, and shows only when there is one to take. */
type QuickKind = 'meal' | 'exercise' | 'symptom' | 'medication';
const QUICK_TITLES: Record<QuickKind, string> = {
  meal: 'Quick meal log',
  exercise: 'Quick exercise log',
  symptom: 'Log a symptom',
  medication: 'Take as needed',
};
/** The home card's icon, by what is being logged */
const QUICK_ICONS: Record<QuickKind, string> = { meal: 'restaurant', exercise: 'directions_run', symptom: 'stethoscope', medication: 'pill' };

/* The home card's tabs: words on a hairline, the chosen one in the accent over an accent underline.
   They scroll sideways rather than being cut off in a narrow card */
const LogTabs = styled.div`
  display: flex;
  gap: 4px 22px;
  overflow-x: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  border-bottom: 1px solid var(--border-subtle);
  button {
    flex: none;
    padding: 8px 2px 9px;
    border: none;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    background: none;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-muted);
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover { color: var(--text-primary); }
  button[aria-selected='true'] { color: var(--color-accent-soft); border-bottom-color: var(--color-accent-line); }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* The home card's body: a little room under the tabs, and the meal types as outlined pills */
const HomeBody = styled.div`
  padding-top: 18px;
  [role='radiogroup'][aria-label='Meal'] { gap: 8px; margin-top: 24px; } /* room under What did you eat? */
  [role='radiogroup'][aria-label='Meal'] > button {
    height: 30px;
    padding: 0 14px;
    border: 1px solid var(--border-pill, var(--border-card));
    border-radius: 999px;
    color: var(--text-secondary);
  }
  [role='radiogroup'][aria-label='Meal'] > button[aria-checked='true'] { border-color: var(--color-accent-line); color: var(--color-accent-soft); }
`;

const QUICK_TABS: Record<QuickKind, string> = { meal: 'Meal', exercise: 'Exercise', symptom: 'Symptom', medication: 'Medication' };

/** `symptom` (the home dashboard): a Symptom tab too — the Log a symptom form */
export function QuickLog({ meal = true, exercise = true, medication = true, symptom = false, bare = false }: { meal?: boolean; exercise?: boolean; medication?: boolean; symptom?: boolean; bare?: boolean }) {
  const asNeeded = useAsNeededDoses();
  const kinds: QuickKind[] = [
    ...(meal ? ['meal' as const] : []),
    ...(exercise ? ['exercise' as const] : []),
    ...(symptom ? ['symptom' as const] : []),
    ...(medication && asNeeded.meds.length > 0 ? ['medication' as const] : []),
  ];
  const [picked, setKind] = useState<QuickKind>('meal');
  if (!kinds.length) return null;
  // The chosen tab can go away (the last as-needed medication paused): fall back to the first
  const kind = kinds.includes(picked) ? picked : kinds[0];
  const title = QUICK_TITLES[kind];
  const toggle = kinds.length > 1 ? (
    <Switch role="tablist" aria-label="Log a" data-fold-hide="">
      {kinds.map(k => (
        <SwitchBtn key={k} type="button" role="tab" aria-selected={kind === k} $active={kind === k} onClick={() => setKind(k)}>{QUICK_TABS[k]}</SwitchBtn>
      ))}
    </Switch>
  ) : undefined;
  const body = kind === 'meal' ? <MealQuick /> : kind === 'exercise' ? <ExerciseQuick /> : kind === 'symptom' ? <QuickSymptomForm noChips /> : <AsNeededList state={asNeeded} />;
  // The home dashboard's card (the mockup): an icon and title that follow the tab, the tabs as words
  // on a hairline under them (never cut off), the meal types as pills
  if (bare && symptom) {
    return (
      <section aria-label={title}>
        <WidgetHead style={{ marginBottom: 14 }}>{/* its hairline under the title, like the other widgets */}
          <div className="title">
            <MaterialIcon $size={24} aria-hidden="true">{QUICK_ICONS[kind]}</MaterialIcon>
            <h2>{title}</h2>
          </div>
        </WidgetHead>
        {kinds.length > 1 && (
          <LogTabs role="tablist" aria-label="Log a">
            {kinds.map(k => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>{QUICK_TABS[k]}</button>
            ))}
          </LogTabs>
        )}
        <HomeBody>{body}</HomeBody>
      </section>
    );
  }
  if (bare) {
    return (
      <section aria-label={title}>
        <BareHead><h2>{symptom ? 'Quick log' : title}</h2>{toggle}</BareHead>
        <BareBody>{body}</BareBody>
      </section>
    );
  }
  return (
    <DashPanel aria-label={title}>
      <DashPanelHead title={title} aside={toggle} />
      {body}
    </DashPanel>
  );
}
