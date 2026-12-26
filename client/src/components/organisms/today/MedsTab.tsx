import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import type { DecryptedPost } from '@shared/crypto/types';
import { Icon } from '../../atoms/core/Icon.jsx';
import { AsNeededList } from '../AsNeededMeds.js';
import { QuickChangeForm } from '../HealthQuickLog.js';
import { useAsNeededDoses } from '../../../hooks/useAsNeededDoses.js';
import { useCreateEntry } from '../../../hooks/useCreateEntry.js';
import { useNewEntryInJournal, useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { usePriorityList } from '../../../hooks/usePriorityList.js';
import { useSaveFields } from '../../../hooks/useSaveFields.js';
import type { useTodayDoses } from '../../../hooks/useTodayDoses.js';
import { showFlash } from '../../../services/flashNotice.js';
import { trySave } from '../../../services/trySave.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import type { ScheduledDose } from '../../../types/health.js';
import { formatTime12h, toDateStr } from '../../../utils/dateUtils.js';
import { fieldsOf } from '../../../utils/entryFields.js';
import { entryTitleText } from '../../../utils/entryTitle.js';
import { topicEntries } from '../../../utils/topicIndex.js';
import { DayStepper } from './DayStepper.js';
import { DashedAdd, Problem, Quiet, TCard, TLabel, TStack, TodayStatus } from './todayParts.js';

/* ── Meds: today's doses, then how you're feeling ── */

const DoseCard = styled(TCard)`
  display: flex;
  align-items: center;
  gap: 12px;
  .text { flex: 1; min-width: 0; }
  .name { display: block; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
  .log {
    flex: none;
    min-height: 38px;
    padding: 0 16px;
    border: 1px solid var(--color-accent-line, var(--color-accent));
    border-radius: 999px;
    background: transparent;
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 600;
    color: var(--color-accent-soft, var(--color-accent));
    cursor: pointer;
  }
  .log[data-taken] { border-color: var(--border-control, var(--border-strong)); color: var(--text-muted); font-weight: 400; }
  .log:disabled { opacity: 0.5; cursor: default; }
  .log:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* Refills: a prescription waiting at the pharmacy, on an amber-tinted card with an amber button */
const RefillCard = styled(TCard)`
  --amber: var(--chart-amber, #e0ae68);
  border-color: color-mix(in srgb, var(--amber) 35%, var(--border-subtle));
  background: color-mix(in srgb, var(--amber) 10%, var(--today-card, var(--bg-panel)));
  padding: 16px 16px 16px;
  .top { display: flex; align-items: flex-start; gap: 14px; }
  .tile { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: color-mix(in srgb, var(--amber) 22%, transparent); color: var(--amber); }
  .name { display: block; font-size: 17px; font-weight: 500; color: var(--text-primary); overflow-wrap: anywhere; }
  .ready { display: block; margin-top: 3px; font-size: 14px; color: var(--amber); }
  .focus { display: block; margin-top: 4px; padding: 0; border: none; background: none; font-family: var(--font-sans); font-size: 13px; color: var(--color-accent-soft, var(--color-accent)); cursor: pointer; text-align: left; }
  .focus:hover { text-decoration: underline; }
  .done {
    width: 100%; min-height: 44px; margin-top: 14px; padding: 0 16px; border: none; border-radius: 999px;
    background: var(--amber); font-family: var(--font-sans); font-size: 15px; font-weight: 600; color: #15181d; cursor: pointer;
  }
  .done:disabled { opacity: 0.5; cursor: default; }
  .focus:focus-visible, .done:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* How are you feeling?: one box and a few quick answers */
const FeelingCard = styled(TCard).attrs({ as: 'section' })`
  margin-top: 28px;
  padding: 20px 18px 18px;
  & > h3 { margin: 0 0 14px; font: 500 17px var(--font-sans); color: var(--text-primary); }
  & input {
    width: 100%; height: 48px; padding: 0 16px; border: 1px solid var(--border-control, var(--border-card)) !important; border-radius: 12px;
    background: transparent; font: 400 15px var(--font-sans); color: var(--text-primary); outline: none;
  }
  & input:focus { border-color: var(--color-accent-line) !important; }
  & input::placeholder { color: var(--text-muted); }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .chips button {
    min-height: 38px; padding: 0 16px; border: 1px solid var(--border-control, var(--border-card)); border-radius: 999px;
    background: none; font: 400 14px var(--font-sans); color: var(--text-primary); cursor: pointer;
  }
  .chips button:hover { border-color: var(--color-accent-line); }
  .chips button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .chips button:disabled { opacity: 0.6; cursor: default; }
`;

/* Log a change: the Health dashboard's own form (its box, date and Log button) on a card like the one above */
const ChangeCard = styled(TCard).attrs({ as: 'section' })`
  margin-top: 28px;
  padding: 20px 18px 18px;
  & > h3 { margin: 0 0 14px; font: 500 17px var(--font-sans); color: var(--text-primary); }
`;

const FEELINGS = ['Feeling good', 'Tired', 'Headache', 'Allergies'];
/** Morning, Afternoon or Evening, from a dose's time */
const partOfDay = (hhmm: string): string => {
  const hour = Number(hhmm.split(':')[0]);
  if (Number.isNaN(hour)) return formatTime12h(hhmm);
  return hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
};

/* The day's doses' heading with the day picker across from it: ‹ Thu, Dec 10, 2026 ›. The date's own
   <input type="date"> lies invisibly over it, so a tap opens the calendar */
const DosesHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 0 10px;
  & > h3 { margin: 0 4px; }
`;

/** `day` / `onDay` (the tab view): the day showing and changing it, from the picker beside the doses' heading */
export function MedsTab({ doses, symptom = true, day, onDay }: { doses: ReturnType<typeof useTodayDoses>; symptom?: boolean; day?: string; onDay?: (day: string) => void }) {
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  const newEntry = useNewEntryInJournal();
  const openInJournal = useOpenInJournal();
  const save = useSaveFields();
  const createEntry = useCreateEntry();
  const allTopics = useEntriesStore(s => s.allTopics);
  const medTopic = allTopics.find(topic => topic.name.toLowerCase() === 'medication')?.id;
  const medications = useEntriesStore(s => topicEntries(s.decryptedEntries, medTopic));
  const { items: priorities, write: writePriorities, add: addPriority } = usePriorityList();
  const all: ScheduledDose[] = doses.groups.flatMap(group => group.doses);
  const asNeeded = useAsNeededDoses(day);
  const left = all.filter(dose => !doses.isTaken(dose)).length;
  const [feeling, setFeeling] = useState('');
  const [logging, setLogging] = useState(false);
  const [logged, setLogged] = useState('');

  // Refills: the medications being taken whose prescription is ready to pick up
  const nameOf = (entry: DecryptedPost) => String(fieldsOf(entry).medicationName ?? '').trim() || entryTitleText(entry.content) || 'Medication';
  const refills = medications.filter(entry => fieldsOf(entry).refillReady === true && fieldsOf(entry).isActive !== false);
  // The priority that names it, if there is one ("Priority 4 in Focus")
  const priorityFor = (name: string) => priorities.findIndex(item => !item.done && item.text.toLowerCase().includes(name.toLowerCase())) + 1;
  const toFocus = () => setParams(prev => { const next = new URLSearchParams(prev); next.set('tab', 'focus'); return next; }, { replace: true });
  // Picked up: the refill leaves the list, and the priority that was the errand is ticked done
  const pickedUp = (entry: DecryptedPost) => {
    const name = nameOf(entry).toLowerCase();
    const errand = (text: string) => text.toLowerCase().includes(name) && /pick\s?-?up|refill|pharmacy|prescription/i.test(text);
    void trySave(save(entry, { ...fieldsOf(entry), refillReady: false })).then(saved => {
      if (!saved) return;
      if (priorities.some(item => !item.done && errand(item.text))) {
        void trySave(writePriorities(priorities.map(item => (!item.done && errand(item.text) ? { ...item, done: true } : item))));
      }
    });
  };
  // The highlight: a prescription to pick up; with none waiting, the first dose not taken yet
  const nextDose = refills.length === 0 ? all.find(dose => !doses.isTaken(dose)) : undefined;
  const status = [
    refills.length > 0 ? `${refills.length} ${refills.length === 1 ? 'pickup' : 'pickups'}` : '',
    all.length > 0 ? (left > 0 ? `${left} ${left === 1 ? 'dose' : 'doses'}` : 'All taken') : '',
  ].filter(Boolean).join(' · ');

  // A symptom, logged now as a Symptom entry. "Feeling good" is no symptom: it is kept as a note in the
  // journal, so the Symptoms page and Reports never count a good day as a day with symptoms. No severity:
  // none was asked for, so none is made up (it can be set on the entry)
  const logFeeling = async (text: string) => {
    const name = text.trim();
    if (!name || logging) return;
    setLogging(true);
    const now = new Date();
    const id = /^feeling (good|great|fine|well|ok|okay)\b/i.test(name)
      ? await createEntry({ name: 'Journal', icon: 'book' }, name, {})
      : await createEntry({ name: 'Symptom', icon: 'flask' }, name, {
        symptomName: name, occurredDate: toDateStr(now),
        occurredTime: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, duration: '', notes: '',
      });
    setLogging(false);
    if (id === null) { showFlash('That didn’t save. Try again.'); return; }
    setFeeling('');
    setLogged(`Logged ${name}`);
    setTimeout(() => setLogged(''), 2600);
  };

  return (
    <section aria-label="Meds">
      <TodayStatus>{status}</TodayStatus>
      {refills.length > 0 && (<>
        <TLabel style={{ marginTop: 0 }}><span>Refills</span></TLabel>
        <TStack style={{ gap: 18, marginBottom: 26 }}>
          {refills.map(entry => {
            const name = nameOf(entry);
            const at = priorityFor(name);
            return (
              <RefillCard key={entry.id} aria-label={`${name}: prescription ready for pickup`}>
                <div className="top">
                  <span className="tile" aria-hidden="true"><Icon name="pill" size={20} /></span>
                  <div>
                    <span className="name">{name}</span>
                    <span className="ready">Prescription ready for pickup</span>
                    {/* The errand's place in Focus; with none there yet, one tap puts it there */}
                    {at > 0
                      ? <button type="button" className="focus" onClick={toFocus}>Priority {at} in Focus</button>
                      : <button type="button" className="focus" onClick={() => void trySave(addPriority(`Pick up ${name}`))}>Add to Focus</button>}
                  </div>
                </div>
                <button type="button" className="done" onClick={() => pickedUp(entry)}>Mark picked up</button>
              </RefillCard>
            );
          })}
        </TStack>
      </>)}
      <DosesHead>
        <TLabel style={{ margin: 0 }}><span>{doses.isToday === false ? 'That day’s doses' : 'Today’s doses'}</span></TLabel>
        {/* The day picker, where the doses are (never a day ahead: a dose can't be logged before its day) */}
        {day && onDay && <DayStepper day={day} onDay={onDay} />}
      </DosesHead>
      <TStack style={{ gap: 18 }}>
        {all.length === 0 && <TCard><Quiet>No doses scheduled. A medication with reminder times shows here.</Quiet></TCard>}
        {all.map(dose => {
          const taken = doses.isTaken(dose);
          const log = doses.logOf(dose) as { takenAt?: string } | undefined;
          const at = taken && log?.takenAt ? new Date(log.takenAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
          // With nothing to pick up, the next dose to take is the highlighted card, its button filled
          if (dose === nextDose) return (
            <RefillCard key={`${dose.medicationPostId}-${dose.time}`} data-next-dose="" aria-label={`${dose.medicationName}: the next dose`}>
              <div className="top">
                <span className="tile" aria-hidden="true"><Icon name="pill" size={20} /></span>
                <div>
                  <button type="button" className="name" onClick={() => openInJournal(dose.medicationPostId)}
                    style={{ padding: 0, border: 'none', background: 'none', textAlign: 'left', fontFamily: 'inherit', cursor: 'pointer' }}>
                    {dose.medicationName}
                  </button>
                  <span className="ready" title={[dose.dosage, formatTime12h(dose.time)].filter(Boolean).join(' · ')}>{partOfDay(dose.time)} · not logged yet</span>
                </div>
              </div>
              <button type="button" className="done" disabled={!doses.loaded} aria-label={`Log ${dose.medicationName} as taken`}
                onClick={() => void doses.setTaken(dose, true)}>
                Log dose
              </button>
            </RefillCard>
          );
          return (
            <DoseCard key={`${dose.medicationPostId}-${dose.time}`}>
              <div className="text">
                <button type="button" className="name" onClick={() => openInJournal(dose.medicationPostId)}
                  style={{ padding: 0, border: 'none', background: 'none', textAlign: 'left', fontFamily: 'inherit', color: 'inherit', cursor: 'pointer' }}>
                  {dose.medicationName}
                </button>
                <Quiet style={{ fontSize: 13 }} title={[dose.dosage, formatTime12h(dose.time)].filter(Boolean).join(' · ')}>
                  {partOfDay(dose.time)} · {taken ? (at ? `taken ${at}` : 'taken') : 'not logged yet'}
                </Quiet>
              </div>
              <button type="button" className="log" data-taken={taken ? '' : undefined} disabled={!doses.loaded}
                aria-label={taken ? `Mark ${dose.medicationName} not taken` : `Log ${dose.medicationName} as taken`}
                onClick={() => void doses.setTaken(dose, !taken)}>
                {taken ? 'Undo' : 'Log dose'}
              </button>
            </DoseCard>
          );
        })}
        <DashedAdd type="button" onClick={() => (medTopic !== undefined ? newEntry(medTopic) : navigate('/health/meds'))}>
          <Icon name="plus" size={18} strokeWidth={2} />Add medication
        </DashedAdd>
      </TStack>
      {/* As needed: Take one logs a dose now, as many times a day as it is taken */}
      {asNeeded.meds.length > 0 && (<>
        <TLabel><span>As needed</span></TLabel>
        <TCard><AsNeededList state={asNeeded} /></TCard>
      </>)}
      {doses.error && <Problem role="alert">{doses.error}</Problem>}
      {symptom && (
        <FeelingCard aria-label="How are you feeling?">
          <h3>How are you feeling?</h3>
          <form onSubmit={(event: FormEvent) => { event.preventDefault(); void logFeeling(feeling); }}>
            <input value={feeling} placeholder="Log a symptom or note" aria-label="Log a symptom or note" maxLength={200} data-underline=""
              onChange={event => setFeeling(event.target.value)} />
          </form>
          <div className="chips" role="group" aria-label="Quick answers">
            {FEELINGS.map(each => <button key={each} type="button" disabled={logging} onClick={() => void logFeeling(each)}>{each}</button>)}
          </div>
          {logged && <Quiet role="status" style={{ marginTop: 10, fontSize: 13 }}>{logged}</Quiet>}
        </FeelingCard>
      )}
      {/* Something changed (a new dose, cut out dairy): saved to Changes, which Reports line up against the data */}
      {symptom && (
        <ChangeCard aria-label="Log a change">
          <h3>Log a change</h3>
          <QuickChangeForm />
        </ChangeCard>
      )}
    </section>
  );
}
