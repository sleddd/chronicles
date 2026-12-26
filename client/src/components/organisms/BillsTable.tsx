import { Fragment, useMemo, useState, type FormEvent } from 'react';
import styled from 'styled-components';
import { outlinedInputs } from '../../styles/filledInputs.js';
import { PillButton } from '../atoms/PillButton.js';
import { PopCalculator } from '../molecules/PopCalculator.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { FormField } from '../molecules/FormField.js';
import { Toggle } from '../atoms/Toggle.js';
import { JoinedGroup, JoinedBtn } from '../molecules/fields/formKit.js';
import { CardRows, CardRow, CardRowLabel, CardRowField, CardFootBand } from '../molecules/FinanceParts.js';
import {
  Actions, ErrorNote, RowMenu, type RowMenuItem,
  SheetHead, SheetHeading, SheetBox, SHEET_RULE, Seg, SegBtn, RowBtn, DueBadge, PickerPill,
} from '../molecules/FinanceParts.js';
import {
  billCounts, centsToInput, daysBetween, formatCents, formatDay, latestPayment, markBillPaidFor,
  newId, parseMoney, todayStr, undoPaymentFor, billPeriodSuffix, billMonthState, DUE_SOON_DAYS, billRepeatNote, billSummaryLine, isDueCleared, setDueCleared, paidToward, type BillMonthState,
  isDuePaid, leftToPay, payPartFor,
} from '../../utils/finance.js';
import { BILL_FREQUENCIES, BILL_STATUSES, type Bill, type BillStatus, type FinanceRecord } from '../../types/finance.js';

type BillRecord = FinanceRecord<'bills'>;

interface BillsTableProps {
  bills: BillRecord[];
  categories: FinanceRecord<'budget'>[];
  /** The month on screen (YYYY-MM): each row shows its bill for that month */
  month: string;
  onSave: (bill: Bill & { id?: string }) => Promise<unknown>;
  onDelete: (id: string) => void;
  /** Adds a budget category from the bill editor's Category menu; resolves to its id */
  onAddCategory?: (name: string) => Promise<string | null>;
}

type Filter = 'all' | 'unpaid' | 'paid' | 'subscriptions' | 'paused' | 'cancelled';
type Sort = 'due' | 'name' | 'amount';

const SORTS: { value: Sort; label: string }[] = [
  { value: 'due', label: 'Due date' },
  { value: 'name', label: 'Name' },
  { value: 'amount', label: 'Amount' },
];

const Wrap = styled.section`
  margin-top: 56px;
  @media (max-width: 768px) { margin-top: 44px; }
`;

const HeadRight = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
`;

/* name + "Bill · Category" | amount (its own: "/quarter") | due | Mark paid | ⋯ */
const BillLine = styled.div<{ $muted?: boolean }>`
  display: grid;
  grid-template-columns: minmax(0, 1fr) 130px 170px 136px;
  align-items: center;
  gap: 16px;
  padding: 14px 20px 14px 28px;
  font-family: var(--font-sans);
  color: ${({ $muted }) => ($muted ? 'var(--text-muted)' : 'var(--text-secondary)')};
  & + &, form + & { border-top: 1px solid ${SHEET_RULE}; }
  html[data-theme='light'] && + &&, html[data-theme='light'] form + && { border-top-color: #dee5ec; } /* light: the line between rows a little darker */
  @media (max-width: 760px) {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 12px 16px;
    & > :nth-child(3) { grid-column: 1; }
    & > :nth-child(4) { grid-column: 2; grid-row: 2; justify-self: end; }
  }
`;

/* The main action and the ⋯ menu, together (so phones keep the menu too) */
const ActionsCell = styled.div`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
`;

/* Pay part: one outlined row under the bill — what's left, $ amount, Pay, Cancel */
const PartForm = styled.form`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 4px 20px 16px 28px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    width: 160px;
    padding: 0 14px;
    border: 1px solid var(--border-card);
    border-radius: 10px;
    color: var(--text-muted);
  }
  label:focus-within { border-color: var(--color-accent-line); }
  input {
    flex: 1;
    min-width: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font: inherit;
    font-size: 15px;
    color: var(--text-primary);
  }
  @media (max-width: 760px) { padding: 4px 16px 14px; }
`;

function PayPartForm({ bill, due, today, onPay, onCancel }: {
  bill: BillRecord;
  due: string;
  today: string;
  onPay: (cents: number) => void;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState('');
  const cents = parseMoney(amount);
  const left = leftToPay(bill, due);
  const valid = cents !== null && cents > 0;
  return (
    <PartForm aria-label={`Pay part of ${bill.name}`} onSubmit={e => { e.preventDefault(); if (valid) onPay(cents!); }}>
      <span>Pay part of the {formatShort(due, today)} bill · {formatCents(left)} left</span>
      <label>$<input autoFocus inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" aria-label="Amount paid"
        onKeyDown={e => { if (e.key === 'Escape') onCancel(); }} /></label>
      <PillButton type="submit" disabled={!valid}>Pay</PillButton>
      <PillButton type="button" $variant="neutral" onClick={onCancel}>Cancel</PillButton>
    </PartForm>
  );
}

const BillName = styled.div`
  min-width: 0;
  font-size: 15px;
  span { display: block; margin-top: 3px; font-size: 13px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

const Amount = styled.div<{ $strike?: boolean }>`
  text-align: right;
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  text-decoration: ${({ $strike }) => ($strike ? 'line-through' : 'none')};
  small { margin-left: 3px; font-size: 12px; color: var(--text-muted); }
`;

const Due = styled.div`
  font-size: 14px;
  color: var(--text-secondary);
  small { display: block; margin-top: 2px; font-size: 12px; color: var(--text-muted); }
`;

/* "· Cleared" after the paid date once it's cleared at the bank */
const Cleared = styled.span`
  color: var(--color-accent-soft);
`;

const TagNote = styled.em`
  margin-left: 8px;
  font-style: normal;
  font-size: 12px;
  color: var(--text-muted);
`;

/* One total for what the filter shows, right under the filters */
const MonthTotals = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px 28px;
  margin: 0 0 16px;
  padding: 14px 28px;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  b { margin-left: 6px; font-size: 16px; font-weight: 500; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  /* Light: the finance cards' firmer edge */
  html[data-theme='light'] & { border-color: var(--edge-card-firm); }
`;

/* The Category field's name box with Add / Cancel beside it */
const NewCatRow = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  input { flex: 1; min-width: 0; }
  button { flex: none; }
`;

const EmptyNote = styled.p`
  margin: 0;
  padding: 22px 28px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

const EditorBox = styled.div<{ $framed?: boolean }>`
  grid-column: 1 / -1;
  padding: 8px 0 16px;
  /* Editing a row in the table: its own panel, so it stands apart from the rows around it */
  ${({ $framed }) => ($framed ? `
    margin: 12px 0 16px;
    padding: 24px 28px 26px;
    background: var(--bg-panel);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    @media (max-width: 560px) { padding: 18px 16px 20px; }
  ` : '')}
`;

const EditorActions = styled(Actions)`
  justify-content: flex-end;
  margin: 0;
`;

const KINDS: { value: Bill['kind']; label: string }[] = [
  { value: 'bill', label: 'Bill' },
  { value: 'subscription', label: 'Subscription' },
];

/* "New bill" across from the Bill | Subscription switch */
const EditorHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  margin-bottom: 14px;
`;

/* Amount | How often, Due date | Category: two a row, one on phones */
const Pair = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 20px;
  align-items: start;
  input[type='date'] { width: 100%; }
  @media (max-width: 560px) { grid-template-columns: minmax(0, 1fr); }
`;

/* "$" inside the amount box */
const Money = styled.div`
  position: relative;
  span {
    position: absolute;
    left: 16px;
    top: 50%;
    transform: translateY(-50%);
    font-family: var(--font-sans);
    font-size: 16px;
    color: var(--text-muted);
    pointer-events: none;
  }
  && input { width: 100%; padding-left: 34px !important; }
`;

const FieldHint = styled.span`
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

/* The card's Cost: the amount box, then Bill | Subscription */
const CostLine = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  min-width: 0;
  & > :first-child { flex: 1 1 160px; min-width: 0; }
`;

/* The card's How often: the select, then Autopay and its switch on the same line */
const OftenLine = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
  min-width: 0;
  select { flex: 1 1 140px; min-width: 0; }
  /* Its chevron well inside the box's right edge */
  &&& select { padding-right: 46px; background-position: right 20px center; }
  input[type='date'] { flex: 1 1 150px; min-width: 0; }
  .auto { display: inline-flex; align-items: center; gap: 10px; font-family: var(--font-sans); font-size: 15px; color: var(--text-soft); }
`;

/* Autopay and Status between hairlines */
const Settings = styled.div`
  margin: 14px 0 10px;
  padding: 6px 0;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
`;

const SettingRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px 0;
`;

const SettingTitle = styled.div`
  font-family: var(--font-sans);
  font-size: 16px;
  color: var(--text-secondary);
`;

const SettingNote = styled.div`
  margin-top: 4px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

/* "NOTES" with a muted "Optional" across */
const LabelSplit = styled.span`
  display: flex;
  justify-content: space-between;
  small { font-size: 13px; letter-spacing: normal; text-transform: none; color: var(--text-muted); }
`;

/* "$95.00 monthly · next due Nov 5 · autopay on" across from Cancel / Add bill */
const EditorFoot = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 20px;
  margin-top: 18px;
`;

const Summary = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  b { font-weight: 600; color: var(--text-secondary); }
`;

/* ── Editor ── */

interface Draft {
  name: string;
  kind: Bill['kind'];
  amount: string;
  frequency: Bill['frequency'];
  dueDate: string;
  categoryId: string;
  autopay: boolean;
  status: BillStatus;
  notes: string;
}

function draftFrom(b?: Bill): Draft {
  return {
    name: b?.name ?? '',
    kind: b?.kind ?? 'bill',
    amount: centsToInput(b?.amountCents),
    frequency: b?.frequency ?? 'monthly',
    dueDate: b?.dueDate ?? todayStr(),
    categoryId: b?.categoryId ?? '',
    autopay: b?.autopay ?? false,
    status: b && billCounts(b) ? 'active' : (b?.status ?? 'active'),
    notes: b?.notes ?? '',
  };
}

const NEW_CATEGORY = '__new__';

/* Adding or editing a bill on Budget & bills: the editor in a card of its own */
const NewBillCard = styled.section`
  margin: 16px 0 24px;
  padding-top: 8px;
  border-radius: 14px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-card);
  overflow: hidden;
  font-family: var(--font-sans);
  /* The new entry's Bill form's fields: outlined boxes filling their column */
  ${outlinedInputs}
  input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select, textarea { width: 100%; }
  html[data-theme='light'] & { background: var(--bg-panel); border-color: var(--edge-card-firm); } /* light: the card colour on the finance cards, with their edge, as dark as the dashboard widgets' */
`;

const NewBillTitle = styled.h3`
  margin: 0;
  padding: 22px 36px 6px;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 300;
  color: var(--text-primary);
  @media (max-width: 640px) { padding: 18px 20px 4px; }
`;

export function BillEditor({ bill, categories, onSave, onCancel, onAddCategory, framed, noHeading, card }: {
  /** In its own panel (editing a row inside the bills table) */
  framed?: boolean;
  /** No "New bill" heading (a new entry, whose topic picker already says what it is) */
  noHeading?: boolean;
  /** The entry card's layout (a new entry in the journal): label-left rows and a foot band */
  card?: boolean;
  bill?: BillRecord;
  categories: FinanceRecord<'budget'>[];
  onAddCategory?: (name: string) => Promise<string | null>;
  onSave: (bill: Bill & { id?: string }) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [d, setD] = useState(() => draftFrom(bill));
  const [error, setError] = useState('');
  const set = (patch: Partial<Draft>) => setD(p => ({ ...p, ...patch }));
  const uid = bill?.id ?? 'new';
  // "+ New category…" in the Category menu opens a name box in its place
  const [newCat, setNewCat] = useState<string | null>(null);
  const [addingCat, setAddingCat] = useState(false);
  const addCategory = async () => {
    const name = (newCat ?? '').trim();
    if (!name || !onAddCategory) return;
    const existing = categories.find(c => c.name.toLowerCase() === name.toLowerCase());
    if (existing) { set({ categoryId: existing.id }); setNewCat(null); return; }
    setAddingCat(true);
    const id = await onAddCategory(name);
    setAddingCat(false);
    if (id) { set({ categoryId: id }); setNewCat(null); } else setError('Couldn’t add that category. Try again.');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cents = parseMoney(d.amount);
    if (!d.name.trim()) { setError('Give the bill a name'); return; }
    if (cents === null || cents < 0) { setError('Enter an amount like 15.99'); return; }
    if (!d.dueDate) { setError('Pick a due date'); return; }
    setError('');
    await onSave({
      ...(bill ? { id: bill.id } : {}),
      name: d.name.trim(),
      kind: d.kind,
      amountCents: cents,
      frequency: d.frequency,
      dueDate: d.dueDate,
      categoryId: d.categoryId || undefined,
      autopay: d.autopay || undefined,
      status: d.status,
      cancelledOn: d.status === 'cancelled' ? (bill?.cancelledOn ?? todayStr()) : undefined,
      notes: d.notes.trim() || undefined,
      payments: bill?.payments,
    });
    onCancel();
  };

  const cents = parseMoney(d.amount) ?? 0;
  const summary = billSummaryLine({ amountCents: cents, frequency: d.frequency, dueDate: d.dueDate, autopay: d.autopay }, todayStr());

  // The entry card's layout: a row per field (label on the left), then the foot band
  const categoryControl = newCat !== null ? (
    <NewCatRow>
      <input id={`bill-cat-${uid}`} autoFocus value={newCat} placeholder="New category name" aria-label="New category name"
        onChange={e => setNewCat(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); void addCategory(); }
          if (e.key === 'Escape') { e.preventDefault(); setNewCat(null); }
        }} />
      <PillButton type="button" disabled={!newCat.trim() || addingCat} onClick={() => void addCategory()}>Add</PillButton>
      <PillButton type="button" $variant="neutral" onClick={() => setNewCat(null)}>Cancel</PillButton>
    </NewCatRow>
  ) : (
    <select id={`bill-cat-${uid}`} value={d.categoryId}
      onChange={e => (e.target.value === NEW_CATEGORY ? setNewCat('') : set({ categoryId: e.target.value }))}>
      <option value="">No category</option>
      {categories.filter(c => !c.archived || c.id === d.categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      {onAddCategory && <option value={NEW_CATEGORY}>+ New category…</option>}
    </select>
  );
  if (card) return (
    <form onSubmit={e => void submit(e)}>
      <CardRows>
        <CardRow>
          <CardRowLabel htmlFor={`bill-name-${uid}`}>Name</CardRowLabel>
          <input id={`bill-name-${uid}`} value={d.name} onChange={e => set({ name: e.target.value })} placeholder="Rent, Netflix, phone…" />
        </CardRow>
        {/* The amount, and whether it's a bill or a subscription, on one line */}
        <CardRow>
          <CardRowLabel htmlFor={`bill-amount-${uid}`}>Cost</CardRowLabel>
          <CostLine>
            <Money>
              <span aria-hidden="true">$</span>
              <input id={`bill-amount-${uid}`} aria-label="Amount" inputMode="decimal" value={d.amount} onChange={e => set({ amount: e.target.value })} placeholder="0.00" />
            </Money>
            <JoinedGroup role="radiogroup" aria-label="Type">
              {KINDS.map(k => (
                <JoinedBtn key={k.value} type="button" role="radio" aria-checked={d.kind === k.value} $active={d.kind === k.value} $fill
                  onClick={() => set({ kind: k.value })}>{k.label}</JoinedBtn>
              ))}
            </JoinedGroup>
          </CostLine>
        </CardRow>
        {/* How often, the due date and Autopay on one line (the repeat note under them) */}
        <CardRow>
          <CardRowLabel htmlFor={`bill-freq-${uid}`}>How often</CardRowLabel>
          <CardRowField>
            <OftenLine>
              <select id={`bill-freq-${uid}`} value={d.frequency} onChange={e => set({ frequency: e.target.value as Bill['frequency'] })}>
                {BILL_FREQUENCIES.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
              <input id={`bill-due-${uid}`} type="date" value={d.dueDate} onChange={e => set({ dueDate: e.target.value })}
                aria-label={d.frequency === 'once' || bill ? 'Due date' : 'Next due'} />
              <span className="auto" title="Your bank pays it on the due date. Mark it paid when it goes through.">
                <span id={`bill-auto-${uid}`}>Autopay</span>
                <Toggle checked={d.autopay} aria-labelledby={`bill-auto-${uid}`} onChange={v => set({ autopay: v })} />
              </span>
            </OftenLine>
            {d.dueDate && <FieldHint>{billRepeatNote(d.frequency, d.dueDate)}</FieldHint>}
          </CardRowField>
        </CardRow>
        <CardRow>
          <CardRowLabel htmlFor={`bill-cat-${uid}`}>Category</CardRowLabel>
          {categoryControl}
        </CardRow>
        <CardRow>
          <CardRowLabel as="span" id={`bill-status-${uid}`}>Status</CardRowLabel>
          <JoinedGroup role="radiogroup" aria-labelledby={`bill-status-${uid}`} style={{ justifySelf: 'start' }}>
            {BILL_STATUSES.map(st => (
              <JoinedBtn key={st.value} type="button" role="radio" aria-checked={d.status === st.value} $active={d.status === st.value} $fill
                onClick={() => set({ status: st.value })}>{st.label}</JoinedBtn>
            ))}
          </JoinedGroup>
        </CardRow>
        <CardRow>
          <CardRowLabel htmlFor={`bill-notes-${uid}`}>Notes</CardRowLabel>
          <textarea id={`bill-notes-${uid}`} rows={3} value={d.notes} onChange={e => set({ notes: e.target.value })} placeholder="Last 4 of the account, how to cancel…" />
        </CardRow>
        {error && <CardRow><span /><ErrorNote>{error}</ErrorNote></CardRow>}
      </CardRows>
      <CardFootBand>
        <Summary><b>{summary.split(' ')[0]}</b> {summary.slice(summary.indexOf(' ') + 1)}</Summary>
        <EditorActions>
          <PillButton type="button" $variant="neutral" onClick={onCancel}>Cancel</PillButton>
          <PillButton type="submit">{bill ? 'Save bill' : <><Icon name="plus" size={15} strokeWidth={2.4} /> Add bill</>}</PillButton>
        </EditorActions>
      </CardFootBand>
    </form>
  );

  return (
    <EditorBox $framed={framed}>
      <form onSubmit={e => void submit(e)}>
        <EditorHead>
          {!noHeading && <SheetHeading as="h3">{bill ? 'Edit bill' : 'New bill'}</SheetHeading>}
          <JoinedGroup role="radiogroup" aria-label="Type">
            {KINDS.map(k => (
              <JoinedBtn key={k.value} type="button" role="radio" aria-checked={d.kind === k.value} $active={d.kind === k.value} $fill
                onClick={() => set({ kind: k.value })}>{k.label}</JoinedBtn>
            ))}
          </JoinedGroup>
        </EditorHead>

        <FormField label="Name" htmlFor={`bill-name-${uid}`}>
          <input id={`bill-name-${uid}`} value={d.name} onChange={e => set({ name: e.target.value })} placeholder="Rent, Netflix, phone…" autoFocus />
        </FormField>
        <Pair>
          <FormField label="Amount" htmlFor={`bill-amount-${uid}`}>
            <Money>
              <span aria-hidden="true">$</span>
              <input id={`bill-amount-${uid}`} inputMode="decimal" value={d.amount} onChange={e => set({ amount: e.target.value })} placeholder="0.00" />
            </Money>
          </FormField>
          <FormField label="How often" htmlFor={`bill-freq-${uid}`}>
            <select id={`bill-freq-${uid}`} value={d.frequency} onChange={e => set({ frequency: e.target.value as Bill['frequency'] })}>
              {BILL_FREQUENCIES.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </FormField>
          <FormField label={d.frequency === 'once' || bill ? 'Due date' : 'Next due'} htmlFor={`bill-due-${uid}`}>
            <input id={`bill-due-${uid}`} type="date" value={d.dueDate} onChange={e => set({ dueDate: e.target.value })} />
            {d.dueDate && <FieldHint>{billRepeatNote(d.frequency, d.dueDate)}</FieldHint>}
          </FormField>
          <FormField label="Category" htmlFor={`bill-cat-${uid}`}>
            {newCat !== null ? (
              <NewCatRow>
                <input id={`bill-cat-${uid}`} autoFocus value={newCat} placeholder="New category name" aria-label="New category name"
                  onChange={e => setNewCat(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); void addCategory(); }
                    if (e.key === 'Escape') { e.preventDefault(); setNewCat(null); }
                  }} />
                <PillButton type="button" disabled={!newCat.trim() || addingCat} onClick={() => void addCategory()}>Add</PillButton>
                <PillButton type="button" $variant="neutral" onClick={() => setNewCat(null)}>Cancel</PillButton>
              </NewCatRow>
            ) : (
              <select id={`bill-cat-${uid}`} value={d.categoryId}
                onChange={e => (e.target.value === NEW_CATEGORY ? setNewCat('') : set({ categoryId: e.target.value }))}>
                <option value="">No category</option>
                {categories.filter(c => !c.archived || c.id === d.categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                {onAddCategory && <option value={NEW_CATEGORY}>+ New category…</option>}
              </select>
            )}
          </FormField>
        </Pair>

        <Settings>
          <SettingRow>
            <div>
              <SettingTitle id={`bill-auto-${uid}`}>Autopay</SettingTitle>
              <SettingNote>Your bank pays it on the due date. Mark it paid when it goes through.</SettingNote>
            </div>
            <Toggle checked={d.autopay} aria-labelledby={`bill-auto-${uid}`} onChange={v => set({ autopay: v })} />
          </SettingRow>
          <SettingRow>
            <SettingTitle id={`bill-status-${uid}`}>Status</SettingTitle>
            <JoinedGroup role="radiogroup" aria-labelledby={`bill-status-${uid}`}>
              {BILL_STATUSES.map(st => (
                <JoinedBtn key={st.value} type="button" role="radio" aria-checked={d.status === st.value} $active={d.status === st.value} $fill
                  onClick={() => set({ status: st.value })}>{st.label}</JoinedBtn>
              ))}
            </JoinedGroup>
          </SettingRow>
        </Settings>

        <FormField label={<LabelSplit><span>Notes</span><small>Optional</small></LabelSplit>} htmlFor={`bill-notes-${uid}`}>
          <textarea id={`bill-notes-${uid}`} rows={3} value={d.notes} onChange={e => set({ notes: e.target.value })} placeholder="Last 4 of the account, how to cancel…" />
        </FormField>
        {error && <ErrorNote>{error}</ErrorNote>}
        <EditorFoot>
          <Summary><b>{summary.split(' ')[0]}</b> {summary.slice(summary.indexOf(' ') + 1)}</Summary>
          <EditorActions>
            <PillButton type="button" $variant="neutral" onClick={onCancel}>Cancel</PillButton>
            <PillButton type="submit">{bill ? 'Save bill' : <><Icon name="plus" size={15} strokeWidth={2.4} /> Add bill</>}</PillButton>
          </EditorActions>
        </EditorFoot>
      </form>
    </EditorBox>
  );
}

/* ── Row actions: one main action that fits the bill's state, Edit, and a ⋯ menu ── */

function BillActions({ bill, state, today, onSave, onEdit, onPayPart, onStatus, onDelete }: {
  bill: BillRecord;
  state: BillMonthState;
  today: string;
  onSave: (bill: Bill & { id?: string }) => Promise<unknown>;
  onEdit: () => void;
  /** Open Pay part for this due date */
  onPayPart: (due: string) => void;
  onStatus: (status: BillStatus) => void;
  onDelete: () => void;
}) {
  const markPaid = (due: string) => void onSave(markBillPaidFor(bill, due, today, newId()));
  const undoPaid = (due: string) => void onSave(undoPaymentFor(bill, due));
  // Up front, only what's about the date the row shows: this month's bill
  // paid → Undo paid; this month's bill to pay → Mark paid. A bill with
  // nothing due this month offers Mark paid only once its next date is close
  const primary: { label: string; run: () => void } | null =
    state.kind === 'paid' ? { label: 'Undo paid', run: () => undoPaid(state.due) }
      : state.kind === 'unpaid' ? { label: 'Mark paid', run: () => markPaid(state.due) }
        : state.due && daysBetween(today, state.due) <= DUE_SOON_DAYS ? { label: 'Mark paid', run: () => markPaid(state.due!) }
          : null;
  const paid = latestPayment(bill);

  const menu: RowMenuItem[] = [{ label: 'Edit', onSelect: onEdit }];
  // Pay part of the bill the row shows (this month's, else the next one)
  const partDue = state.kind === 'unpaid' ? state.due : state.kind === 'none' ? state.due : null;
  if (partDue && !isDuePaid(bill, partDue)) menu.push({ label: `Pay part of the ${formatDay(partDue).replace(/, \d{4}$/, '')} bill`, onSelect: () => onPayPart(partDue) });
  // A part paid toward that bill: take the latest part off again
  const lastPart = partDue ? (bill.payments ?? []).filter(p => p.forDue === partDue && p.partial)
    .sort((x, y) => (x.paidAt ?? x.paidOn).localeCompare(y.paidAt ?? y.paidOn)).at(-1) : undefined;
  if (partDue && lastPart && !isDuePaid(bill, partDue)) {
    menu.push({ label: `Undo the ${formatCents(lastPart.amountCents)} part payment`, onSelect: () => undoPaid(partDue) });
  }
  if (state.kind === 'none' && state.due && !primary) menu.push({ label: `Mark paid early (due ${formatDay(state.due)})`, onSelect: () => markPaid(state.due!) });
  if (paid && !(state.kind === 'paid' && state.due === paid.forDue)) {
    menu.push({ label: `Undo the ${formatDay(paid.forDue).replace(/, \d{4}$/, '')} payment`, onSelect: () => undoPaid(paid.forDue) });
  }
  // Paid: tick off when it clears at the bank
  if (state.kind === 'paid') {
    menu.splice(1, 0, isDueCleared(bill, state.due)
      ? { label: 'Not cleared yet', onSelect: () => void onSave(setDueCleared(bill, state.due, null)) }
      : { label: 'Mark cleared at bank', onSelect: () => void onSave(setDueCleared(bill, state.due, today)) });
  }
  if (bill.status === 'active') menu.push({ label: 'Pause', onSelect: () => onStatus('paused') });
  if (bill.status === 'paused') menu.push({ label: 'Resume', onSelect: () => onStatus('active') });
  if (bill.status !== 'cancelled') menu.push({ label: 'Mark cancelled', onSelect: () => onStatus('cancelled') });
  else menu.push({ label: 'Reactivate', onSelect: () => onStatus('active') });
  menu.push({ label: 'Delete', danger: true, confirmLabel: 'Click again to delete', onSelect: onDelete });

  return (
    <ActionsCell>
      {primary && <RowBtn type="button" onClick={primary.run}>{primary.label}</RowBtn>}
      <RowMenu label={`More actions for ${bill.name}`} items={menu} />
    </ActionsCell>
  );
}

/* ── Table ── */

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'paid', label: 'Paid' },
  { value: 'subscriptions', label: 'Subscriptions' },
  { value: 'paused', label: 'Paused' },
  { value: 'cancelled', label: 'Cancelled' },
];

/**
 * Every bill and subscription in one place: what it costs a month, when it's
 * next due, Mark paid (recorded on the bill only — nothing posts anywhere
 * else), and quick pause / cancel so you can decide what to keep.
 */
export function BillsTable({ bills, categories, month, onSave, onDelete, onAddCategory }: BillsTableProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('due');
  const [categoryId, setCategoryId] = useState('all');
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [payingPart, setPayingPart] = useState<{ billId: string; due: string } | null>(null);
  const today = todayStr();
  const catName = (id?: string) => (id ? categories.find(c => c.id === id)?.name : undefined);

  const rows = useMemo(() => {
    const withDue = bills.map(b => { const state = billMonthState(b, month, today); return { bill: b, state, due: state.due }; });
    const shown = withDue.filter(({ bill, state }) => {
      if (categoryId === 'none' ? bill.categoryId : categoryId !== 'all' && bill.categoryId !== categoryId) return false;
      // Unpaid / Paid: the bill for the month on screen
      if (filter === 'unpaid') return bill.status === 'active' && state.kind === 'unpaid';
      if (filter === 'paid') return state.kind === 'paid';
      if (filter === 'subscriptions') return bill.kind === 'subscription' && bill.status !== 'cancelled';
      if (filter === 'paused') return bill.status === 'paused';
      if (filter === 'cancelled') return bill.status === 'cancelled';
      return bill.status !== 'cancelled';
    });
    const byName = (a: typeof shown[number], b: typeof shown[number]) => a.bill.name.localeCompare(b.bill.name);
    if (sort === 'name') return shown.sort(byName);
    if (sort === 'amount') return shown.sort((a, b) => b.bill.amountCents - a.bill.amountCents || byName(a, b));
    // Due date: soonest first (overdue at the top), no date last
    return shown.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || byName(a, b));
  }, [bills, filter, sort, categoryId, today, month]);

  // Paid and still unpaid for the month on screen, over the bills shown (filters and category apply)
  const monthTotals = useMemo(() => rows.reduce((t, { bill, state }) => {
    if (state.kind === 'paid') t.paid += paidToward(bill, state.due);
    if (state.kind === 'unpaid') {
      t.paid += state.paidCents;
      if (bill.status === 'active') t.unpaid += state.leftCents;
    }
    return t;
  }, { paid: 0, unpaid: 0 }), [rows]);
  // "Total unpaid", "Total Groceries", "Total unpaid · Groceries"
  const catLabel = categoryId === 'all' ? '' : categoryId === 'none' ? 'No category' : (catName(categoryId) ?? '');
  const filterLabel = filter === 'all' ? '' : FILTERS.find(f => f.value === filter)!.label.toLowerCase();
  const totalLabel = ['Total', [filterLabel, catLabel].filter(Boolean).join(' · ')].filter(Boolean).join(' ');
  const setStatus = (b: BillRecord, status: BillStatus) =>
    void onSave({ ...b, status, cancelledOn: status === 'cancelled' ? today : undefined });

  const dueCell = (bill: BillRecord, state: BillMonthState) => {
    const due = state.due;
    if (!due) return billCounts(bill) ? <Due style={{ color: 'var(--text-muted)' }}>Paid</Due> : <Due style={{ color: 'var(--text-muted)' }}>—</Due>;
    const short = formatShort(due, today);
    // This month's bill, paid: its date and when it was paid
    if (state.kind === 'paid') return (
      <Due>{short}<small>Paid {formatShort(state.payment.paidOn, today)}{isDueCleared(bill, state.due) && <Cleared> · Cleared</Cleared>}</small></Due>
    );
    const days = daysBetween(today, due);
    const part = state.kind === 'unpaid' && state.paidCents > 0
      ? <small>{formatCents(state.paidCents)} paid · {formatCents(state.leftCents)} left</small> : null;
    if (days < 0) return <Due><DueBadge $tone="overdue">Overdue · {short}</DueBadge>{part}</Due>;
    if (days === 0) return <Due><DueBadge $tone="soon">Due today</DueBadge>{part}</Due>;
    if (days === 1) return <Due><DueBadge $tone="soon">Due tomorrow</DueBadge>{part}</Due>;
    if (state.kind === 'unpaid') return <Due>{short}{part}</Due>;
    // Nothing due this month: its next date, and the last bill paid if recent
    const last = latestPayment(bill);
    return (
      <Due>
        Next due {short}
        {last && daysBetween(last.paidOn, today) <= RECENT_PAYMENT_DAYS && <small>{formatShort(last.forDue, today)} bill paid {formatShort(last.paidOn, today)}</small>}
      </Due>
    );
  };

  return (
    <Wrap aria-label="Bills and subscriptions">
      <SheetHead style={{ marginBottom: 32, rowGap: 24 }}>
        <SheetHeading style={{ fontSize: 20 }}>Bills &amp; subscriptions</SheetHeading>
        <HeadRight>
          <Seg role="tablist" aria-label="Show">
            {FILTERS.map(f => (
              <SegBtn key={f.value} type="button" role="tab" aria-selected={filter === f.value} $active={filter === f.value} onClick={() => setFilter(f.value)}>
                {f.label}
              </SegBtn>
            ))}
          </Seg>
          <PickerPill>
            <select aria-label="Category" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
              <option value="all">All categories</option>
              {categories.filter(c => !c.archived || c.id === categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value="none">No category</option>
            </select>
            <span aria-hidden="true"><Icon name="chevron-down" size={14} strokeWidth={2} /></span>
          </PickerPill>
          <PickerPill>
            <select aria-label="Sort bills" value={sort} onChange={e => setSort(e.target.value as Sort)}>
              {SORTS.map(o => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
            </select>
            <span aria-hidden="true"><Icon name="chevron-down" size={14} strokeWidth={2} /></span>
          </PickerPill>
          <PillButton type="button" onClick={() => setEditing(editing === 'new' ? null : 'new')}>+ Add bill</PillButton>
          <PopCalculator />
        </HeadRight>
      </SheetHead>
      {(filter !== 'all' || categoryId !== 'all') && rows.length > 0 && (
        <MonthTotals>
          <span>{totalLabel}<b>{formatCents(
            filter === 'paid' ? monthTotals.paid : filter === 'unpaid' ? monthTotals.unpaid : rows.reduce((t, r) => t + r.bill.amountCents, 0),
          )}</b></span>
        </MonthTotals>
      )}

      {/* A new bill: in a card of its own, laid out like the entry card's Bill form (label-left rows) */}
      {editing === 'new' && (
        <NewBillCard aria-label="New bill">
          <NewBillTitle>New bill</NewBillTitle>
          <BillEditor card noHeading categories={categories} onSave={onSave} onAddCategory={onAddCategory} onCancel={() => setEditing(null)} />
        </NewBillCard>
      )}

      <SheetBox>
        {rows.length === 0 ? (
          <EmptyNote>
            {bills.length === 0
              ? 'List your rent, utilities, phone, insurance and subscriptions here. They count in your budget right away; mark each one paid when you pay it.'
              : filter === 'unpaid' ? 'Nothing left to pay this month.'
              : filter === 'paid' ? 'No bills paid this month yet.'
              : 'Nothing here for this filter.'}
          </EmptyNote>
        ) : rows.map(({ bill, state }) => (editing === bill.id ? (
          <div key={bill.id} style={{ padding: '12px 16px' }}>
            {/* Editing a bill: the same card and layout as adding one */}
            <NewBillCard aria-label={`Edit ${bill.name}`} style={{ margin: 0 }}>
              <NewBillTitle>Edit bill</NewBillTitle>
              <BillEditor card noHeading bill={bill} categories={categories} onSave={onSave} onAddCategory={onAddCategory} onCancel={() => setEditing(null)} />
            </NewBillCard>
          </div>
        ) : (
          <Fragment key={bill.id}>
          <BillLine $muted={!billCounts(bill)}>
            <BillName>
              {bill.name}
              {bill.status === 'paused' && <TagNote>Paused</TagNote>}
              {bill.status === 'cancelled' && <TagNote>Cancelled{bill.cancelledOn ? ` ${formatDay(bill.cancelledOn)}` : ''}</TagNote>}
              <span>{bill.kind === 'subscription' ? 'Subscription' : 'Bill'}{catName(bill.categoryId) ? ` · ${catName(bill.categoryId)}` : ''}</span>
            </BillName>
            <Amount $strike={!billCounts(bill)}>
              {formatCents(bill.amountCents)}<small>{billPeriodSuffix(bill.frequency)}</small>
            </Amount>
            {dueCell(bill, state)}
            <BillActions
              bill={bill}
              state={state}
              today={today}
              onSave={onSave}
              onEdit={() => setEditing(bill.id)}
              onPayPart={due => setPayingPart({ billId: bill.id, due })}
              onStatus={status => setStatus(bill, status)}
              onDelete={() => onDelete(bill.id)}
            />
          </BillLine>
          {payingPart?.billId === bill.id && (
            <PayPartForm bill={bill} due={payingPart.due} today={today} onCancel={() => setPayingPart(null)}
              onPay={cents => { void onSave(payPartFor(bill, payingPart.due, cents, today, newId())); setPayingPart(null); }} />
          )}
          </Fragment>
        )))}
      </SheetBox>
    </Wrap>
  );
}

/** "Oct 15" this year, "Apr 1, 2027" otherwise */
/** How long after a payment the row still says which bill it covered */
const RECENT_PAYMENT_DAYS = 31;

function formatShort(day: string, today: string): string {
  return day.slice(0, 4) === today.slice(0, 4) ? formatDay(day).replace(/, \d{4}$/, '') : formatDay(day);
}
