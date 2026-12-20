import { Fragment, useMemo, useState, type ReactNode } from 'react';
import styled from 'styled-components';
import {
  AI_PROVIDERS, USAGE_PURPOSES, USAGE_SETTING_KEY, parseUsageSetting,
  type ModelCallUsage, type ModelPrice, type UsageMonth, type UsagePurpose, type UsageTotals,
} from '@chronicles/shared';
import { CollapsibleCard } from './CollapsibleCard.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { PillButton } from '../atoms/PillButton.js';
import { QuietLink } from '../molecules/SettingsGroup.js';
import { useEncryptedSetting } from '../../hooks/useEncryptedSetting.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { AI_PROVIDER_LABELS } from '../../services/aiAssistant.js';
import { DEFAULT_PRICES } from '../../services/samPrices.js';
import { localMonth, setPriceOverride } from '../../services/aiUsage.js';
import { showFlash } from '../../services/flashNotice.js';
import { tableColumnRules } from '../../styles/columnRules.js';
import { cardLabel } from '../../styles/cardLabel.js';

/*
 * The assistant's usage (the assistant's page, under its settings): tokens and estimated
 * cost from the sealed `aiUsage` setting, in Standard and Extended alike. Never in the chat.
 * It must not fill the screen: the card starts folded to one line — this month's estimated total.
 * Unfolded, one row per provider; a provider opens to its models, a model to its purposes. Previous
 * months, cost per turn (the latest 20, then more) and the prices are each folded on their own.
 * Every cost is an estimate: providers report tokens, and the prices are a table the person can
 * correct for any model.
 */

const PURPOSE_LABELS: Record<UsagePurpose, string> = {
  chat: 'Chat', recap: 'Recaps', title: 'Titles', dailySummary: 'Daily summary', tidy: 'Tidying memories', letter: 'Letters',
};
const TURNS_PAGE = 20;

const tokens = (n: number) => n.toLocaleString();
/** "$4.12"; under a cent "<$0.01"; `fine` for a single turn: "$0.0042" */
export function money(usd: number, fine = false): string {
  if (fine) return usd > 0 && usd < 0.0001 ? '<$0.0001' : `$${usd.toFixed(4)}`;
  return usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}
const monthName = (month: string, withYear = false) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, withYear ? { month: 'long', year: 'numeric' } : { month: 'long' });
};
const monthCost = (m: UsageMonth | undefined) => Object.values(m?.providers ?? {}).reduce((sum, p) => sum + (p?.totals.costUsd ?? 0), 0);

const Note = styled.p`
  margin: 0 0 16px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Scroll = styled.div`
  overflow-x: auto;
`;

const Table = styled.table`
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  th {
    ${cardLabel}
    font-size: 11px;
    text-align: right;
    padding: 0 10px 8px;
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  th:first-child { text-align: left; padding-left: 0; }
  td {
    padding: 10px;
    text-align: right;
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  td:first-child { text-align: left; padding-left: 0; white-space: normal; }
  td:last-child, th:last-child { padding-right: 0; }
  tr[data-depth='1'] td:first-child { padding-left: 22px; }
  tr[data-depth='2'] td:first-child { padding-left: 44px; color: var(--text-muted); }
  ${tableColumnRules}
`;

const RowToggle = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  & > svg { flex: none; color: var(--text-muted); transition: transform 150ms ease; }
  &[aria-expanded='true'] > svg { transform: rotate(180deg); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
`;

const SubHead = styled.button`
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-top: 24px;
  padding: 0 0 10px;
  border: none;
  border-bottom: 1px solid var(--border-subtle);
  background: none;
  cursor: pointer;
  ${cardLabel}
  & > svg { transition: transform 150ms ease; }
  &[aria-expanded='true'] > svg { transform: rotate(180deg); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
`;

const SubBody = styled.div`
  padding-top: 12px;
`;

const PriceInput = styled.input.attrs({ type: 'number', min: 0, step: 'any', inputMode: 'decimal' })`
  width: 76px;
  padding: 4px 6px;
  border-radius: 4px;
  background: var(--bg-sunken);
  border: 1px solid var(--border-field, var(--border-subtle));
  color: var(--text-primary);
  font: inherit;
  text-align: right;
`;

function Sub({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={title}>
      <SubHead type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {title}
        <Icon name="chevron-down" size={16} strokeWidth={1.8} aria-hidden="true" />
      </SubHead>
      {open && <SubBody>{children}</SubBody>}
    </section>
  );
}

function Cells({ totals }: { totals: UsageTotals }) {
  return (
    <>
      <td>{tokens(totals.tokens.input)}</td>
      <td>{tokens(totals.tokens.output)}</td>
      <td>{tokens(totals.tokens.cacheRead)}</td>
      <td>{tokens(totals.tokens.cacheWrite)}</td>
      <td>{money(totals.costUsd)}</td>
      <td>{totals.unpricedCalls || ''}</td>
    </>
  );
}

const HEAD = (first: string) => (
  <thead><tr><th scope="col">{first}</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Cache read</th><th scope="col">Cache write</th><th scope="col">Est. cost</th><th scope="col">No price</th></tr></thead>
);

/** One turn's calls (or one call outside a turn: a recap, the summary, tidying, a letter) */
interface TurnRow { key: string; at: string; models: string[]; purpose: UsagePurpose; input: number; output: number; costUsd: number; unpriced: number }

export function turnRows(calls: ModelCallUsage[]): TurnRow[] {
  const rows = new Map<string, TurnRow>();
  calls.forEach((call, i) => {
    const key = call.turnId ? `turn:${call.turnId}` : `call:${i}`;
    const row = rows.get(key) ?? { key, at: call.at, models: [], purpose: call.purpose, input: 0, output: 0, costUsd: 0, unpriced: 0 };
    if (!row.models.includes(call.model)) row.models.push(call.model);
    if (call.at > row.at) row.at = call.at;
    row.input += call.tokens.input + call.tokens.cacheRead + call.tokens.cacheWrite;
    row.output += call.tokens.output;
    if (call.costUsd === null) row.unpriced += 1; else row.costUsd += call.costUsd;
    rows.set(key, row);
  });
  return [...rows.values()];
}

function PriceRow({ model, price, overridden, onSave, onReset }: {
  model: string; price: ModelPrice | undefined; overridden: boolean;
  onSave: (price: ModelPrice) => Promise<void>; onReset: () => Promise<void>;
}) {
  const show = (n: number | undefined) => (n === undefined ? '' : String(n));
  const [draft, setDraft] = useState({ input: show(price?.input), output: show(price?.output), cacheRead: show(price?.cacheRead), cacheWrite: show(price?.cacheWrite) });
  const [saving, setSaving] = useState(false);
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
  const valid = [draft.input, draft.output].every(s => s.trim() !== '' && Number(s) >= 0)
    && [draft.cacheRead, draft.cacheWrite].every(s => s.trim() === '' || Number(s) >= 0);
  const save = async () => {
    setSaving(true);
    try {
      const next: ModelPrice = { input: Number(draft.input), output: Number(draft.output) };
      const cacheRead = num(draft.cacheRead);
      const cacheWrite = num(draft.cacheWrite);
      if (cacheRead !== undefined) next.cacheRead = cacheRead;
      if (cacheWrite !== undefined) next.cacheWrite = cacheWrite;
      await onSave(next);
    } finally { setSaving(false); }
  };
  const field = (key: keyof typeof draft, label: string) => (
    <td><PriceInput aria-label={`${label}, ${model}`} value={draft[key]} onChange={e => setDraft(d => ({ ...d, [key]: e.target.value }))} /></td>
  );
  return (
    <tr>
      <td>{model}{overridden ? ' (yours)' : price ? '' : ' (no price)'}</td>
      {field('input', 'Input price')}
      {field('output', 'Output price')}
      {field('cacheRead', 'Cache read price')}
      {field('cacheWrite', 'Cache write price')}
      <td>
        <PillButton type="button" style={{ minWidth: 0, padding: '4px 12px' }} disabled={!valid || saving} onClick={() => void save()}>Save</PillButton>
        {overridden && <QuietLink type="button" style={{ marginLeft: 10 }} onClick={() => void onReset()}>Default</QuietLink>}
      </td>
    </tr>
  );
}

export function UsageSection({ id = 'ai-usage' }: { id?: string }) {
  const { encryptBytes, decryptBytes } = useEncryption();
  const [stored] = useEncryptedSetting<unknown>(USAGE_SETTING_KEY, null);
  const usage = useMemo(() => parseUsageSetting(stored), [stored]);
  const thisMonth = localMonth(new Date());
  const [month, setMonth] = useState(thisMonth);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [turnsShown, setTurnsShown] = useState(TURNS_PAGE);

  const shown = usage.months.find(m => m.month === month);
  const current = usage.months.find(m => m.month === thisMonth);
  const toggle = (key: string) => setOpenRows(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const turns = useMemo(() => turnRows(usage.recentCalls), [usage.recentCalls]);
  const unpriced = Object.values(shown?.providers ?? {}).reduce((n, p) => n + (p?.totals.unpricedCalls ?? 0), 0);

  // Every model with a price, a price of its own, or usage
  const models = useMemo(() => {
    const seen = new Set<string>([...Object.keys(DEFAULT_PRICES), ...Object.keys(usage.priceOverrides)]);
    for (const m of usage.months) for (const p of Object.values(m.providers)) for (const model of Object.keys(p?.models ?? {})) seen.add(model);
    return [...seen].sort();
  }, [usage]);

  const cipher = { encryptBytes, decryptBytes };
  const savePrice = async (model: string, price: ModelPrice | null) => {
    try { await setPriceOverride(model, price, cipher); }
    catch { showFlash('Couldn’t save the price. Try again.'); }
  };

  return (
    <CollapsibleCard id={id} storageKey="ai-usage-cards-v1" defaultOpen={false}
      title={`Usage · ${monthName(thisMonth)}: ${money(monthCost(current))}`}>
      <Note>
        {monthName(month, true)}: about {money(monthCost(shown))} across every model call — chats, recaps, the daily summary, tidying and letters — in Standard and Extended alike.
        {' '}Estimates from the tokens each provider reported and the prices below{unpriced ? `; ${unpriced} call${unpriced === 1 ? '' : 's'} had no price and aren’t counted` : ''}.
        {month !== thisMonth && <> <QuietLink type="button" onClick={() => setMonth(thisMonth)}>Back to this month</QuietLink></>}
      </Note>
      <Scroll>
        <Table aria-label={`Usage by provider, ${monthName(month, true)}`}>
          {HEAD('Provider')}
          <tbody>
            {AI_PROVIDERS.filter(p => shown?.providers[p]).map(provider => {
              const entry = shown!.providers[provider]!;
              const providerKey = `${month}:${provider}`;
              const providerOpen = openRows.has(providerKey);
              return (
                <Fragment key={provider}>
                  <tr data-depth="0">
                    <td>
                      <RowToggle type="button" aria-expanded={providerOpen} onClick={() => toggle(providerKey)}>
                        {AI_PROVIDER_LABELS[provider]}<Icon name="chevron-down" size={14} strokeWidth={1.8} aria-hidden="true" />
                      </RowToggle>
                    </td>
                    <Cells totals={entry.totals} />
                  </tr>
                  {providerOpen && Object.entries(entry.models).sort(([, a], [, b]) => b.totals.costUsd - a.totals.costUsd).map(([model, modelEntry]) => {
                    const modelKey = `${providerKey}:${model}`;
                    const modelOpen = openRows.has(modelKey);
                    return (
                      <Fragment key={model}>
                        <tr data-depth="1">
                          <td>
                            <RowToggle type="button" aria-expanded={modelOpen} onClick={() => toggle(modelKey)}>
                              {model}<Icon name="chevron-down" size={14} strokeWidth={1.8} aria-hidden="true" />
                            </RowToggle>
                          </td>
                          <Cells totals={modelEntry.totals} />
                        </tr>
                        {modelOpen && USAGE_PURPOSES.filter(p => modelEntry.purposes[p]).map(purpose => (
                          <tr key={purpose} data-depth="2">
                            <td>{PURPOSE_LABELS[purpose]}</td>
                            <Cells totals={modelEntry.purposes[purpose]!} />
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </Fragment>
              );
            })}
            {!shown && <tr><td colSpan={7}>Nothing used in {monthName(month, true)}.</td></tr>}
          </tbody>
        </Table>
      </Scroll>

      <Sub title="Previous months">
        {usage.months.length === 0 ? <Note>No months yet.</Note> : (
          <Table aria-label="Months">
            <thead><tr><th scope="col">Month</th><th scope="col">Est. cost</th></tr></thead>
            <tbody>
              {usage.months.map(m => (
                <tr key={m.month}>
                  <td>
                    <RowToggle type="button" aria-pressed={m.month === month} onClick={() => setMonth(m.month)}>{monthName(m.month, true)}</RowToggle>
                  </td>
                  <td>{money(monthCost(m))}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Sub>

      <Sub title="Cost per turn">
        {turns.length === 0 ? <Note>No calls yet.</Note> : (
          <>
            <Scroll>
              <Table aria-label="Cost per turn">
                <thead><tr><th scope="col">When</th><th scope="col">For</th><th scope="col">Model</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Est. cost</th></tr></thead>
                <tbody>
                  {turns.slice(0, turnsShown).map(t => (
                    <tr key={t.key}>
                      <td>{new Date(t.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                      <td>{PURPOSE_LABELS[t.purpose]}</td>
                      <td>{t.models.join(', ')}</td>
                      <td>{tokens(t.input)}</td>
                      <td>{tokens(t.output)}</td>
                      <td>{t.unpriced && !t.costUsd ? 'no price' : money(t.costUsd, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Scroll>
            {turns.length > turnsShown && (
              <div style={{ marginTop: 12 }}>
                <QuietLink type="button" onClick={() => setTurnsShown(n => n + TURNS_PAGE)}>Show more</QuietLink>
              </div>
            )}
          </>
        )}
      </Sub>

      <Sub title="Prices">
        <Note>US dollars per million tokens. These are estimates for working out cost — providers bill by their own price lists. Set your own for any model; a model with no price shows its calls as “no price”.</Note>
        <Scroll>
          <Table aria-label="Prices per million tokens">
            <thead><tr><th scope="col">Model</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Cache read</th><th scope="col">Cache write</th><th scope="col" aria-label="Actions" /></tr></thead>
            <tbody>
              {models.map(model => (
                <PriceRow key={`${model}:${JSON.stringify(usage.priceOverrides[model] ?? null)}`} model={model}
                  price={usage.priceOverrides[model] ?? DEFAULT_PRICES[model]} overridden={!!usage.priceOverrides[model]}
                  onSave={price => savePrice(model, price)} onReset={() => savePrice(model, null)} />
              ))}
            </tbody>
          </Table>
        </Scroll>
      </Sub>
    </CollapsibleCard>
  );
}
