import { useMemo, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import styled from 'styled-components';
import { DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Icon } from '../../atoms/core/Icon.jsx';
import { TickMark } from '../../atoms/TickMark.js';
import { AutoTextarea } from '../../molecules/fields/AutoTextarea.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { usePlanData } from '../../../hooks/usePlanData.js';
import { usePriorityList } from '../../../hooks/usePriorityList.js';
import { useStartTimerFor } from '../../../hooks/useStartTimerFor.js';
import { useNow, useRunningTimer } from '../../../hooks/useTimeTracking.js';
import { trySave } from '../../../services/trySave.js';
import { useTimeStore } from '../../../stores/timeStore.js';
import { toDateStr } from '../../../utils/dateUtils.js';
import { formatClock, startTimer, timeByEntry } from '../../../utils/timeTracking.js';
import { AddLine } from './AddLine.js';
import { Quiet, TCard, TStack, TickBtn, WideButton } from './todayParts.js';

/* ── Focus: the priorities, and time spent focused today ── */

const PCard = styled(TCard)`
  position: relative;
  display: flex;
  /* One row, flat across the top: the number's box, the capitals of the text's first line and the tick's
     ring all start on the same line (about 5px into the row), below the × on the corner */
  align-items: flex-start;
  gap: 12px;
  /* The × sits on the top right corner (14px of it over the card): the row starts below it */
  padding: 18px 14px 14px 12px;
  /* The whole card is picked up and dropped: no handle */
  cursor: grab;
  touch-action: manipulation;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Num = styled.span`
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  /* Its top edge on the line the text's tall letters and the tick's ring start at (measured from a
     screenshot: 3px into the row) */
  margin-top: 3px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-accent-soft, var(--color-accent));
`;

const PText = styled(AutoTextarea)`
  flex: 1;
  min-width: 0;
  padding: 0;
  resize: none;
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
  color: var(--text-primary);
  background: transparent;
  &[data-done] { text-decoration: line-through; color: var(--text-muted); }
`;

/* Remove: a small round × on the card's top right corner */
const RemoveBtn = styled.button`
  position: absolute;
  top: -8px;
  right: -8px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: 50%;
  background: var(--bg-app);
  color: var(--text-muted);
  cursor: pointer;
  /* Easier to tap than it looks */
  &::before { content: ''; position: absolute; inset: -8px; border-radius: 50%; }
  @media (hover: hover) { &:hover { color: var(--color-danger); border-color: var(--color-danger); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

function PriorityCard({ id, n, text, done, onToggle, onCommit, onRemove }: {
  id: string; n: number; text: string; done: boolean; onToggle: () => void; onCommit: (text: string) => void; onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const [draft, setDraft] = useState<string | null>(null);
  // Escape leaves the field too, and its blur still sees what was typed: this tells it not to save
  const cancelled = useRef(false);
  const commit = () => {
    if (!cancelled.current && draft !== null && draft.trim() !== text) onCommit(draft.trim());
    cancelled.current = false;
    setDraft(null);
  };
  // While its text is being edited, a drag inside it selects words: it never picks the card up
  const keepWhileEditing = (event: MouseEvent<HTMLTextAreaElement> | TouchEvent<HTMLTextAreaElement>) => {
    if (document.activeElement === event.currentTarget) event.stopPropagation();
  };
  return (
    // The card itself is dragged (a short hold on touch) and dropped where it should go; focused, Space picks
    // it up and the arrows move it. Keys typed in its text or on its buttons are theirs, never a pick-up
    <PCard ref={setNodeRef} {...attributes} {...listeners} aria-label={`Priority ${n}: ${text}. Drag to reorder`}
      onKeyDown={event => { if (event.target === event.currentTarget) listeners?.onKeyDown?.(event); }}
      style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 2 : undefined, opacity: isDragging ? 0.75 : 1 }}>
      <Num aria-hidden="true">{n}</Num>
      <PText rows={1} value={draft ?? text} aria-label={`Priority ${n}`} data-done={done ? '' : undefined}
        onChange={event => setDraft(event.target.value.replace(/\n/g, ' '))}
        onBlur={commit} onMouseDown={keepWhileEditing} onTouchStart={keepWhileEditing}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === 'Escape') { cancelled.current = true; event.currentTarget.blur(); }
        }} />
      <TickBtn type="button" role="checkbox" aria-checked={done} aria-label={done ? `Mark “${text}” not done` : `Mark “${text}” done`} onClick={onToggle}
        style={{ position: 'relative', width: 26, height: 20, marginTop: 1 }}>
        <TickMark checked={done} size={20} />
      </TickBtn>
      <RemoveBtn type="button" aria-label={`Remove “${text}”`} title="Remove" onClick={onRemove}>
        <Icon name="x" size={12} strokeWidth={2.6} />
      </RemoveBtn>
    </PCard>
  );
}

const FocusHead = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 14px;
  .big { font-size: 20px; font-weight: 500; }
  .big.running { color: var(--color-accent-soft, var(--color-accent)); font-variant-numeric: tabular-nums; }
`;

const Ring = styled.span<{ $on: boolean }>`
  flex: none;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  border: 5px solid ${({ $on }) => ($on ? 'var(--color-accent)' : 'var(--progress-track, var(--border-strong))')};
`;

export function FocusTab() {
  const { items, write, add } = usePriorityList();
  const { tasks } = usePlanData();
  const openInJournal = useOpenInJournal();
  const sessions = useTimeStore(s => s.sessions);
  const timeLoaded = useTimeStore(s => s.loaded);
  const apply = useTimeStore(s => s.apply);
  const timer = useRunningTimer();
  const startFor = useStartTimerFor();
  const now = useNow(!!timer.running);
  const sensors = useSensors(
    // As on Planning's boards: a mouse drags after 5px, touch after a short hold, so a swipe still scrolls
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Time tracked today on anything, and the next block planned for today that isn't done
  const today = toDateStr(now);
  const focusedMs = useMemo(() => {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    let total = 0;
    for (const ms of timeByEntry(sessions, start, now).values()) total += ms;
    return total;
  }, [sessions, now]);
  const next = useMemo(() => {
    const nowClock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const planned = tasks
      .filter(task => !task.completed && task.fields.scheduledDate === today && typeof task.fields.scheduledTime === 'string' && task.fields.scheduledTime)
      .sort((a, b) => String(a.fields.scheduledTime).localeCompare(String(b.fields.scheduledTime)));
    return [...planned].reverse().find(task => String(task.fields.scheduledTime) <= nowClock) ?? planned[0];
  }, [tasks, today, now]);
  const runningTask = timer.running ? tasks.find(task => task.id === timer.running!.entryId) : undefined;

  const [starting, setStarting] = useState(false);
  const start = async () => {
    if (!timeLoaded || starting) return;
    if (next) { apply(list => startTimer(list, next.id, new Date(), crypto.randomUUID())); return; }
    setStarting(true);
    await trySave(startFor('Focus session'), 'The timer didn’t start. Try again.');
    setStarting(false);
  };

  return (
    <section aria-label="Focus">
      <TStack>
        <DndContext sensors={sensors} collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            const from = items.findIndex(item => item.id === active.id);
            const to = items.findIndex(item => item.id === over.id);
            if (from >= 0 && to >= 0) void trySave(write(arrayMove(items, from, to)));
          }}>
          <SortableContext items={items.map(item => item.id)} strategy={verticalListSortingStrategy}>
            {items.map((item, index) => (
              <PriorityCard key={item.id} id={item.id} n={index + 1} text={item.text} done={item.done}
                onRemove={() => void trySave(write(items.filter(each => each.id !== item.id)))}
                onToggle={() => void trySave(write(items.map(each => (each.id === item.id ? { ...each, done: !each.done } : each))))}
                // Emptied, it is removed
                onCommit={text => void trySave(write(text ? items.map(each => (each.id === item.id ? { ...each, text } : each)) : items.filter(each => each.id !== item.id)))} />
            ))}
          </SortableContext>
        </DndContext>
        <AddLine label="Add priority" placeholder="What matters most?" onAdd={add} />
      </TStack>

      <TCard $tint style={{ marginTop: 22, padding: '18px 16px' }} aria-label="Focus time">
        <FocusHead>
          <Ring $on={!!timer.running} aria-hidden="true" />
          <div>
            {timer.running
              ? <div className="big running" role="timer">{formatClock(timer.elapsedMs)}</div>
              : <div className="big">{Math.round(focusedMs / 60_000)} min focused</div>}
            <Quiet>
              {timer.running
                ? (runningTask ? `On: ${runningTask.title}` : 'A timer is running')
                : next ? <>Next block: <button type="button" onClick={() => openInJournal(next.id)}
                  style={{ padding: 0, border: 'none', background: 'none', font: 'inherit', color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}>{next.title}</button></>
                  : 'Nothing planned next. A session is timed on its own.'}
            </Quiet>
          </div>
        </FocusHead>
        {timer.running
          ? <WideButton type="button" $quiet onClick={timer.stop}>Stop</WideButton>
          : <WideButton type="button" disabled={!timeLoaded || starting} onClick={() => void start()}>Start a focus session</WideButton>}
      </TCard>
    </section>
  );
}
