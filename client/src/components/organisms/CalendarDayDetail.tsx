import styled from 'styled-components';
import { onBackdrop } from '../../styles/darkBackdrop.js';
import { PillButton } from '../atoms/PillButton.js';
import { useNavigate } from 'react-router-dom';
import { CalendarDayAgenda } from './CalendarDayAgenda.js';
import type { CalendarBillItem } from '../../types/finance.js';
import type { Holiday } from '../../utils/holidays.js';

import type { DecryptedPost } from '@shared/crypto/types';
import type { Topic } from '../../types/topics.js';

/* ── Styled ── */

const Panel = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-app);
  /* Dark: see-through, so the lit sheet behind the page shows */
  ${onBackdrop}
`;

const DayHeader = styled.div`
  margin: 0 24px;
  padding: 24px 0 18px;
  border-bottom: 1px solid var(--border-default);
  flex-shrink: 0;
  /* Wide screens: the Add pill keeps clear of the reminders bell in the top-right corner */
  @media (min-width: 1025px) and (hover: hover) { padding-right: 52px; }
  @media (max-width: 900px) { margin: 0; }
`;

const DayNumberRow = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
`;

const BigDayNumber = styled.div`
  font-family: var(--font-display);
  font-size: 56px;
  font-weight: 300;
  line-height: 1;
  color: var(--text-secondary);
`;

const WeekdayLabel = styled.div`
  font-family: var(--font-sans);
  font-size: 18px;
  font-weight: 400;
  letter-spacing: normal;
  text-transform: none;
  color: var(--text-muted);
`;

const CountLine = styled.div`
  margin-top: 6px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

const List = styled.div`
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 12px 0 48px;
`;

/* The chained list's room at the panel's sides (none on phones, where the panel has its own gutters) */
const ListPad = styled.div`
  padding: 0 24px;
  @media (max-width: 900px) { padding: 0; }
  & > ol { margin-top: 6px; }
`;

const EmptyMsg = styled.div`
  padding: 20px 24px;
  font-size: 15px;
  color: var(--text-muted);
  text-align: left;
  @media (max-width: 900px) { padding: 20px 0; }
`;

/* ── Component ── */

interface CalendarDayDetailProps {
  dateStr: string;
  entries: DecryptedPost[];
  allTopics: Topic[];
  accentColor: string;
  eventTopicIds: Set<number>;
  taskTopicIds: Set<number>;
  onClose: () => void;
  /** Bills due this day (Finance, when switched on). */
  bills?: CalendarBillItem[];
  /** US holidays on this day (when switched on) */
  holidays?: Holiday[];
}

export function CalendarDayDetail({
  dateStr, entries, allTopics, eventTopicIds, taskTopicIds, bills = [], holidays = [],
}: CalendarDayDetailProps) {
  const navigate = useNavigate();

  const date = new Date(dateStr + 'T00:00:00');
  const dayNum = date.getDate();
  const weekday = date.toLocaleDateString('en-US', { weekday: 'long' });

  const eventCount = entries.filter(e => {
    const taxId = (e.metadata as Record<string, unknown>)?._taxonomyId as number | undefined;
    return taxId !== undefined && eventTopicIds.has(taxId);
  }).length;

  const taskCount = entries.filter(e => {
    const taxId = (e.metadata as Record<string, unknown>)?._taxonomyId as number | undefined;
    return taxId !== undefined && taskTopicIds.has(taxId);
  }).length;

  const countParts: string[] = [];
  if (entries.length > 0) countParts.push(`${entries.length} ${entries.length === 1 ? 'item' : 'items'}`);
  if (eventCount > 0) countParts.push(`${eventCount} ${eventCount === 1 ? 'event' : 'events'}`);
  if (taskCount > 0) countParts.push(`${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`);
  const countLine = countParts.join(' · ');

  const getTopicForEntry = (entry: DecryptedPost) => {
    const taxId = (entry.metadata as Record<string, unknown>)?._taxonomyId as number | undefined;
    return taxId ? allTopics.find(t => t.id === taxId) : undefined;
  };

  return (
    <Panel>
      <DayHeader>
        <DayNumberRow>
          <BigDayNumber>{dayNum}</BigDayNumber>
          <WeekdayLabel>{weekday}</WeekdayLabel>
          <PillButton type="button" style={{ marginLeft: 'auto' }} onClick={() => navigate('/journal', { state: { newEntryDate: dateStr, from: '/calendar' } })}>
            Add
          </PillButton>
        </DayNumberRow>
        {countLine && <CountLine>{countLine}</CountLine>}
      </DayHeader>

      <List>
        {/* The day as a chained list, as the Day view draws it: the holiday first, then bills due, then the
            day's items by time, today's active one highlighted */}
        {entries.length === 0 && bills.length === 0 && holidays.length === 0
          ? <EmptyMsg>Nothing on this day.</EmptyMsg>
          : (
            <ListPad>
              <CalendarDayAgenda dateStr={dateStr} label={`${weekday} ${dayNum}`} entries={entries} taskTopicIds={taskTopicIds}
                getTopicForEntry={getTopicForEntry} bills={bills} onBillClick={() => navigate('/finance')} holidays={holidays} />
            </ListPad>
          )}
      </List>
    </Panel>
  );
}
