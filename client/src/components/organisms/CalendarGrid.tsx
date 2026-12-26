import styled from 'styled-components';
import type { KeyboardEvent } from 'react';
import { onBackdrop } from '../../styles/darkBackdrop.js';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { CalendarHeader } from './CalendarHeader.js';
import { stripHtml, builtinEntryName } from '../../utils/stripHtml.js';
import type { DecryptedPost } from '@shared/crypto/types';
import type { CalendarViewMode } from '../../views/CalendarView.js';
import type { CalendarBillItem } from '../../types/finance.js';
import type { Holiday } from '../../utils/holidays.js';
import { formatCents } from '../../utils/finance.js';

/* ── Helpers ── */

function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function getCalendarDays(year: number, month: number) {
  const firstDay = new Date(year, month, 1);
  const startDow = firstDay.getDay(); // Sun = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const days: { date: Date; isOutside: boolean }[] = [];
  for (let i = startDow - 1; i >= 0; i--) days.push({ date: new Date(year, month - 1, prevMonthDays - i), isOutside: true });
  for (let d = 1; d <= daysInMonth; d++) days.push({ date: new Date(year, month, d), isOutside: false });
  const remaining = 7 - (days.length % 7);
  if (remaining < 7) for (let d = 1; d <= remaining; d++) days.push({ date: new Date(year, month + 1, d), isOutside: true });
  return days;
}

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
  /* The day's list scrolls in under it here, so the grid keeps its own height */
  @media (max-width: 900px) { flex: none; min-height: 560px; }
  @media (max-width: 768px) { min-height: 0; }
`;

const GridArea = styled.div`
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 8px 24px 0;
  overflow: hidden;
`;

/* Sun … Sat, left-aligned over each column, a firmer rule under them */
const WeekdayRow = styled.div`
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  border-bottom: 1px solid var(--border-default);
  border-top: 1px solid var(--border-default);
  padding-top: 12px;
`;

const WeekdayLabel = styled.div`
  padding: 0 14px 12px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* Faint grid lines between cells; none round the outside */
const DaysGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  grid-template-rows: repeat(6, 1fr);
  flex: 1;
  min-height: 0;
`;

const CELL_RULE = 'color-mix(in srgb, var(--border-subtle) 60%, var(--bg-app))';

const DayCell = styled.div<{ $isOutside?: boolean; $isSelected?: boolean; $accentColor?: string }>`
  border-bottom: 1px solid ${CELL_RULE};
  &:not(:nth-child(7n)) { border-right: 1px solid ${CELL_RULE}; }
  padding: 12px 10px 8px;
  cursor: ${({ $isOutside }) => ($isOutside ? 'default' : 'pointer')};
  background: ${({ $isSelected }) => ($isSelected ? 'var(--bg-panel)' : 'transparent')};
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
  position: relative; /* tablets: the dot sits in its bottom-right corner */
  transition: background 0.1s;
  &:hover { background: ${({ $isOutside }) => ($isOutside ? 'transparent' : 'var(--bg-panel)')}; }
`;

/* Today: a filled accent disc with dark ink; the chosen day: accent text */
const DayNumber = styled.div<{ $isToday?: boolean; $isSelected?: boolean; $accentColor: string }>`
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: ${({ $isToday }) => ($isToday ? 600 : 400)};
  color: ${({ $isToday, $isSelected }) =>
    $isToday ? 'var(--bg-sunken)' : $isSelected ? 'var(--color-accent-link)' : 'var(--text-secondary)'};
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: ${({ $isToday }) => ($isToday ? 'var(--color-accent)' : 'transparent')};
  flex-shrink: 0;
  margin: -4px 0 12px -2px; /* room under the day number / today's disc */
`;

/* A dot: one per day with anything on it, one colour (no colour coding by kind) */
const Dot = styled.i<{ $bill?: boolean; $task?: boolean; $holiday?: boolean }>`
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  opacity: 0.5; /* faded: a quiet mark that the day has something on it */
`;

/* A holiday's name in its day's cell: small and muted, up to two lines (it names the
   day, so it is written out — the day's items stay dots) */
const HolidayName = styled.div`
  margin: -6px 0 8px;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 1.3;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
`;

/* ── Mobile list view ── */

const DesktopOnly = styled.div`
  display: contents;
  @media (max-width: 768px) { display: none; }
`;

/* Phones: a compact month — S M T W T F S, centred numbers, a dot per kind
   per day (amber = bill, accent = entry); today a filled accent disc, the
   chosen day on --bg-panel. The day's list shows under it (CalendarView). */
const MobileMonth = styled.div`
  display: none;
  @media (max-width: 768px) {
    display: block;
    flex: none;
    padding: 0 24px 8px;
  }
`;

const MobileWeekdays = styled.div`
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-default);
  span { text-align: center; font-family: var(--font-sans); font-size: 13px; color: var(--text-muted); }
  border-top: 1px solid var(--border-default);
  padding-top: 10px;
`;

const MobileDays = styled.div`
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  row-gap: 4px;
  padding-top: 10px;
`;

const MobileDay = styled.button<{ $selected: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  height: 52px;
  padding: 6px 0 0;
  position: relative; /* the dot sits centred under the number */
  border: none;
  border-radius: 10px;
  background: ${({ $selected }) => ($selected ? 'var(--bg-panel)' : 'transparent')};
  cursor: pointer;
  &:disabled { cursor: default; }
`;

const MobileNum = styled.span<{ $today: boolean; $selected: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: ${({ $today }) => ($today ? 600 : 400)};
  background: ${({ $today }) => ($today ? 'var(--color-accent)' : 'transparent')};
  color: ${({ $today, $selected }) => ($today ? 'var(--bg-sunken)' : $selected ? 'var(--color-accent-link)' : 'var(--text-secondary)')};
  margin-bottom: 3px; /* a little room above the dots */
`;

/* The day's one dot, centred under its number */
const MobileDots = styled.span`
  position: absolute;
  left: 50%;
  bottom: 7px;
  transform: translateX(-50%);
  display: flex;
  gap: 3px;
  height: 6px;
`;

/* Desktop month: just the dots — accent for events and meetings, amber for
   bills — wrapping in the cell; the words are in the day panel and day view */
const DotRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  & > i { width: 7px; height: 7px; }
  & > small { font-family: var(--font-sans); font-size: 12px; color: var(--text-muted); line-height: 1; }
  /* Tablets: the day's dot in the bottom-right corner of its square, like on phones */
  ${NAV_COMPACT} { position: absolute; right: 10px; bottom: 10px; }
`;

/** Dots shown in a desktop month cell before "+N" */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* ── Component ── */

interface CalendarGridProps {
  currentMonth: Date;
  selectedDate: string;
  entriesByDate: Map<string, DecryptedPost[]>;
  accentColor: string;
  eventTopicIds: Set<number>;
  /** Topics whose entries are tasks planned for a day (their own dot) */
  taskTopicIds?: Set<number>;
  viewMode: CalendarViewMode;
  currentDate: Date;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onViewMode: (mode: CalendarViewMode) => void;
  onDayClick: (dateStr: string) => void;
  onDayDoubleClick: (dateStr: string) => void;
  getTopicName: (entry: DecryptedPost) => string | undefined;
  /** Bill due dates from Finance (only when it's switched on). */
  billsByDate?: Map<string, CalendarBillItem[]>;
  onBillClick?: (bill: CalendarBillItem) => void;
  /** US holidays by day (when switched on) */
  holidaysByDate?: Map<string, Holiday[]>;
}

const NO_TASK_TOPICS = new Set<number>();
const billLabel = (b: CalendarBillItem) => `${b.name} · ${formatCents(b.amountCents)} due`;

export function CalendarGrid({
  currentMonth, selectedDate, entriesByDate, accentColor, eventTopicIds, taskTopicIds = NO_TASK_TOPICS,
  viewMode, onPrev, onNext, onToday, onViewMode, onDayClick, onDayDoubleClick, getTopicName,
  billsByDate, onBillClick, holidaysByDate,
}: CalendarGridProps) {
  const today = new Date();
  const days = getCalendarDays(currentMonth.getFullYear(), currentMonth.getMonth());
  const monthName = currentMonth.toLocaleDateString('en-US', { month: 'long' });
  const year = currentMonth.getFullYear();

  const title = <>{monthName} <span>{year}</span></>;
  // Tasks planned for a day get a dot of their own, beside the events' and the bills'
  const isTask = (entry: DecryptedPost) => taskTopicIds.has((entry.metadata as Record<string, unknown>)?._taxonomyId as number);
  const titlesOf = (list: DecryptedPost[]) => list.map(entry => {
    const topicName = getTopicName(entry);
    return (stripHtml(entry.content).trim() || builtinEntryName((entry.metadata as Record<string, unknown>)?._customFields as Record<string, unknown>)).slice(0, 60) || topicName || 'Entry';
  }).join('\n');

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

      {/* Desktop: full grid */}
      <DesktopOnly>
        <GridArea>
          <WeekdayRow>
            {WEEKDAYS.map(d => <WeekdayLabel key={d}>{d}</WeekdayLabel>)}
          </WeekdayRow>

          <DaysGrid>
            {days.map(({ date, isOutside }, i) => {
              const dateStr = toDateStr(date);
              const dayEntries = entriesByDate.get(dateStr) || [];
              const dayBills = billsByDate?.get(dateStr) || [];
              const dayHolidays = holidaysByDate?.get(dateStr) || [];
              // One accent dot when the day has events / meetings, one amber dot when bills are due
              const total = dayEntries.length + dayBills.length;
              const isToday = isSameDay(date, today);
              const isSelected = selectedDate === dateStr;

              return (
                <DayCell
                  key={i}
                  $isOutside={isOutside}
                  $isSelected={!isOutside && isSelected}
                  $accentColor={accentColor}
                  onClick={() => !isOutside && onDayClick(dateStr)}
                  onDoubleClick={() => !isOutside && onDayDoubleClick(dateStr)}
                  {...(!isOutside && {
                    role: 'button',
                    tabIndex: 0,
                    'aria-pressed': isSelected,
                    'aria-label': `${date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${dayHolidays.length ? `, ${dayHolidays.map(h => h.name).join(', ')}` : ''}${total ? `, ${total} item${total === 1 ? '' : 's'}` : ''}`,
                    // Enter / Space choose the day; Shift + Enter does what a double click does
                    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
                      if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); onDayDoubleClick(dateStr); return; }
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDayClick(dateStr); }
                    },
                  })}
                >
                  {!isOutside && (
                    <>
                      <DayNumber $isToday={isToday} $isSelected={isSelected} $accentColor={accentColor}>
                        {date.getDate()}
                      </DayNumber>
                      {dayHolidays.length > 0 && <HolidayName>{dayHolidays.map(h => h.name).join(', ')}</HolidayName>}
                      {total > 0 && (
                        <DotRow role="img" aria-label={`${total} ${total === 1 ? 'item' : 'items'}`}>
                          {/* One dot for the day, whatever it holds (the titles on hover) */}
                          <Dot title={[titlesOf(dayEntries), ...dayBills.map(billLabel)].filter(Boolean).join('\n')} />
                        </DotRow>
                      )}
                    </>
                  )}
                </DayCell>
              );
            })}
          </DaysGrid>
        </GridArea>
      </DesktopOnly>

      {/* Phones: compact month with dots */}
      <MobileMonth>
        <MobileWeekdays aria-hidden="true">{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i}>{d}</span>)}</MobileWeekdays>
        <MobileDays>
          {days.map(({ date, isOutside }, i) => {
            if (isOutside) return <span key={i} />;
            const dateStr = toDateStr(date);
            const nBills = billsByDate?.get(dateStr)?.length ?? 0;
            const holidayNames = (holidaysByDate?.get(dateStr) ?? []).map(h => h.name);
            const list = entriesByDate.get(dateStr) ?? [];
            const nEntries = list.length;
            // One green dot for a holiday, one accent dot for events / meetings, one blue dot for planned tasks, one amber dot for bills
            const dots: ('holiday' | 'entry' | 'task' | 'bill')[] = [
              ...(holidayNames.length ? ['holiday' as const] : []),
              ...(list.some(e => !isTask(e)) ? ['entry' as const] : []), ...(list.some(isTask) ? ['task' as const] : []), ...(nBills ? ['bill' as const] : []),
            ];
            const isToday = isSameDay(date, today);
            const isSelected = selectedDate === dateStr;
            return (
              <MobileDay key={i} type="button" $selected={isSelected && !isToday} onClick={() => onDayClick(dateStr)}
                aria-label={`${date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${holidayNames.length ? `, ${holidayNames.join(', ')}` : ''}${nBills + nEntries ? `, ${nBills + nEntries} item${nBills + nEntries === 1 ? '' : 's'}` : ''}`}
                aria-pressed={isSelected}>
                <MobileNum $today={isToday} $selected={isSelected}>{date.getDate()}</MobileNum>
                <MobileDots aria-hidden="true">{dots.length > 0 && <Dot />}</MobileDots>
              </MobileDay>
            );
          })}
        </MobileDays>
      </MobileMonth>
    </Wrapper>
  );
}
