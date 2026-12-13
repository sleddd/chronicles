import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { PillButton } from '../atoms/PillButton.js';
import { SpendDonut } from '../molecules/charts/SpendDonut.js';
import { Icon } from '../atoms/core/Icon.jsx';
import {
  Note, Actions, CellInput, StatBoxRow, StatCell, MoneyForm, TextAction,
  SheetHead, RuledSheetHead, SheetHeading, SheetBox, SHEET_RULE, FoldHeading,
} from '../molecules/FinanceParts.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import {
  budgetSummary, centsToInput, formatCents, formatMonth, parseMoney, spendingBreakdown, UNCATEGORIZED,
} from '../../utils/finance.js';
import { STARTER_CATEGORIES, type BudgetCategory, type FinanceRecord } from '../../types/finance.js';

interface BudgetTableProps {
  categories: FinanceRecord<'budget'>[];
  bills: FinanceRecord<'bills'>[];
  expenses: FinanceRecord<'expenses'>[];
  month: string;
  /** Expected income a month (the `financeIncome` setting), null until it's set */
  incomeCents: number | null;
  onSetIncome: (cents: number) => void;
  onSave: (category: BudgetCategory & { id?: string }) => Promise<unknown>;
  onDelete: (id: string) => void;
}

/* Budget, chart, and category summary each have their own panel. */
const CATS_OPEN_KEY = 'finance-by-category-open-v1';

const Top = styled.section`
  margin-top: 48px;
  padding: 24px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  @media (max-width: 640px) { padding: 16px; }
  html[data-theme='light'] & { background: var(--bg-panel); border-color: var(--edge-card-firm); } /* light: the card colour on the finance cards, with their edge, as dark as the dashboard widgets' */
`;

const BreakdownCard = styled.section`
  margin-top: 48px;
  padding: 20px 22px 22px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  @media (max-width: 640px) { padding: 16px; }
  html[data-theme='light'] & { background: var(--bg-panel); border-color: var(--edge-card-firm); } /* light: the card colour on the finance cards, with their edge, as dark as the dashboard widgets' */
`;

const Section = styled.section`
  margin-top: 48px;
`;

const CategoryCard = styled.section`
  margin-top: 48px;
  padding: 20px 22px 22px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  @media (max-width: 640px) { padding: 16px; }
  html[data-theme='light'] & { background: var(--bg-panel); border-color: var(--edge-card-firm); } /* light: the card colour on the finance cards, with their edge, as dark as the dashboard widgets' */
`;

const COLS = 'minmax(0, 1.6fr) repeat(3, minmax(0, 1fr))';

const Grid = styled.div`
  display: grid;
  grid-template-columns: ${COLS};
  align-items: center;
  gap: 16px;
  padding: 14px 28px;
  font-family: var(--font-sans);
  font-size: 15px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  & > :not(:first-child) { text-align: right; }
  & + & { border-top: 1px solid ${SHEET_RULE}; }
  html[data-theme='light'] && + && { border-top-color: #dee5ec; } /* light: the line between rows a little darker */
  @media (max-width: 640px) {
    grid-template-columns: minmax(0, 1fr) repeat(3, 84px);
    gap: 10px;
    padding: 12px 16px;
  }
`;

const HeadGrid = styled(Grid)`
  padding-top: 16px;
  padding-bottom: 12px;
  font-size: 13px;
  color: var(--text-muted);
`;

const Name = styled.div`
  min-width: 0;
  span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

/* 3px bar under the name: share of the budget used (bills + spending) */
const Bar = styled.div<{ $pct: number; $over: boolean }>`
  width: min(100%, 160px);
  height: 3px;
  margin-top: 8px;
  border-radius: 2px;
  background: linear-gradient(${({ $over }) => ($over ? 'var(--color-danger)' : 'var(--color-accent)')}, ${({ $over }) => ($over ? 'var(--color-danger)' : 'var(--color-accent)')}) no-repeat left / ${({ $pct }) => $pct}% 100%, ${SHEET_RULE};
`;

const Quiet = styled.span`
  color: var(--text-muted);
`;

/* Categories: one outlined box of rows — ↑/↓, the name (click to rename),
   archive and delete icons — ending in an "+ Add a category" row */
const CatRow = styled.div<{ $archived?: boolean }>`
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  min-height: 46px;
  padding: 4px 16px 4px 10px;
  font-family: var(--font-sans);
  font-size: 15px;
  color: ${({ $archived }) => ($archived ? 'var(--text-muted)' : 'var(--text-secondary)')};
  & + & { border-top: 1px solid ${SHEET_RULE}; }
  html[data-theme='light'] && + && { border-top-color: #dee5ec; } /* light: the line between rows a little darker */
`;

const Move = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  button {
    display: inline-flex;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
    &:hover:not(:disabled) { color: var(--text-primary); }
    &:disabled { opacity: 0.3; cursor: default; }
  }
`;

const CatName = styled.button`
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  font: inherit;
  color: inherit;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
  small { margin-left: 8px; font-size: 12px; color: var(--text-muted); }
`;

const IconBtns = styled.div`
  display: flex;
  align-items: center;
  gap: 18px;
`;

const IconBtn = styled.button<{ $danger?: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 13px;
  color: ${({ $danger }) => ($danger ? 'var(--color-danger)' : 'var(--text-muted)')};
  cursor: pointer;
  &:hover { color: ${({ $danger }) => ($danger ? 'var(--color-danger)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

const RenameInput = styled.input`
  && {
    width: 100%;
    min-width: 0;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-primary);
  }
`;

const AddCat = styled.form`
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 48px;
  padding: 0 20px;
  background: var(--bg-panel);
  border-top: 1px solid ${SHEET_RULE};
  color: var(--text-muted);
  input {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: none !important;
    background: transparent !important;
    outline: none;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--text-secondary);
  }
  input::placeholder { color: var(--text-hint); }
`;

const Count = styled.span`
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

/* The budgeted amount reads as plain text until you click into it */
const PlainInput = styled(CellInput)`
  && {
    min-height: 28px;
    padding: 0 6px;
    background-color: transparent !important;
    font-size: 15px;
    color: var(--text-secondary);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  &&:hover { background-color: var(--bg-row-hover) !important; }
  &&:focus { background-color: var(--bg-sunken) !important; }
`;

/** Budgeted amount typed straight into the row; saved on blur / Enter. (Stored as the category's
    `monthlyPlannedCents`: the name the record has always had) */
function PlannedInput({ category, onSave }: { category: FinanceRecord<'budget'>; onSave: BudgetTableProps['onSave'] }) {
  const [text, setText] = useState(centsToInput(category.monthlyPlannedCents));
  const commit = () => {
    const cents = parseMoney(text || '0');
    if (cents === null || cents < 0) { setText(centsToInput(category.monthlyPlannedCents)); return; }
    if (cents !== category.monthlyPlannedCents) void onSave({ ...category, monthlyPlannedCents: cents });
    setText(centsToInput(cents));
  };
  return (
    <PlainInput
      inputMode="decimal"
      aria-label={`${category.name} budgeted per month`}
      value={text}
      onChange={e => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    />
  );
}

/**
 * Monthly budget: the month's income against what's budgeted, then each
 * category's budgeted amount against what it spent — its bills due that month
 * (straight from the bills list, counted as soon as a bill is entered) and the
 * spending logged, as one figure.
 */
export function BudgetTable({ categories, bills, expenses, month, incomeCents, onSetIncome, onSave, onDelete }: BudgetTableProps) {
  // Income a month, typed in place (Set income / Update)
  const [incomeDraft, setIncomeDraft] = useState<string | null>(null);
  const incomeTyped = incomeDraft === null ? null : parseMoney(incomeDraft);
  const [newName, setNewName] = useState('');
  // By category folds away too; closed until opened (remembered per browser)
  const [catsOpen, setCatsOpen] = useState(() => { try { return localStorage.getItem(CATS_OPEN_KEY) === '1'; } catch { return false; } });
  const toggleCats = () => {
    const next = !catsOpen;
    setCatsOpen(next);
    if (!next) setManaging(false);
    try { localStorage.setItem(CATS_OPEN_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [seeding, setSeeding] = useState(false);

  const sortedCats = useMemo(() => [...categories].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)), [categories]);
  const summary = useMemo(() => budgetSummary(sortedCats, bills, expenses, month), [sortedCats, bills, expenses, month]);
  const breakdown = useMemo(() => spendingBreakdown(summary.rows), [summary]);
  const nextOrder = sortedCats.reduce((m, c) => Math.max(m, c.order), -1) + 1;

  const addStarters = async () => {
    setSeeding(true);
    let order = nextOrder;
    for (const c of STARTER_CATEGORIES) {
      if (sortedCats.some(x => x.name.toLowerCase() === c.name.toLowerCase())) continue;
      await onSave({ name: c.name, monthlyPlannedCents: c.monthlyPlannedCents, order: order++ });
    }
    setSeeding(false);
  };

  const [deleting, setDeleting] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const budgeted = summary.totals.plannedCents;
  const surplus = incomeCents === null ? null : incomeCents - budgeted;
  const activeCount = sortedCats.filter(c => !c.archived).length;
  const move = (idx: number, dir: -1 | 1) => {
    const c = sortedCats[idx];
    const other = sortedCats[idx + dir];
    if (!other) return;
    void onSave({ ...c, order: other.order });
    void onSave({ ...other, order: c.order === other.order ? c.order - dir : c.order });
  };
  const commitRename = (c: FinanceRecord<'budget'>) => {
    if (renaming && renaming.name.trim() && renaming.name.trim() !== c.name) void onSave({ ...c, name: renaming.name.trim() });
    setRenaming(null);
  };

  return (
    <>
      <Top aria-label="Budget">
        <RuledSheetHead>
          <SheetHeading>Budget</SheetHeading>
          {incomeDraft === null && (
            <TextAction type="button" onClick={() => setIncomeDraft(incomeCents === null ? '' : centsToInput(incomeCents))}>
              {incomeCents === null ? 'Set income' : 'Update income'}
            </TextAction>
          )}
        </RuledSheetHead>
        {incomeDraft !== null && (
          <MoneyForm style={{ marginBottom: 20 }} onSubmit={e => {
            e.preventDefault();
            if (incomeTyped === null || incomeTyped < 0) return;
            onSetIncome(incomeTyped);
            setIncomeDraft(null);
          }}>
            <label>$<input autoFocus inputMode="decimal" value={incomeDraft} onChange={e => setIncomeDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') setIncomeDraft(null); }}
              placeholder="0.00" aria-label="Income a month" /></label>
            <PillButton type="submit" disabled={incomeTyped === null || incomeTyped < 0}>Save income</PillButton>
            <TextAction type="button" onClick={() => setIncomeDraft(null)}>Cancel</TextAction>
          </MoneyForm>
        )}
        <StatBoxRow $cols={4} $flush>
          <StatCell label="Income" cents={incomeCents ?? 0}
            sub={incomeCents === null ? 'Set what you expect a month' : 'Expected a month'} />
          <StatCell label="Budgeted" cents={budgeted} sub={`Across ${summary.rows.filter(r => r.plannedCents > 0).length} categories`} />
          {surplus === null
            ? <StatCell label="Surplus or shortfall" cents={0} sub="Set your income to see it" />
            : <StatCell label={surplus < 0 ? 'Shortfall' : 'Surplus'} cents={Math.abs(surplus)} tone={surplus < 0 ? 'danger' : 'accent'}
                sub={surplus < 0 ? 'Budgeted beyond your income' : 'Income not yet budgeted'} />}
          <StatCell label="Bills this month" cents={summary.totals.billsCents} sub={`Due in ${formatMonth(month)}`} />
        </StatBoxRow>
      </Top>
      {breakdown.length > 0 && (
        <BreakdownCard aria-label="Where it goes (includes logged spending)">
          <RuledSheetHead>
            <SheetHeading style={{ lineHeight: 1.5 }}>Where it goes (includes logged spending)</SheetHeading>
          </RuledSheetHead>
          <SpendDonut slices={breakdown} totalCents={summary.totals.billsCents + summary.totals.spendingCents} />
        </BreakdownCard>
      )}

      <CategoryCard aria-label="By category">
        {sortedCats.length === 0 ? <SheetHead><SheetHeading style={{ fontSize: 20 }}>By category</SheetHeading></SheetHead> : (
          <SheetHead style={{ ...(catsOpen ? {} : { marginBottom: 0 }) }}>
            <FoldHeading type="button" aria-expanded={catsOpen} aria-controls="budget-by-category" onClick={toggleCats}>
              <SheetHeading as="h2" style={{ fontSize: 20 }}>By category</SheetHeading>
              <Icon name={catsOpen ? 'chevron-up' : 'chevron-down'} size={18} strokeWidth={2} />
              {!catsOpen && <small>{summary.rows.length} {summary.rows.length === 1 ? 'category' : 'categories'}</small>}
            </FoldHeading>
          </SheetHead>
        )}
        {sortedCats.length === 0 ? (
          <>
            <Note>Set up categories with an amount budgeted each month — start with a set below, or add your own under Categories. Bills count in their category as soon as you add them, and spending you log fills in the rest.</Note>
            <Actions style={{ justifyContent: 'flex-start', marginTop: 12 }}>
              <PillButton type="button" disabled={seeding} onClick={() => void addStarters()}>Add starter categories</PillButton>
            </Actions>
          </>
        ) : catsOpen && (
          <SheetBox id="budget-by-category" role="table" aria-label={`Budget for ${formatMonth(month)}`}>
            <HeadGrid role="row">
              <span role="columnheader">Category</span><span role="columnheader">Budgeted</span><span role="columnheader">Spent</span><span role="columnheader">Left</span>
            </HeadGrid>
            {summary.rows.map(r => {
              const cat = sortedCats.find(c => c.id === r.categoryId);
              const used = r.billsCents + r.spendingCents;
              const over = r.leftCents < 0;
              return (
                <Grid key={r.categoryId} role="row" style={cat?.archived ? { color: 'var(--text-muted)' } : undefined}>
                  <Name role="cell">
                    <span>{r.name}</span>
                    <Bar $pct={r.plannedCents > 0 ? Math.min(100, (used / r.plannedCents) * 100) : 0} $over={over}
                      role={r.plannedCents > 0 ? 'img' : undefined}
                      aria-hidden={r.plannedCents > 0 ? undefined : true}
                      aria-label={r.plannedCents > 0 ? `${Math.round((used / r.plannedCents) * 100)}% of budget used` : undefined} />
                  </Name>
                  {cat && r.categoryId !== UNCATEGORIZED
                    ? <span role="cell"><PlannedInput key={`${cat.id}:${cat.monthlyPlannedCents}`} category={cat} onSave={onSave} /></span>
                    : <Quiet role="cell">—</Quiet>}
                  {/* Spent: the month's bills in it and the spending logged, as one figure */}
                  {used ? <span role="cell">{formatCents(used)}</span> : <Quiet role="cell">{formatCents(0)}</Quiet>}
                  {over
                    ? <span role="cell" style={{ color: 'var(--color-danger)' }}>{formatCents(-r.leftCents)} over</span>
                    : r.leftCents > 0
                      ? <span role="cell" style={{ color: 'var(--color-accent-link)' }}>{formatCents(r.leftCents)}</span>
                      : <Quiet role="cell">{formatCents(0)}</Quiet>}
                </Grid>
              );
            })}
          </SheetBox>
        )}
        {/* The category editor stays folded away until asked for */}
        {(catsOpen || sortedCats.length === 0) && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
            <PillButton type="button" $variant="neutral" aria-expanded={managing} onClick={() => setManaging(m => !m)}>
              {managing ? 'Done managing categories' : 'Manage categories'}
            </PillButton>
          </div>
        )}
      </CategoryCard>

      {managing && <Section aria-label="Categories">
        <SheetHead>
          <SheetHeading>Categories</SheetHeading>
          <Count>{activeCount} active</Count>
        </SheetHead>
        <SheetBox>
          {sortedCats.map((c, idx) => (
            <CatRow key={c.id} $archived={c.archived}>
              <Move>
                <button type="button" aria-label={`Move ${c.name} up`} disabled={idx === 0} onClick={() => move(idx, -1)}>
                  <Icon name="chevron-up" size={16} strokeWidth={2} />
                </button>
                <button type="button" aria-label={`Move ${c.name} down`} disabled={idx === sortedCats.length - 1} onClick={() => move(idx, 1)}>
                  <Icon name="chevron-down" size={16} strokeWidth={2} />
                </button>
              </Move>
              {renaming?.id === c.id ? (
                <RenameInput
                  aria-label="Category name"
                  value={renaming.name}
                  autoFocus
                  onChange={e => setRenaming({ id: c.id, name: e.target.value })}
                  onBlur={() => commitRename(c)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') commitRename(c);
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <CatName type="button" title="Rename" onClick={() => setRenaming({ id: c.id, name: c.name })}>
                  {c.name}{c.archived && <small>Archived</small>}
                </CatName>
              )}
              <IconBtns>
                <IconBtn type="button" title={c.archived ? 'Restore' : 'Archive'} aria-label={c.archived ? `Restore ${c.name}` : `Archive ${c.name}`}
                  onClick={() => void onSave({ ...c, archived: !c.archived || undefined })}>
                  <MaterialIcon $size={20}>{c.archived ? 'unarchive' : 'archive'}</MaterialIcon>
                </IconBtn>
                {deleting === c.id ? (
                  <IconBtn type="button" $danger autoFocus onBlur={() => setDeleting(null)}
                    onClick={() => { setDeleting(null); onDelete(c.id); }} aria-label={`Confirm delete ${c.name}`}>
                    <MaterialIcon $size={20}>delete</MaterialIcon>Delete?
                  </IconBtn>
                ) : (
                  <IconBtn type="button" title="Delete" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c.id)}>
                    <MaterialIcon $size={20}>delete</MaterialIcon>
                  </IconBtn>
                )}
              </IconBtns>
            </CatRow>
          ))}
          <AddCat onSubmit={e => {
            e.preventDefault();
            if (!newName.trim()) return;
            void onSave({ name: newName.trim(), monthlyPlannedCents: 0, order: nextOrder });
            setNewName('');
          }}>
            <Icon name="plus" size={16} strokeWidth={2} />
            <input aria-label="Add a category" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Add a category, e.g. pets, kids, gifts" />
          </AddCat>
        </SheetBox>
        <Note style={{ marginTop: 12, color: 'var(--text-muted)' }}>Click a name to rename it. Archive keeps a category's history but hides it from new bills and spending; deleting leaves its lines uncategorized.</Note>
      </Section>}
    </>
  );
}
