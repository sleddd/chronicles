import styled from 'styled-components';
import { onBackdrop } from '../../styles/darkBackdrop.js';
import { CalendarHeader } from './CalendarHeader.js';
import { CalendarDayAgenda } from './CalendarDayAgenda.js';
import type { DecryptedPost } from '@shared/crypto/types';
import type { Topic } from '../../types/topics.js';
import type { CalendarViewMode } from '../../views/CalendarView.js';
import type { CalendarBillItem } from '../../types/finance.js';
import type { Holiday } from '../../utils/holidays.js';

const NO_BILLS: CalendarBillItem[] = [];
const NO_HOLIDAYS: Holiday[] = [];

/* ── Styled ── */

const Wrapper = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-app);
  /* Dark: see-through, so the lit sheet behind the page shows */
  ${onBackdrop}
`;

/* "Thursday, October 15", a firmer rule under */
const DayHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 0 24px;
  padding: 4px 0 18px;
  border-bottom: 1px solid var(--border-default);
  flex-shrink: 0;
`;

const DayTitle = styled.h2`
  margin: 0;
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 300;
  color: var(--text-secondary);
  @media (max-width: 480px) { font-size: 22px; }
`;

const List = styled.div`
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 0 24px;
`;

const EmptyMsg = styled.div`
  padding: 28px 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* ── Component ── */

interface CalendarDayViewProps {
  dateStr: string;
  entries: DecryptedPost[];
  allTopics: Topic[];
  accentColor: string;
  eventTopicIds: Set<number>;
  taskTopicIds: Set<number>;
  viewMode: CalendarViewMode;
  currentDate: Date;
  getTopicForEntry: (entry: DecryptedPost) => Topic | undefined;
  /** Bills due this day (Finance on) */
  bills?: CalendarBillItem[];
  onBillClick?: (bill: CalendarBillItem) => void;
  /** US holidays on this day (when switched on) */
  holidays?: Holiday[];
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onViewMode: (mode: CalendarViewMode) => void;
}

export function CalendarDayView({
  dateStr, entries, accentColor, taskTopicIds, viewMode,
  getTopicForEntry, onPrev, onNext, onToday, onViewMode, bills = NO_BILLS, onBillClick, holidays = NO_HOLIDAYS,
}: CalendarDayViewProps) {
  const date = new Date(dateStr + 'T00:00:00');
  const monthYear = date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const title = (
    <>{monthYear.split(' ')[0]} <span>{date.getFullYear()}</span></>
  );

  const dateSubtitle = date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <Wrapper>
      <CalendarHeader
        title={title}
        viewMode={viewMode}
        accentColor={accentColor}
        onPrev={onPrev}
        onNext={onNext}
        onToday={onToday}
        onViewMode={onViewMode}
      />
      <DayHead>
        <DayTitle>{dateSubtitle}</DayTitle>
      </DayHead>

      <List>
        {entries.length === 0 && bills.length === 0 && holidays.length === 0 && <EmptyMsg>Nothing on this day.</EmptyMsg>}
        {(entries.length > 0 || bills.length > 0 || holidays.length > 0) && (
          <CalendarDayAgenda dateStr={dateStr} label={dateSubtitle} entries={entries} taskTopicIds={taskTopicIds}
            getTopicForEntry={getTopicForEntry} bills={bills} onBillClick={onBillClick} holidays={holidays} />
        )}
      </List>
    </Wrapper>
  );
}
