import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { TickMark } from '../../atoms/TickMark.js';
import { Ring } from '../../molecules/WellnessPage.js';
import { QuickExerciseCard } from '../HealthQuickLog.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { useTimeStore } from '../../../stores/timeStore.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { useRoutineChecklist } from '../../../hooks/useRoutineChecklist.js';
import { useNow } from '../../../hooks/useTimeTracking.js';
import { useAiReady } from '../../../hooks/useAiReady.js';
import { formatTime12h, toDateStr } from '../../../utils/dateUtils.js';
import { fieldsOf } from '../../../utils/entryFields.js';
import { exerciseTypeLabel } from '../../../utils/exerciseSummary.js';
import type { RoutineSlot } from '../../../utils/routines.js';
import { formatClock, runningSession, sessionMs, startTimer, stopTimer } from '../../../utils/timeTracking.js';
import { topicEntries } from '../../../utils/topicIndex.js';

/*
 * The dashboard's tab view → Exercise (the user's mockup): today's exercise schedule in a wide card —
 * its sessions under the time of day they're set for, each to tick or to time — and at the side the
 * quick log, then how much of today's moving is done. The schedule is useRoutineChecklist's, so a
 * tick here is the same Exercise entry the Health pages' schedule writes.
 */

const Layout = styled.div`
  container: exercise / inline-size;
  font-family: var(--font-sans);
  color: var(--text-primary);
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 28%); gap: 30px; align-items: start; }
  @container exercise (max-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr); } }
  .card { min-width: 0; padding: 26px 26px 24px; border: 1px solid var(--border-subtle); border-radius: 16px; background: var(--bg-panel); }
  @container exercise (max-width: 560px) { .card { padding: 20px 16px 18px; } }
  .side { display: flex; flex-direction: column; gap: 28px; }

  .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 20px; border-bottom: 1px solid var(--border-subtle); }
  .head h2 { margin: 0; font-family: var(--font-display); font-size: 22px; font-weight: 300; }
  .head p { margin: 4px 0 0; font-size: 14px; color: var(--text-muted); }
  .edit { flex: none; display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px; border: none; border-radius: 10px; background: var(--bg-tile); font: 500 15px var(--font-sans); color: var(--color-accent-soft, var(--color-accent)); cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .part { display: flex; align-items: baseline; gap: 12px; margin: 26px 2px 10px; }
  .part b { font-size: 12px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-accent-soft, var(--color-accent)); }
  .part span { font-size: 14px; color: var(--text-muted); }
  .rows { border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-tile); overflow: hidden; }
  .row { display: flex; align-items: center; gap: 12px; padding: 16px 16px 16px 12px; }
  .row + .row { border-top: 1px solid var(--border-subtle); }
  .tick { flex: none; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: none; border-radius: 50%; background: none; cursor: pointer; }
  .tick:disabled { opacity: 0.5; cursor: default; }
  .what { flex: 1; min-width: 0; padding: 0; border: none; background: none; text-align: left; font: inherit; color: inherit; cursor: pointer; }
  .what b { display: block; font-size: 16px; font-weight: 500; overflow-wrap: anywhere; }
  .what small { font-size: 14px; color: var(--text-muted); }
  .row[data-done] .what b { text-decoration: line-through; color: var(--text-muted); }
  .what:hover b { color: var(--color-accent-link); }
  .mins { flex: none; padding: 0; border: none; background: none; font: 400 15px var(--font-sans); color: var(--text-primary); white-space: nowrap; font-variant-numeric: tabular-nums; }
  button.mins { color: var(--text-muted); cursor: pointer; }
  .mins[data-timing] { color: var(--color-accent-soft, var(--color-accent)); font-weight: 600; }
  .start { flex: none; display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 16px 0 12px; border: 1px solid color-mix(in srgb, var(--color-accent) 35%, var(--border-subtle)); border-radius: 999px; background: color-mix(in srgb, var(--color-accent) 12%, transparent); font: 600 15px var(--font-sans); color: var(--text-primary); cursor: pointer; }
  .start > span:first-child { color: var(--color-accent-soft, var(--color-accent)); }
  .start[data-on] { border-color: var(--color-accent); background: color-mix(in srgb, var(--color-accent) 26%, transparent); }
  .start:disabled { opacity: 0.5; cursor: default; }
  @container exercise (max-width: 460px) { .start { padding: 0 10px; } .start .word { display: none; } }
  .none { margin: 22px 2px 0; font-size: 15px; color: var(--text-muted); }
  .problem { margin: 14px 2px 0; font-size: 14px; color: var(--color-danger); }

  .ring { display: flex; align-items: center; gap: 18px; padding-bottom: 20px; }
  .ring .big { font-family: var(--font-display); font-size: 24px; font-weight: 400; }
  .ring .small { font-size: 14px; color: var(--text-muted); }
  .line { display: flex; justify-content: space-between; gap: 12px; padding: 14px 0; border-top: 1px solid var(--border-subtle); font-size: 15px; }
  .line span:first-child { font-weight: 500; }
  .line span:last-child { color: var(--text-muted); text-align: right; }
`;

const partOfDay = (hhmm: string): string => {
  const hour = Number(hhmm.split(':')[0]);
  return hour < 11 ? 'Morning' : hour < 15 ? 'Midday' : hour < 18 ? 'Afternoon' : 'Evening';
};

type Checklist = ReturnType<typeof useRoutineChecklist>;

/** Today's schedule as a card: its sessions under the time of day they're set for, each to tick or to time.
 *  `edit` false (the Schedule page itself): no Edit schedule button */
function ScheduleSection({ list, edit = true }: { list: Checklist; edit?: boolean }) {
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const timeLoaded = useTimeStore(s => s.loaded);
  const sessions = useTimeStore(s => s.sessions);
  const apply = useTimeStore(s => s.apply);
  const running = runningSession(sessions);
  const now = useNow(!!running);
  const planned = list.slots.reduce((sum, slot) => sum + (slot.routine.minutes || 0), 0);

  // The timer runs on the routine; stopping it from its row ticks that session done (as on the Health pages)
  const toggleTimer = (slot: RoutineSlot, done: boolean) => {
    if (running?.entryId === slot.routine.id) {
      apply(all => stopTimer(all, new Date()));
      if (!done) void list.setDone(slot, true);
    } else {
      apply(all => startTimer(all, slot.routine.id, new Date(), crypto.randomUUID()));
    }
  };

  return (
        <section className="card" aria-label="Exercise schedule">
          <div className="head">
            <div>
              <h2>Exercise schedule</h2>
              <p>{list.done} of {list.total} done · {planned} min planned</p>
            </div>
            {edit && (
              <button type="button" className="edit" onClick={() => navigate('/health/exercise/schedule')}>
                <Icon name="pencil" size={16} strokeWidth={1.8} />Edit schedule
              </button>
            )}
          </div>
          {list.error && <p className="problem" role="alert">{list.error}</p>}
          {list.total === 0 && <p className="none">Nothing scheduled today. {edit ? 'Edit schedule adds' : 'Add exercise adds'} an exercise with its days and times.</p>}
          {list.groups.map(group => {
            const minutes = group.slots.reduce((sum, slot) => sum + (slot.routine.minutes || 0), 0);
            return (
              <div key={group.time} role="group" aria-label={`${partOfDay(group.time)}, ${formatTime12h(group.time)}`}>
                <div className="part"><b>{partOfDay(group.time)}</b><span>{formatTime12h(group.time)}{minutes ? ` · ${minutes} min` : ''}</span></div>
                <div className="rows">
                  {group.slots.map(slot => {
                    const done = list.isDone(slot);
                    const at = list.doneAt(slot);
                    const timing = running?.entryId === slot.routine.id;
                    const name = slot.routine.name;
                    return (
                      <div key={slot.key} className="row" data-done={done ? '' : undefined}>
                        <button type="button" className="tick" role="checkbox" aria-checked={done} disabled={list.busy === slot.key}
                          aria-label={done ? `Mark ${name} not done` : `Mark ${name} done`} onClick={() => void list.setDone(slot, !done)}>
                          <TickMark checked={done} size={26} />
                        </button>
                        <button type="button" className="what" title="Open this exercise" onClick={() => openInJournal(slot.routine.id)}>
                          <b>{name}</b>
                          <small>{slot.routine.trainingCategory || exerciseTypeLabel(slot.routine.exerciseType)}</small>
                        </button>
                        {timing ? <span className="mins" data-timing="" role="timer">{formatClock(sessionMs(running!, now))}</span>
                          : done && at ? <span className="mins" style={{ color: 'var(--text-muted)' }}>Done {new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
                          : slot.routine.minutes ? <span className="mins">{slot.routine.minutes} min</span>
                          : <button type="button" className="mins" onClick={() => openInJournal(slot.routine.id)}>Set time</button>}
                        <button type="button" className="start" data-on={timing ? '' : undefined} disabled={!timeLoaded}
                          aria-label={timing ? `Stop the timer on ${name} and mark it done` : `Start a timer on ${name}`}
                          onClick={() => toggleTimer(slot, done)}>
                          <MaterialIcon $size={20} aria-hidden="true">{timing ? 'stop' : 'play_arrow'}</MaterialIcon>
                          <span className="word">{timing ? 'Stop' : 'Start'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
  );
}

/** The schedule card on its own (Health → Exercise → Schedule): the Exercise tab's own card */
export function ExerciseScheduleCard({ edit = false }: { edit?: boolean }) {
  const list = useRoutineChecklist();
  return <Layout><ScheduleSection list={list} edit={edit} /></Layout>;
}

export function ExerciseTab() {
  const aiReady = useAiReady();
  const list = useRoutineChecklist();
  const exerciseTopic = useEntriesStore(s => s.allTopics.find(topic => topic.name.toLowerCase() === 'exercise')?.id);
  const logged = useEntriesStore(s => topicEntries(s.decryptedEntries, exerciseTopic));
  const today = toDateStr(new Date());

  const planned = list.slots.reduce((sum, slot) => sum + (slot.routine.minutes || 0), 0);
  // Today's Exercise entries, ticked from the schedule or logged by hand: how many, minutes, distance (miles) and calories
  const moved = useMemo(() => {
    let sessions = 0; let minutes = 0; let miles = 0; let calories = 0;
    for (const entry of logged) {
      const cf = fieldsOf(entry);
      const day = typeof cf.performedDate === 'string' && cf.performedDate ? cf.performedDate : toDateStr(new Date(entry.createdAt));
      if (day !== today) continue;
      sessions++;
      minutes += Number(cf.duration) || 0;
      const distance = Number(cf.distance) || 0;
      miles += cf.distanceUnit === 'km' ? distance * 0.621371 : distance;
      calories += Number(cf.calories) || 0;
    }
    return { sessions, minutes: Math.round(minutes), miles, calories: Math.round(calories) };
  }, [logged, today]);

  return (
    <Layout>
      <div className="cols">
        <ScheduleSection list={list} />

        <div className="side">
          <div className="card"><QuickExerciseCard /></div>
          <section className="card" aria-label="Moved today">
            <div className="ring">
              <Ring done={Math.min(moved.minutes, planned || moved.minutes || 1)} total={planned || moved.minutes || 1} />
              <div>
                <div className="big">{planned ? `${moved.minutes} of ${planned} min` : `${moved.minutes} min`}</div>
                <div className="small">moved today</div>
              </div>
            </div>
            <div className="line"><span>Sessions</span><span>{moved.sessions}{list.total > 0 ? ` · ${list.done} of ${list.total} scheduled` : ''}</span></div>
            <div className="line"><span>Distance</span><span>{moved.miles > 0 ? `${Math.round(moved.miles * 10) / 10} mi` : 'None yet'}</span></div>
            <div className="line"><span>Calories</span><span>{moved.calories > 0 ? `${moved.calories.toLocaleString()} burned` : aiReady ? 'Estimated when you log' : 'None yet'}</span></div>
          </section>
        </div>
      </div>
    </Layout>
  );
}
