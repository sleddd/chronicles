import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { PillButton } from '../atoms/PillButton.js';
import { Icon } from '../atoms/core/Icon.jsx';
import {
  Actions, ConfirmDelete, SmallBtn, SheetHead, SheetHeading, SheetBox, SHEET_RULE, FoldHeading, PickerPill,
} from '../molecules/FinanceParts.js';
import { CardRows, CardRow, CardRowLabel, CardFootBand } from '../molecules/FinanceParts.js';
import { centsToInput, formatCents, formatDay, formatMonth, parseMoney, todayStr } from '../../utils/finance.js';
import type { FinanceExpense, FinanceRecord } from '../../types/finance.js';

interface SpendingLogProps {
  expenses: FinanceRecord<'expenses'>[];
  categories: FinanceRecord<'budget'>[];
  /** YYYY-MM — the month the budget is showing. */
  month: string;
  onSave: (expense: FinanceExpense & { id?: string }) => Promise<unknown>;
  onDelete: (id: string) => void;
}

const Wrap = styled.section`
  margin-top: 56px;
  @media (max-width: 768px) { margin-top: 44px; }
`;

/* One outlined row: date | what | $ amount | category | Add */
const AddRow = styled.form`
  display: grid;
  grid-template-columns: 170px minmax(0, 1fr) 120px 200px auto;
  align-items: center;
  border: 1px solid var(--border-card);
  border-radius: 12px;
  & > label { display: flex; align-items: center; min-width: 0; height: 44px; padding: 0 14px; }
  & > label + label { border-left: 1px solid var(--border-card); }
  & > :last-child { padding: 0 6px 0 10px; }
  &:focus-within { border-color: var(--control-border); }
  @media (max-width: 760px) {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    & > label { border-left: none !important; border-bottom: 1px solid var(--border-card); }
    & > label:nth-child(2) { grid-column: 1 / -1; order: -1; }
    & > label:nth-child(odd):not(:nth-child(1)) { border-left: 1px solid var(--border-card) !important; }
    & > :last-child { grid-column: 1 / -1; padding: 8px; display: flex; justify-content: flex-end; }
  }
  /* Light: the finance cards' firmer edge */
  html[data-theme='light'] & { border-color: var(--edge-card-firm); }
`;

const Bare = styled.input`
  && {
    flex: 1;
    width: 100%;
    min-width: 0;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-secondary);
    color-scheme: light dark;
  }
  &::placeholder { color: var(--text-hint); }
  &::-webkit-calendar-picker-indicator { opacity: 0.55; cursor: pointer; }
`;

const Dollar = styled.span`
  margin-right: 4px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-hint);
`;

const BareSelect = styled.select`
  && {
    flex: 1;
    width: 100%;
    min-width: 0;
    padding: 0 22px 0 0;
    border: none !important;
    background: transparent !important;
    appearance: none;
    outline: none;
    font-family: var(--font-sans);
    font-size: 14px;
    color: var(--text-secondary);
    cursor: pointer;
  }
  option { color: var(--text-primary); background: var(--bg-surface); }
`;

const Chevron = styled.span`
  margin-left: -18px;
  pointer-events: none;
  color: var(--text-muted);
  display: inline-flex;
`;

const Hint = styled.p`
  margin: 12px 0 0;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

const ListBox = styled(SheetBox)`
  margin-top: 16px;
`;

const Line = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 16px;
  padding: 12px 20px;
  font-family: var(--font-sans);
  & + & { border-top: 1px solid ${SHEET_RULE}; }
  html[data-theme='light'] && + && { border-top-color: #dee5ec; } /* light: the line between rows a little darker */
`;

const LineName = styled.div`
  min-width: 0;
  font-size: 15px;
  color: var(--text-secondary);
  span { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
`;

const LineAmount = styled.span`
  font-size: 15px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
`;

const Total = styled(Line)`
  background: var(--bg-panel);
  justify-content: end;
  font-size: 14px;
  color: var(--text-muted);
  b { margin-left: 6px; font-weight: 500; font-size: 15px; color: var(--text-secondary); }
`;

/* "$" inside the amount box (card layout) */
const CardMoney = styled.div`
  position: relative;
  span { position: absolute; left: 16px; top: 50%; transform: translateY(-50%); font-size: 16px; color: var(--text-muted); pointer-events: none; }
  && input { width: 100%; padding-left: 34px !important; }
`;

export function ExpenseForm({ initial, categories, submitLabel, onSubmit, onCancel, card }: {
  initial: { date: string; description: string; amount: string; categoryId: string };
  categories: FinanceRecord<'budget'>[];
  submitLabel: string;
  onSubmit: (e: FinanceExpense) => void;
  onCancel?: () => void;
  /** The entry card's layout (a new entry in the journal): label-left rows and a foot band */
  card?: boolean;
}) {
  const [d, setD] = useState(initial);
  const cents = parseMoney(d.amount);
  const valid = d.description.trim() !== '' && cents !== null && cents > 0 && !!d.date;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || cents === null) return;
    onSubmit({ date: d.date, description: d.description.trim(), amountCents: cents, categoryId: d.categoryId || undefined });
    if (!onCancel) setD({ ...d, description: '', amount: '' });
  };
  if (card) return (
    <form onSubmit={submit}>
      <CardRows>
        <CardRow>
          <CardRowLabel htmlFor="spend-what">What</CardRowLabel>
          <input id="spend-what" value={d.description} onChange={e => setD({ ...d, description: e.target.value })} placeholder="Groceries, gas, takeout…" />
        </CardRow>
        <CardRow>
          <CardRowLabel htmlFor="spend-amount">Amount</CardRowLabel>
          <CardMoney>
            <span aria-hidden="true">$</span>
            <input id="spend-amount" inputMode="decimal" value={d.amount} onChange={e => setD({ ...d, amount: e.target.value })} placeholder="0.00" />
          </CardMoney>
        </CardRow>
        <CardRow>
          <CardRowLabel htmlFor="spend-date">Date</CardRowLabel>
          <input id="spend-date" type="date" value={d.date} onChange={e => setD({ ...d, date: e.target.value })} />
        </CardRow>
        <CardRow>
          <CardRowLabel htmlFor="spend-cat">Category</CardRowLabel>
          <select id="spend-cat" value={d.categoryId} onChange={e => setD({ ...d, categoryId: e.target.value })}>
            <option value="">No category</option>
            {categories.filter(c => !c.archived || c.id === d.categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </CardRow>
      </CardRows>
      <CardFootBand>
        <span />
        <Actions>
          {onCancel && <PillButton type="button" $variant="neutral" onClick={onCancel}>Cancel</PillButton>}
          <PillButton type="submit" disabled={!valid}>{submitLabel}</PillButton>
        </Actions>
      </CardFootBand>
    </form>
  );
  return (
    <AddRow onSubmit={submit}>
      <label><Bare type="date" aria-label="Date" value={d.date} onChange={e => setD({ ...d, date: e.target.value })} /></label>
      <label><Bare aria-label="What" value={d.description} onChange={e => setD({ ...d, description: e.target.value })} placeholder="Groceries, gas, takeout…" /></label>
      <label><Dollar>$</Dollar><Bare aria-label="Amount" inputMode="decimal" value={d.amount} onChange={e => setD({ ...d, amount: e.target.value })} placeholder="0.00" /></label>
      <label>
        <BareSelect aria-label="Category" value={d.categoryId} onChange={e => setD({ ...d, categoryId: e.target.value })}>
          <option value="">No category</option>
          {categories.filter(c => !c.archived || c.id === d.categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </BareSelect>
        <Chevron aria-hidden="true"><Icon name="chevron-down" size={14} strokeWidth={2} /></Chevron>
      </label>
      <Actions>
        {onCancel && <PillButton type="button" $variant="neutral" onClick={onCancel}>Cancel</PillButton>}
        <PillButton type="submit" disabled={!valid}>{submitLabel}</PillButton>
      </Actions>
    </AddRow>
  );
}

/**
 * Spending for the month the budget shows: a quick add row and the month's
 * lines. Counts toward each category's Spending in the budget above.
 */
const SPENDING_OPEN_KEY = 'finance-spending-open-v1';

/* "Spent in November ⌃" over the month's lines: folds just the list (the entry row stays) */
const TableFold = styled(FoldHeading)`
  margin-top: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 500;
  color: var(--text-soft);
  &:hover { color: var(--text-primary); }
`;

type SpendSort = 'date' | 'category' | 'amount';
const SPEND_SORTS: { value: SpendSort; label: string }[] = [
  { value: 'date', label: 'Newest' }, { value: 'category', label: 'Category' }, { value: 'amount', label: 'Amount' },
];
const SPENDING_SORT_KEY = 'finance-spending-sort-v1';

const SortRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-top: 40px;
  margin-bottom: 10px;
  & > button { margin-bottom: 0; }
`;

export function SpendingLog({ expenses, categories, month, onSave, onDelete }: SpendingLogProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const catName = (id?: string) => (id ? categories.find(c => c.id === id)?.name : undefined);
  const today = todayStr();
  const defaultDate = today.slice(0, 7) === month ? today : `${month}-01`;

  // Newest first, by category (A–Z, No category last, newest first within), or biggest first;
  // remembered per browser
  const [sort, setSortState] = useState<SpendSort>(() => {
    try { const v = localStorage.getItem(SPENDING_SORT_KEY); return SPEND_SORTS.some(o => o.value === v) ? v as SpendSort : 'date'; } catch { return 'date'; }
  });
  const setSort = (v: SpendSort) => { setSortState(v); try { localStorage.setItem(SPENDING_SORT_KEY, v); } catch { /* private mode */ } };
  const rows = useMemo(() => {
    const newest = (a: typeof expenses[number], b: typeof expenses[number]) => b.date.localeCompare(a.date) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
    const list = expenses.filter(e => e.date.slice(0, 7) === month);
    if (sort === 'amount') return list.sort((a, b) => b.amountCents - a.amountCents || newest(a, b));
    if (sort === 'category') {
      const name = (e: typeof expenses[number]) => (e.categoryId ? categories.find(c => c.id === e.categoryId)?.name : undefined);
      return list.sort((a, b) => {
        const na = name(a), nb = name(b);
        if (!na !== !nb) return na ? -1 : 1;
        return (na ?? '').localeCompare(nb ?? '') || newest(a, b);
      });
    }
    return list.sort(newest);
  }, [expenses, month, sort, categories]);
  const total = rows.reduce((s, e) => s + e.amountCents, 0);
  // The month's list folds away (open by default; remembered per browser)
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(SPENDING_OPEN_KEY) !== '0'; } catch { return true; } });
  const toggle = () => setOpen(o => {
    try { localStorage.setItem(SPENDING_OPEN_KEY, o ? '0' : '1'); } catch { /* private mode */ }
    return !o;
  });

  return (
    <Wrap aria-label="Log spending">
      <SheetHead style={{ rowGap: 24 }}>
        <SheetHeading style={{ fontSize: 20 }}>Log spending</SheetHeading>
        {rows.length > 0 && <Hint style={{ margin: 0 }}>{formatMonth(month)} · {formatCents(total)}</Hint>}
      </SheetHead>
      <ExpenseForm
        key={month}
        initial={{ date: defaultDate, description: '', amount: '', categoryId: '' }}
        categories={categories}
        submitLabel="Add"
        onSubmit={e => void onSave(e)}
      />
      {rows.length > 0 && (
        // "Spent in November" and the Sort picker on one line
        <SortRow>
          <TableFold type="button" aria-expanded={open} aria-controls="finance-spending-list" onClick={toggle}>
            <span>Spent in {formatMonth(month)}</span>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} strokeWidth={2} />
            {!open && <small>{rows.length} {rows.length === 1 ? 'line' : 'lines'} · {formatCents(total)}</small>}
          </TableFold>
          {rows.length > 1 && open && (
            <PickerPill>
              <select aria-label="Sort spending" value={sort} onChange={e => setSort(e.target.value as SpendSort)}>
                {SPEND_SORTS.map(o => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
              </select>
              <span aria-hidden="true"><Icon name="chevron-down" size={14} strokeWidth={2} /></span>
            </PickerPill>
          )}
        </SortRow>
      )}
      {rows.length > 0 && open && (
        <ListBox id="finance-spending-list">
          {rows.map(e => (editingId === e.id ? (
            <div key={e.id} style={{ padding: 12 }}>
              <ExpenseForm
                initial={{ date: e.date, description: e.description, amount: centsToInput(e.amountCents), categoryId: e.categoryId ?? '' }}
                categories={categories}
                submitLabel="Save"
                onCancel={() => setEditingId(null)}
                onSubmit={next => { void onSave({ ...next, id: e.id }); setEditingId(null); }}
              />
            </div>
          ) : (
            <Line key={e.id}>
              <LineName>{e.description}<span>{formatDay(e.date)} · {catName(e.categoryId) ?? 'No category'}</span></LineName>
              <LineAmount>{formatCents(e.amountCents)}</LineAmount>
              <Actions>
                <SmallBtn type="button" onClick={() => setEditingId(e.id)}>Edit</SmallBtn>
                <ConfirmDelete label="Remove" onConfirm={() => onDelete(e.id)} />
              </Actions>
            </Line>
          )))}
          <Total><span /><span>Total<b>{formatCents(total)}</b></span><span /></Total>
        </ListBox>
      )}
    </Wrap>
  );
}
