import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { PillButton } from '../atoms/PillButton.js';
import { useSaveCommand } from '../../hooks/useSaveCommand.js';
import { useSaveFields } from '../../hooks/useSaveFields.js';
import { useTodayDoses, DOSES_CHANGED } from '../../hooks/useTodayDoses.js';
import type { ScheduledDose } from '../../types/health.js';
import { useAsNeededDoses } from '../../hooks/useAsNeededDoses.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { entries as entriesApi, doses as dosesApi } from '../../services/api.js';
import { findCheckIn, ensureWellnessTopic } from '../../services/wellnessCheckIn.js';
import { WATER_GOAL } from '../molecules/WellnessPanel.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { logItemLabel, matchMedication, type LogItem, type MedOption } from '../../utils/chatLog.js';

/* The review under a /log reply in the In-App AI chat: each suggested entry
   with a tick (all ticked to start), then Save. Nothing is saved until Save is
   pressed: entries go through the ordinary encrypted save (/save), a medication
   ticks today's next dose (or logs an as-needed one), sleep goes on today's
   wellness check-in. Each line says how it went. */

const Card = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 4px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
`;

const Item = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  small { padding-left: 26px; font-size: 12px; color: var(--text-muted); }
  small[data-error] { color: var(--color-danger); }
`;

const Foot = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  span { font-size: 12px; color: var(--text-muted); }
`;

type Result = { ok: boolean; text: string };

/** What a /took line will do, worked out before Save so the review names the medication */
type TookPlan =
  | { kind: 'scheduled'; med: MedOption; dose: ScheduledDose | null }
  | { kind: 'asNeeded'; med: MedOption }
  | { kind: 'problem'; text: string };

const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export function ChatLogReview({ items, estimateNutrition }: { items: LogItem[]; estimateNutrition: boolean }) {
  const [picked, setPicked] = useState(() => new Set(items.map((_, i) => i)));
  const [results, setResults] = useState<Record<number, Result>>({});
  const [busy, setBusy] = useState(false);
  const saveCommand = useSaveCommand();
  const saveFields = useSaveFields();
  const { encryptNewPost } = useEncryption();
  const addDecryptedEntry = useEntriesStore(s => s.addDecryptedEntry);
  const needsDoses = items.some(i => i.kind === 'took');
  const today = useTodayDoses(needsDoses);
  const asNeeded = useAsNeededDoses();
  // Today's doses must be in before a /took can be matched to a medication
  const waiting = needsDoses && !today.loaded;

  const tookPlans = useMemo(() => {
    const plans = new Map<number, TookPlan>();
    if (waiting) return plans;
    const scheduledMeds = [...new Map(today.scheduled.map(x => [x.medicationPostId, { id: x.medicationPostId, title: x.medicationName }])).values()];
    const claimed = new Set<(typeof today.scheduled)[number]>();
    const asNeededMeds = asNeeded.meds.filter(m => !scheduledMeds.some(x => x.id === m.id)).map(m => ({ id: m.id, title: m.name }));
    items.forEach((item, i) => {
      if (item.kind !== 'took') return;
      const match = matchMedication(item.name, [...scheduledMeds, ...asNeededMeds]);
      if (match.kind === 'none') { plans.set(i, { kind: 'problem', text: `No medication called “${item.name}” on your list.` }); return; }
      if (match.kind === 'several') { plans.set(i, { kind: 'problem', text: `“${item.name}” could be ${match.titles.join(' or ')}. Tick it on the dashboard instead.` }); return; }
      const { med } = match;
      if (!scheduledMeds.some(x => x.id === med.id)) { plans.set(i, { kind: 'asNeeded', med }); return; }
      // Two lines for one medication take two doses: each the next one no earlier line has claimed
      const dose = today.scheduled.filter(x => x.medicationPostId === med.id && !today.isTaken(x) && !claimed.has(x))
        .sort((a, b) => a.time.localeCompare(b.time))[0] ?? null;
      if (dose) claimed.add(dose);
      plans.set(i, { kind: 'scheduled', med, dose });
    });
    return plans;
  }, [items, waiting, today.scheduled, today.isTaken, asNeeded.meds]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A line can be saved once it is picked, not yet saved, and (for /took) matched to one medication */
  const saveable = (i: number) => picked.has(i) && !results[i]?.ok && tookPlans.get(i)?.kind !== 'problem';
  const pending = useMemo(() => items.map((_, i) => i).filter(saveable), [items, picked, results, tookPlans]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = (item: LogItem, i: number) => {
    const plan = tookPlans.get(i);
    if (item.kind !== 'took' || !plan || plan.kind === 'problem') return logItemLabel(item);
    if (plan.kind === 'asNeeded') return `Took ${plan.med.title} (as needed)`;
    return plan.dose ? `Took ${plan.med.title} (${clock(plan.dose.time)} dose)` : `Took ${plan.med.title}`;
  };

  /** Under a line: how its save went, else why it can't be saved */
  const noteFor = (i: number): Result | undefined => {
    const plan = tookPlans.get(i);
    return results[i] ?? (plan?.kind === 'problem' ? { ok: false, text: plan.text } : undefined);
  };

  const took = async (plan: TookPlan | undefined): Promise<Result> => {
    if (!plan || plan.kind === 'problem') return { ok: false, text: plan?.text ?? 'That medication couldn’t be found.' };
    if (plan.kind === 'asNeeded') {
      await dosesApi.logAsNeeded({ medicationPostId: plan.med.id, date: toDateStr(new Date()) });
      window.dispatchEvent(new Event(DOSES_CHANGED));
      return { ok: true, text: `Logged a dose of ${plan.med.title}.` };
    }
    if (!plan.dose) return { ok: true, text: `Today’s ${plan.med.title} doses are already ticked.` };
    await today.setTaken(plan.dose, true);
    return { ok: true, text: `Ticked today’s ${plan.med.title} dose.` };
  };

  const slept = async (hours: number): Promise<Result> => {
    const day = toDateStr(new Date());
    const existing = findCheckIn(day);
    if (existing) {
      const cf = ((existing.metadata as Record<string, unknown>)._customFields as Record<string, unknown>) ?? {};
      return (await saveFields(existing, { ...cf, sleepHours: hours }))
        ? { ok: true, text: 'Saved on today’s check-in.' }
        : { ok: false, text: 'That didn’t save. Try again.' };
    }
    const topicId = await ensureWellnessTopic();
    const metadata: Record<string, unknown> = {
      _widgetType: 'wellness-checkin', _taxonomyId: topicId,
      _customFields: { date: day, sleepHours: hours, sleepQuality: 0, waterGlasses: 0, waterGoal: WATER_GOAL, periodToday: false, flowIntensity: '' },
    };
    const enc = await encryptNewPost('', metadata);
    const result = await entriesApi.create({
      id: enc.id, contentEncrypted: enc.contentEncrypted, contentIv: enc.contentIv,
      metadataEncrypted: enc.metadataEncrypted, metadataIv: enc.metadataIv, isEncrypted: true, taxonomyIds: [topicId],
    });
    const created = new Date(result.createdAt as string);
    addDecryptedEntry({ id: result.id as number, content: '', metadata, isEncrypted: true, createdAt: created, updatedAt: created });
    return { ok: true, text: 'Saved on today’s check-in.' };
  };

  const save = async () => {
    setBusy(true);
    for (const i of pending) {
      const item = items[i];
      let r: Result;
      try {
        if (item.kind === 'save') {
          const { estimated } = await saveCommand(item.topic, item.text, { estimateNutrition });
          r = { ok: true, text: `Saved to ${item.topic.name}${estimated ? ' with AI nutrient estimates' : ''}.` };
        } else if (item.kind === 'took') r = await took(tookPlans.get(i));
        else r = await slept(item.hours);
      } catch (err) {
        console.error('Log save failed:', err instanceof Error ? err.message : err);
        r = { ok: false, text: 'That didn’t save. Try again.' };
      }
      setResults(prev => ({ ...prev, [i]: r }));
    }
    setBusy(false);
  };

  const toggle = (i: number) => setPicked(prev => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  return (
    <Card role="group" aria-label="Suggested entries">
      {items.map((item, i) => {
        const note = noteFor(i);
        const blocked = tookPlans.get(i)?.kind === 'problem';
        return (
          <Item key={item.line}>
            <Checkbox label={label(item, i)} checked={picked.has(i) && !blocked}
              disabled={busy || results[i]?.ok || blocked} onChange={() => toggle(i)} />
            {note && <small data-error={note.ok ? undefined : ''}>{note.text}</small>}
          </Item>
        );
      })}
      <Foot>
        <span>Nothing is saved until you press Save.</span>
        <PillButton type="button" disabled={busy || waiting || pending.length === 0} onClick={() => void save()}>
          {busy ? 'Saving…' : waiting ? 'Checking doses…' : pending.length ? `Save ${pending.length}` : 'Saved'}
        </PillButton>
      </Foot>
    </Card>
  );
}
