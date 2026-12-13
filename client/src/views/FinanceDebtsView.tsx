import { useState } from 'react';
import styled from 'styled-components';
import { PillButton } from '../components/atoms/PillButton.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { FinanceShell } from '../components/organisms/FinanceShell.js';
import {
  Note, ProgressRule, ConfirmDelete, RowMenu, type RowMenuItem,
  PanelCard, CardTitle, FieldRow, OutlineBtn, SHEET_RULE,
} from '../components/molecules/FinanceParts.js';
import { useFinance } from '../hooks/useFinance.js';
import {
  DEBT_PERIODS, centsToInput, debtFraction, debtOwed, debtPlan, formatCents, formatDay, isDebt, newId, parseMoney, todayStr,
} from '../utils/finance.js';
import type { DebtPeriod, FinanceRecord, SavingsPot } from '../types/finance.js';

/* Debts: the same as Savings, the other way round — each debt starts at its principal
   (the balance owed), and you log each payment toward it. With its interest rate
   and its payment (or number of payments) it also shows the plan: how many
   payments, and what it costs in all by the end (debtPlan). Kept in the encrypted
   savings table as kind 'debt', so the server sees nothing new. */

const ErrorNote = styled.p`
  margin: -14px 0 20px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--color-danger);
`;

const Center = styled.div`
  display: flex;
  justify-content: center;
  padding: 48px 0;
`;

const Cards = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  align-items: start;
  @media (max-width: 900px) { grid-template-columns: minmax(0, 1fr); }
`;

/* "Owed in all" over a big thin figure, "New debt" across from it */
const Top = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 32px 0 36px;
`;

const TotalLabel = styled.div`
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-soft);
`;

const TotalFigure = styled.div`
  margin-top: 4px;
  font-family: var(--font-display);
  font-size: 38px;
  font-weight: 300;
  line-height: 1.05;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  small { margin-left: 10px; font-family: var(--font-sans); font-size: 14px; color: var(--text-muted); }
`;

const CardHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
`;

const Owed = styled.div`
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 24px 0 20px;
  /* "$120 of $500" in one size: the card's text size, the amount a shade firmer than "of …" */
  font-family: var(--font-sans);
  font-size: 17px;
  font-weight: 400;
  line-height: 1.4;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  small { font-size: inherit; color: var(--text-muted); }
`;

/* Log payment: one button across the card */
const OneButton = styled.div`
  display: grid;
  margin-top: 16px;
`;

const Entries = styled.div`
  margin-top: 26px;
  border-top: 1px solid ${SHEET_RULE};
`;

const Entry = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 12px;
  padding: 13px 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
  & + & { border-top: 1px solid ${SHEET_RULE}; }
  small { display: block; margin-top: 2px; font-size: 12px; color: var(--text-muted); }
  b { font-weight: 400; font-variant-numeric: tabular-nums; }
`;

/* The debt form's two rows: name | principal, then rate | payment | how often | number of payments */
const FormRow = styled(FieldRow)`
  & + & { margin-top: 10px; }
  @media (max-width: 640px) {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    & > label:nth-child(3) { border-left: none; }
    & > label:nth-child(n + 3) { border-top: 1px solid var(--border-card); }
  }
`;

const FormFoot = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

/* The plan under the figure: label over value, a few across */
const Facts = styled.dl`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 16px 20px;
  margin: 0 0 24px;
  font-family: var(--font-sans);
  dt { font-size: 12px; color: var(--text-muted); }
  dd { margin: 3px 0 0; font-size: 15px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  dd small { display: block; margin-top: 2px; font-size: 12px; color: var(--text-muted); }
`;

const PlanNote = styled.p<{ $danger?: boolean }>`
  margin: 0 0 24px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: ${({ $danger }) => ($danger ? 'var(--color-danger)' : 'var(--text-muted)')};
`;

const periodOf = (key: DebtPeriod | undefined) => DEBT_PERIODS.find(p => p.key === (key ?? 'month')) ?? DEBT_PERIODS[2];

/** "5 years", "18 months", "26 weeks": how long a number of payments takes */
function spanOf(payments: number, period: DebtPeriod | undefined): string {
  const years = payments / periodOf(period).perYear;
  if (years >= 2) return `${Math.round(years * 10) / 10} years`;
  const months = Math.round(years * 12);
  if (months >= 2) return `${months} months`;
  const weeks = Math.round(years * 52);
  return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
}

/** What a debt is, as typed into its form (text, so a half-typed figure stays as typed) */
interface DebtDraft { name: string; principal: string; apr: string; payment: string; period: DebtPeriod; count: string }

const draftOf = (d?: SavingsPot): DebtDraft => ({
  name: d?.name ?? '',
  principal: d?.startCents ? centsToInput(d.startCents) : '',
  apr: d?.aprPct !== undefined ? String(d.aprPct) : '',
  payment: d?.paymentCents ? centsToInput(d.paymentCents) : '',
  period: d?.paymentPeriod ?? 'month',
  count: d?.paymentCount ? String(d.paymentCount) : '',
});

/** The draft as the debt's fields, or what's wrong with it */
function readDraft(d: DebtDraft): { fields: Pick<SavingsPot, 'name' | 'startCents' | 'aprPct' | 'paymentCents' | 'paymentPeriod' | 'paymentCount'> } | { error: string } {
  if (!d.name.trim()) return { error: 'Give the debt a name.' };
  const principal = parseMoney(d.principal);
  if (principal === null || principal <= 0) return { error: 'Enter the principal, the balance owed, like 1200.00' };
  const apr = d.apr.trim() ? Number(d.apr.replace(/%/g, '').trim()) : undefined;
  if (apr !== undefined && (!Number.isFinite(apr) || apr < 0 || apr > 100)) return { error: 'Enter the interest rate as a percentage a year, like 6.5' };
  const payment = d.payment.trim() ? parseMoney(d.payment) : null;
  if (d.payment.trim() && (payment === null || payment <= 0)) return { error: 'Enter the payment as an amount, like 250.00' };
  const count = d.count.trim() ? Number(d.count.trim()) : undefined;
  if (count !== undefined && (!Number.isInteger(count) || count <= 0 || count > 1200)) return { error: 'Enter the number of payments as a whole number, like 60' };
  return { fields: {
    name: d.name.trim(), startCents: principal, aprPct: apr,
    paymentCents: payment ?? undefined, paymentPeriod: d.period, paymentCount: count,
  } };
}

/** A debt's name, principal, rate and payment — for a new debt and for editing one */
function DebtForm({ initial, submitLabel, onSubmit, onCancel, idPrefix }: {
  initial?: SavingsPot;
  submitLabel: string;
  onSubmit: (fields: Exclude<ReturnType<typeof readDraft>, { error: string }>['fields']) => void;
  onCancel?: () => void;
  idPrefix: string;
}) {
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState('');
  const set = (patch: Partial<DebtDraft>) => { setDraft(d => ({ ...d, ...patch })); setError(''); };
  return (
    <form style={{ marginTop: 14 }} onSubmit={e => {
      e.preventDefault();
      const read = readDraft(draft);
      if ('error' in read) { setError(read.error); return; }
      onSubmit(read.fields);
      if (!initial) setDraft(draftOf());
    }}>
      <FormRow $cols="minmax(0, 1fr) 170px">
        <label><input id={`${idPrefix}-name`} aria-label="Debt name" value={draft.name} onChange={e => set({ name: e.target.value })} placeholder="Debt name — credit card, car loan, student loan…" /></label>
        <label><span className="pre">$</span><input aria-label="Principal" inputMode="decimal" value={draft.principal} onChange={e => set({ principal: e.target.value })} placeholder="Principal" /></label>
      </FormRow>
      <FormRow $cols="120px 140px minmax(0, 1fr) 150px">
        <label><input aria-label="Interest rate, % a year" inputMode="decimal" value={draft.apr} onChange={e => set({ apr: e.target.value })} placeholder="Interest" /><span className="pre">%</span></label>
        <label><span className="pre">$</span><input aria-label="Payment" inputMode="decimal" value={draft.payment} onChange={e => set({ payment: e.target.value })} placeholder="Payment" /></label>
        <label>
          <select aria-label="How often a payment is due" value={draft.period} onChange={e => set({ period: e.target.value as DebtPeriod })}>
            {DEBT_PERIODS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
        <label><input aria-label="Number of payments" inputMode="numeric" value={draft.count} onChange={e => set({ count: e.target.value })} placeholder="No. of payments" /></label>
      </FormRow>
      {error && <ErrorNote role="alert" style={{ margin: '10px 0 0' }}>{error}</ErrorNote>}
      <FormFoot>
        <OutlineBtn type="submit" style={{ height: 34, padding: '0 18px' }}>{submitLabel}</OutlineBtn>
        {onCancel && <OutlineBtn type="button" $tone="neutral" style={{ height: 34, padding: '0 18px' }} onClick={onCancel}>Cancel</OutlineBtn>}
        <span>Give the payment or the number of payments. The other is worked out.</span>
      </FormFoot>
    </form>
  );
}

/** The plan under a debt's figure: principal, rate, payment, how many and the total by the end */
function DebtPlanFacts({ debt, onEdit }: { debt: SavingsPot; onEdit: () => void }) {
  const plan = debtPlan(debt);
  const per = periodOf(debt.paymentPeriod).per;
  if (!plan) {
    return (
      <PlanNote>
        Add the interest rate and the payment (or the number of payments) to see how long it takes and what it costs in all.{' '}
        <TextLink type="button" onClick={onEdit}>Add them</TextLink>
      </PlanNote>
    );
  }
  return (
    <>
      <Facts>
        <div><dt>Principal</dt><dd>{formatCents(debt.startCents ?? 0)}</dd></div>
        <div><dt>Interest rate</dt><dd>{debt.aprPct ? `${debt.aprPct}% a year` : 'None'}</dd></div>
        <div><dt>Payment</dt><dd>{formatCents(plan.kind === 'plan' ? plan.paymentCents : debt.paymentCents ?? 0)}<small>a {per}</small></dd></div>
        {plan.kind === 'plan' && <>
          <div><dt>Number of payments</dt><dd>{plan.payments}<small>{spanOf(plan.payments, debt.paymentPeriod)}</small></dd></div>
          <div><dt>Total paid at the end</dt><dd>{formatCents(plan.totalPaidCents)}<small>{formatCents(plan.interestCents)} of it interest</small></dd></div>
        </>}
      </Facts>
      {plan.kind === 'never' && (
        <PlanNote $danger role="status">
          This payment doesn’t cover the {formatCents(plan.interestPerPaymentCents)} of interest charged each {per}, so the debt would never be paid off.
        </PlanNote>
      )}
    </>
  );
}

const TextLink = styled.button`
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--color-accent-link);
  cursor: pointer;
  &:hover { text-decoration: underline; }
`;

function DebtCard({ debt, onSave, onDelete }: {
  debt: FinanceRecord<'savings'>;
  onSave: (d: SavingsPot & { id?: string }) => Promise<unknown>;
  onDelete: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(todayStr());
  const [editing, setEditing] = useState(false);
  const owed = debtOwed(debt);
  const start$ = debt.startCents ?? 0;
  const cents = parseMoney(amount);
  const ok = cents !== null && cents > 0;

  // A payment toward the debt
  const pay = () => {
    if (!ok || cents === null) return;
    void onSave({ ...debt, entries: [...debt.entries, { id: newId(), date, amountCents: cents, note: note.trim() || undefined }] });
    setAmount(''); setNote('');
  };

  const menu: RowMenuItem[] = [
    { label: 'Edit debt', onSelect: () => setEditing(true) },
    { label: 'Delete debt', danger: true, confirmLabel: 'Click again to delete', onSelect: onDelete },
  ];

  return (
    <PanelCard aria-label={debt.name}>
      <CardHead>
        <CardTitle>{debt.name}</CardTitle>
        <RowMenu label={`More actions for ${debt.name}`} items={menu} />
      </CardHead>

      {editing && (
        <DebtForm initial={debt} submitLabel="Save" idPrefix={`debt-${debt.id}`}
          onSubmit={fields => { void onSave({ ...debt, ...fields }); setEditing(false); }}
          onCancel={() => setEditing(false)} />
      )}

      {/* What's still owed, "of" the starting balance, and how far it's paid down */}
      <Owed>
        <span>{formatCents(owed)}</span>
        {start$ > 0 ? <small>{owed === 0 ? 'Paid off' : `of ${formatCents(start$)}`}</small> : null}
      </Owed>
      {start$ > 0 ? <div style={{ marginBottom: 24 }}><ProgressRule fraction={debtFraction(debt)} tone={owed === 0 ? 'success' : 'default'} /></div> : null}
      {!editing && <DebtPlanFacts debt={debt} onEdit={() => setEditing(true)} />}

      <form onSubmit={e => { e.preventDefault(); pay(); }}>
        <FieldRow $cols="150px 110px minmax(0, 1fr)">
          <label><input type="date" aria-label="Date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label><span className="pre">$</span><input aria-label="Amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" /></label>
          <label><input aria-label="Note" value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" /></label>
        </FieldRow>
        <OneButton>
          <OutlineBtn type="submit" disabled={!ok}>Log payment</OutlineBtn>
        </OneButton>
      </form>

      {debt.entries.length > 0 && (
        <Entries>
          {[...debt.entries].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50).map(e => (
            <Entry key={e.id}>
              <span>{e.amountCents >= 0 ? 'Paid' : 'Added'}<small>{[formatDay(e.date), e.note].filter(Boolean).join(' · ')}</small></span>
              <b>{formatCents(Math.abs(e.amountCents))}</b>
              <ConfirmDelete label="Remove" onConfirm={() => void onSave({ ...debt, entries: debt.entries.filter(x => x.id !== e.id) })} />
            </Entry>
          ))}
        </Entries>
      )}
    </PanelCard>
  );
}

/** Debts: each with a starting balance, payments logged against it, and any charges added. */
export function FinanceDebtsView() {
  return (
    <FinanceShell>
      <Debts />
    </FinanceShell>
  );
}

function Debts() {
  const savings = useFinance('savings');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  if (savings.status === 'idle' || savings.status === 'loading') return <Center><Spinner size={32} /></Center>;

  const debts = savings.records.filter(isDebt);
  const owed = debts.reduce((s, d) => s + debtOwed(d), 0);

  return (
    <section>
      <Top>
        <div>
          <TotalLabel>Owed in all</TotalLabel>
          <TotalFigure>{formatCents(owed)}</TotalFigure>
        </div>
        <PillButton type="button" $variant="solid" onClick={() => {
          // With no debts the form is already open: New debt just takes you to its name box
          if (debts.length === 0) { document.getElementById('new-debt-name')?.focus(); return; }
          setAdding(a => !a);
        }}>{adding && debts.length > 0 ? 'Close' : 'New debt'}</PillButton>
      </Top>

      {(adding || debts.length === 0) && (
        <div style={{ marginBottom: 32 }}>
          <DebtForm submitLabel="Add debt" idPrefix="new-debt" onSubmit={fields => {
            setError('');
            void savings.save({ kind: 'debt', ...fields, entries: [] })
              .then(r => { if (!r) setError('Couldn’t save that debt. Try again.'); });
            setAdding(false);
          }} />
          {error && <ErrorNote role="alert" style={{ margin: '10px 0 0' }}>{error}</ErrorNote>}
        </div>
      )}

      {debts.length === 0 ? (
        <Note>Add each debt with what you owe on it, its interest rate and its payment, then log each payment you make toward it.</Note>
      ) : (
        <Cards>
          {debts.map(d => (
            <DebtCard key={d.id} debt={d} onSave={x => savings.save(x)} onDelete={() => void savings.remove(d.id)} />
          ))}
        </Cards>
      )}
    </section>
  );
}
