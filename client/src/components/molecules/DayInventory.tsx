import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import styled from 'styled-components';
import type { WellnessFieldValues } from '../../types/fields.js';
import { JoinedGroup, JoinedBtn, BoxText } from './fields/formKit.js';
import { QUALITY_WORDS, RESTED_WORDS, PROCRASTINATION_WORDS, STRESS_WORDS } from '../../utils/dailyInventory.js';

/* "Your day" — the daily inventory questions the four-square check-in doesn't
   ask (Lifehacker's Daily Personal Inventory): Rested, Woke in the night,
   Did you dream, Ate, Work day, Social time, Procrastinated and Stress (plus
   a Notes box under them for anything else), two
   columns of labelled rows with hairlines between, each answer a joined group
   of buttons (the chosen one on a light grey fill; tap it again to clear it), inside one outlined box whose bar —
   "Your day · 2 of 8" and "Tap to answer" ⌄ — opens them; closed by
   default. Used under the check-in on both dashboards and in the
   journal's Wellness entry. Props only (plus whether it's open). */

export type DayInventoryValues = Pick<WellnessFieldValues,
  'sleepQuality' | 'wokeAtNight' | 'dreamed' | 'eating' | 'workDay' | 'social' | 'procrastination' | 'stress' | 'notes'>;

export { QUALITY_WORDS, RESTED_WORDS, PROCRASTINATION_WORDS, STRESS_WORDS, HEALTHY_WORDS } from '../../utils/dailyInventory.js';

/* "Your day" — one outlined box: a bar ("Your day · 2 of 8", "Tap to answer" ⌄)
   that opens the questions inside it (closed by default) */
const Box = styled.div<{ $inside?: boolean }>`
  margin-top: ${({ $inside }) => ($inside ? '0' : '24px')};
  border: ${({ $inside }) => ($inside ? 'none' : '1px solid var(--border-card)')};
  border-radius: 10px;
  background: ${({ $inside }) => ($inside ? 'transparent' : 'var(--bg-control, transparent)')};
`;

const Bar = styled.button<{ $foot?: boolean }>`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  min-height: 52px;
  /* Room over and under the words */
  padding: 16px var(--cell-x, 22px);
  /* The last row of a card (the wellness check-in's foot), folded: more room under it before the card's edge */
  ${({ $foot }) => ($foot ? 'padding-bottom: 28px;' : '')}
  border: none;
  border-radius: 10px;
  background: none;
  font-family: var(--font-sans);
  text-align: left;
  cursor: pointer;
  .title { font-size: 16px; color: var(--text-secondary); }
  .count { font-size: 16px; color: var(--text-muted); }
  .hint { display: inline-flex; align-items: center; gap: 14px; font-size: 15px; color: var(--text-muted); }
  /* The app's chevron, turning as it opens */
  .hint::after {
    content: '';
    width: 6px;
    height: 6px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: translateY(-2px) rotate(45deg);
    transition: transform 0.15s ease;
  }
  &[aria-expanded='true'] .hint::after { transform: translateY(1px) rotate(-135deg); }
  &:hover .hint { color: var(--text-secondary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Two columns of labelled rows, hairlines between; one column under 1200px of room */
const Body = styled.div`
  container-type: inline-size;
  padding: 0 var(--cell-x, 22px) 4px;
  border-top: 1px solid var(--border-subtle);
  /* The answer groups: just their outline — no fill behind the numbers or words, with a background
     photo too (over its frosted-glass rule). The chosen answer keeps its own fill */
  &&& ${JoinedGroup} {
    background: none;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    border-color: var(--border-control, var(--border-card));
  }
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 72px;
  & > div:nth-last-child(-n + 2) { border-bottom: none; }
  /* Each row is a 166px name beside a joined group of up to ~400px, so two columns (and their
     gap) need about 1200px — anything narrower (the 2/3 card, a phone) takes one column */
  @container (max-width: 1200px) {
    grid-template-columns: minmax(0, 1fr);
    & > div:nth-last-child(2) { border-bottom: 1px solid var(--border-subtle); }
  }
`;

const Item = styled.div`
  display: flex;
  align-items: center;
  gap: 8px 14px;
  min-height: 56px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-family: var(--font-sans);
  > span { flex: 0 0 166px; font-size: 16px; color: var(--text-secondary); }
  @media (max-width: 480px) { flex-wrap: wrap; > span { flex-basis: 100%; } }
  /* A narrow card (a third of the dashboard's row): the answers go under the question, by the
     box's own width, and never run past its edge */
  @container (max-width: 520px) {
    flex-wrap: wrap;
    > span { flex-basis: 100%; }
    > :not(span) { max-width: 100%; }
  }
`;

/** 1–5 as a joined group (the word for each as its label); tapping the chosen one again clears it */
export function RatingRow({ value, onChange, words, label }: {
  value: number;
  onChange: (v: number) => void;
  words: string[];
  label: string;
}) {
  return (
    <JoinedGroup role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map(n => (
        <JoinedBtn key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n}, ${words[n - 1]}`}
          title={words[n - 1]} $fill $active={value === n} onClick={() => onChange(value === n ? 0 : n)}>
          {n}
        </JoinedBtn>
      ))}
    </JoinedGroup>
  );
}

/* ── The accordion (the home dashboard's wellness card) ── */

/* A small chevron: down when shut, up when open */
const Chevron = styled.i<{ $open: boolean }>`
  flex: none;
  width: 7px;
  height: 7px;
  margin: 0 4px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: ${({ $open }) => ($open ? 'translateY(2px) rotate(-135deg)' : 'translateY(-2px) rotate(45deg)')};
  transition: transform 0.15s ease;
`;

/* "Daily questions (2 of 8) ⌃" */
const AccHead = styled.button`
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 16px 0 4px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  small { font-size: inherit; color: var(--text-muted); }
  i { color: var(--text-muted); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The questions: a row each — the question, its answer once given, a chevron — hairlines between;
   an open one shows its answers under it */
const AccList = styled.ul`
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  font-family: var(--font-sans);
  & > li { border-bottom: 1px solid var(--border-subtle); }
  & > li:last-child { border-bottom: none; }
  & > li > button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 50px; padding: 8px 0; border: none; background: none; font: inherit; font-size: 15px; color: var(--text-secondary); text-align: left; cursor: pointer; }
  & > li > button > span { flex: 1; min-width: 0; }
  & > li > button > em { flex: none; font-style: normal; font-size: 14px; color: var(--color-accent-soft); }
  & > li > button > i { color: var(--text-muted); }
  & > li > button:hover { color: var(--text-primary); }
  & > li > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .answer { display: flex; padding: 2px 0 16px; }
  .answer > * { max-width: 100%; }
  /* The answer groups: just their outline, no fill (on a background photo too) */
  &&& ${JoinedGroup} { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; border-color: var(--border-control, var(--border-card)); }
`;

/* Notes: full width under the questions, for anything they don't ask */
const NotesRow = styled.label`
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 0 18px;
  border-top: 1px solid var(--border-subtle);
  > span { font-family: var(--font-sans); font-size: 16px; color: var(--text-secondary); }
`;

const EATING: { value: NonNullable<DayInventoryValues['eating']>; label: string }[] = [
  { value: 'too_little', label: 'Too little' },
  { value: 'just_right', label: 'Just right' },
  { value: 'too_much', label: 'Too much' },
];

interface DayInventoryProps {
  values: DayInventoryValues;
  onChange: (patch: Partial<DayInventoryValues>) => void;
  /** As the last row inside the wellness box (WellnessPanel footer): no outline of its own */
  inside?: boolean;
  /** The home dashboard's wellness card: "Daily questions", each question a row that opens to its answers */
  accordion?: boolean;
}

export function DayInventory({ values, onChange, inside = false, accordion = false }: DayInventoryProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const woke = values.wokeAtNight;
  const dreamed = values.dreamed;
  const answered = [
    !!values.sleepQuality, typeof woke === 'boolean', typeof dreamed === 'boolean', !!values.eating,
    !!values.workDay, !!values.social, !!values.procrastination, !!values.stress,
  ].filter(Boolean).length;
  // The accordion (the home dashboard's wellness card): one question open at a time; answering closes it
  const [openQ, setOpenQ] = useState<string | null>(null);
  // Answering closes a question, which removes the button that had focus: focus goes back to its row
  const accListRef = useRef<HTMLUListElement>(null);
  const lastOpenQRef = useRef<string | null>(null);
  useEffect(() => {
    if (openQ) { lastOpenQRef.current = openQ; return; }
    const last = lastOpenQRef.current;
    lastOpenQRef.current = null;
    if (!last) return;
    const rows = accListRef.current?.querySelectorAll<HTMLElement>('button[data-q]') ?? [];
    for (const row of rows) if (row.dataset.q === last) { row.focus(); break; }
  }, [openQ]);
  const change = (patch: Partial<DayInventoryValues>) => { onChange(patch); if (accordion) setOpenQ(null); };
  const yesNo = (v: boolean | null | undefined) => (v === true ? 'Yes' : v === false ? 'No' : '');
  const word = (n: number | undefined, words: string[]) => (n ? words[n - 1] ?? String(n) : '');
  /** [the question, its answer buttons, the answer in words ('' = not answered)] */
  const questions: [string, ReactNode, string][] = [
    ['Rested when you woke', <RatingRow label="How rested you felt" value={values.sleepQuality || 0} words={RESTED_WORDS}
      onChange={v => change({ sleepQuality: v })} />, word(values.sleepQuality, RESTED_WORDS)],
    ['Woke in the night', (
      <JoinedGroup role="radiogroup" aria-label="Woke in the night">
        {([[true, 'Yes'], [false, 'No']] as const).map(([v, label]) => (
          <JoinedBtn key={label} type="button" role="radio" aria-checked={woke === v} $fill $active={woke === v}
            onClick={() => change({ wokeAtNight: woke === v ? null : v })}>{label}</JoinedBtn>
        ))}
      </JoinedGroup>
    ), yesNo(woke)],
    ['Did you dream?', (
      <JoinedGroup role="radiogroup" aria-label="Did you dream?">
        {([[true, 'Yes'], [false, 'No']] as const).map(([v, label]) => (
          <JoinedBtn key={label} type="button" role="radio" aria-checked={dreamed === v} $fill $active={dreamed === v}
            onClick={() => change({ dreamed: dreamed === v ? null : v })}>{label}</JoinedBtn>
        ))}
      </JoinedGroup>
    ), yesNo(dreamed)],
    ['Ate today', (
      <JoinedGroup role="radiogroup" aria-label="Ate today">
        {EATING.map(e => (
          <JoinedBtn key={e.value} type="button" role="radio" aria-checked={values.eating === e.value} $fill $active={values.eating === e.value}
            onClick={() => change({ eating: values.eating === e.value ? '' : e.value })}>{e.label}</JoinedBtn>
        ))}
      </JoinedGroup>
    ), EATING.find(e => e.value === values.eating)?.label ?? ''],
    ['Work day', <RatingRow label="Work day" value={values.workDay || 0} words={QUALITY_WORDS} onChange={v => change({ workDay: v })} />, word(values.workDay, QUALITY_WORDS)],
    ['Social time', <RatingRow label="Social time" value={values.social || 0} words={QUALITY_WORDS} onChange={v => change({ social: v })} />, word(values.social, QUALITY_WORDS)],
    ['Procrastinated', <RatingRow label="How much you procrastinated" value={values.procrastination || 0} words={PROCRASTINATION_WORDS}
      onChange={v => change({ procrastination: v })} />, word(values.procrastination, PROCRASTINATION_WORDS)],
    ['Stress level', <RatingRow label="Stress level" value={values.stress || 0} words={STRESS_WORDS} onChange={v => change({ stress: v })} />, word(values.stress, STRESS_WORDS)],
  ];
  const notes = <NotesBox value={values.notes || ''} onCommit={v => onChange({ notes: v })} />;

  /* The accordion: "Daily questions (2 of 8)" opens the list; each question is a row of its own that
     opens to its answers, shows the answer at its right once given, and closes when one is chosen */
  if (accordion) return (
    <Box role="region" aria-label="Your day" $inside>
      <AccHead type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(o => !o)}>
        <span>Daily questions <small>({answered} of 8)</small></span>
        <Chevron $open={open} />
      </AccHead>
      {open && (
        <AccList id={bodyId} ref={accListRef}
          onKeyDown={e => { if (e.key === 'Escape' && openQ) { e.preventDefault(); setOpenQ(null); } }}>
          {questions.map(([label, answer, said]) => (
            <li key={label}>
              <button type="button" data-q={label} aria-expanded={openQ === label} onClick={() => setOpenQ(q => (q === label ? null : label))}>
                <span>{label}</span>
                {said && <em>{said}</em>}
                <Chevron $open={openQ === label} />
              </button>
              {openQ === label && <div className="answer">{answer}</div>}
            </li>
          ))}
          <li>
            <button type="button" data-q="notes" aria-expanded={openQ === 'notes'} onClick={() => setOpenQ(q => (q === 'notes' ? null : 'notes'))}>
              <span>Notes</span>
              {values.notes?.trim() && <em>Added</em>}
              <Chevron $open={openQ === 'notes'} />
            </button>
            {openQ === 'notes' && <div className="answer" style={{ display: 'block' }}>{notes}</div>}
          </li>
        </AccList>
      )}
    </Box>
  );

  return (
    <Box role="region" aria-label="Your day" $inside={inside}>
      <Bar type="button" $foot={inside && !open} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(o => !o)}>
        <span><span className="title">Your day</span><span className="count"> · {answered} of 8</span></span>
        <span className="hint">{open ? 'Hide' : answered === 8 ? 'All answered' : 'Tap to answer'}</span>
      </Bar>
      {open && (
        <Body id={bodyId}>
          <Grid>
            {questions.map(([label, answer]) => <Item key={label}><span>{label}</span>{answer}</Item>)}
          </Grid>
          <NotesRow>
            <span>Notes</span>
            {notes}
          </NotesRow>
        </Body>
      )}
    </Box>
  );
}

/* The notes box keeps what's typed to itself and hands it on only once typing
   pauses (or the box is left). Sending every keystroke re-rendered the whole
   page through the entries store, and a save landing mid-word put back older
   text, so typing stalled and letters went missing. While the box has focus,
   the saved value never overwrites the draft. */
const NOTES_PAUSE_MS = 700;

function NotesBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sent = useRef(value);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  useEffect(() => { if (!focused.current) { setDraft(value); sent.current = value; } }, [value]);

  const flush = (v: string) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (v !== sent.current) { sent.current = v; commitRef.current(v); }
  };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Leaving the page mid-pause still keeps what was typed
  useEffect(() => () => flush(draftRef.current), []);

  return (
    <BoxText value={draft} rows={2} placeholder="Anything else about today?"
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; flush(draftRef.current); }}
      onChange={e => {
        const v = e.target.value;
        setDraft(v);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flush(v), NOTES_PAUSE_MS);
      }} />
  );
}
