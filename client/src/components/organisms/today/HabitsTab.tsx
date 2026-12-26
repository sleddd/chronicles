import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { HabitCard } from '../HabitCard.js';
import { useHabits } from '../../../hooks/useHabits.js';
import { useNewEntryInJournal, useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { toDateStr } from '../../../utils/dateUtils.js';
import { weekOf } from '../../../utils/planner.js';
import { DayStepper } from './DayStepper.js';
import { CenterLink, DashedAdd, Quiet, TCard } from './todayParts.js';

/* ── Habits: the week, a card a habit ── */

/* A card a habit, never wider than 400px: they sit side by side as the width allows and wrap,
   down to one a row on a narrow screen (or in a narrow dashboard card) */
const HabitGrid = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px;
  & > * { flex: 1 1 300px; max-width: 400px; min-width: 0; }
`;

/** `day` / `onDay`: the page's date (its ‹ › and this week's strip both change it) */
export function HabitsTab({ day: givenDay, onDay }: { day?: string; onDay?: (day: string) => void } = {}) {
  const { habits, count, setCount, loaded, habitTopicId } = useHabits();
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const newEntry = useNewEntryInJournal();
  const today = toDateStr(new Date());
  const [ownDay, setOwnDay] = useState(today);
  // Never a day ahead: nothing can be checked in there yet
  const day = givenDay && givenDay <= today ? givenDay : givenDay ? today : ownDay;
  const setDay = onDay ?? setOwnDay;
  const week = weekOf(day);

  return (
    <section aria-label="Habits">
      {/* The day: ‹ › a day at a time, and the date itself opens the calendar (never past today) */}
      <DayStepper day={day} onDay={setDay} outlined />
      <HabitGrid>
        {habits.length === 0 && <TCard><Quiet>No habits yet. Add one and it shows here every day it’s due.</Quiet></TCard>}
        {/* The same card as Planning → Habits (HabitCard) */}
        {habits.map(habit => (
          <HabitCard key={habit.id} habit={habit} days={week} today={today} count={count} setCount={setCount} loaded={loaded}
            onName={() => openInJournal(habit.id)} nameTitle="Open this habit" />
        ))}
        <DashedAdd type="button" onClick={() => (habitTopicId !== undefined ? newEntry(habitTopicId) : navigate('/goals/habits'))}>
          <Icon name="plus" size={18} strokeWidth={2} />New habit
        </DashedAdd>
      </HabitGrid>
      <CenterLink type="button" onClick={() => navigate('/goals/habits')}>View all habits</CenterLink>
    </section>
  );
}
