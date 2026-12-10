import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { Checkbox } from '../atoms/core/Checkbox.jsx';
import { PillButton } from '../atoms/PillButton.js';
import { useSaveCommand } from '../../hooks/useSaveCommand.js';
import { useSaveFields } from '../../hooks/useSaveFields.js';
import { useTodayDoses, DOSES_CHANGED } from '../../hooks/useTodayDoses.js';
import { useAsNeededDoses } from '../../hooks/useAsNeededDoses.js';
import { useEncryption } from '../../contexts/EncryptionContext.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { entries as entriesApi, doses as dosesApi, topics as topicsApi } from '../../services/api.js';
import { matchPlanItem } from '../../utils/voiceCommand.js';
import { toDateStr } from '../../utils/dateUtils.js';
import { logItemLabel, type LogItem } from '../../utils/chatLog.js';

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
  const pending = useMemo(() => items.map((_, i) => i).filter(i => picked.has(i) && !results[i]?.ok), [items, picked, results]);

  const took = async (name: string): Promise<Result> => {
    const scheduledMeds = [...new Map(today.scheduled.map(x => [x.medicationPostId, { id: x.medicationPostId, title: x.medicationName }])).values()];
    const extra = asNeeded.meds.filter(m => !scheduledMeds.some(x => x.id === m.id)).map(m => ({ id: m.id, title: m.name }));
    const med = matchPlanItem(name, [...scheduledMeds, ...extra]);
    if (!med) return { ok: false, text: `No medication called “${name}” on your list.` };
    if (scheduledMeds.some(x => x.id === med.id)) {
      const next = today.scheduled.filter(x => x.medicationPostId === med.id && !today.isTaken(x)).sort((a, b) => a.time.localeCompare(b.time))[0];
      if (!next) return { ok: true, text: `Today’s ${med.title} doses are already ticked.` };
      await today.setTaken(next, true);
      return { ok: true, text: `Ticked today’s ${med.title} dose.` };
    }
    await dosesApi.logAsNeeded({ medicationPostId: med.id, date: toDateStr(new Date()) });
    window.dispatchEvent(new Event(DOSES_CHANGED));
    return { ok: true, text: `Logged a dose of ${med.title}.` };
  };

  const slept = async (hours: number): Promise<Result> => {
    const day = toDateStr(new Date());
    const store = useEntriesStore.getState();
    const existing = store.decryptedEntries.find(e => {
      const meta = e.metadata as Record<string, unknown> | undefined;
      return meta?._widgetType === 'wellness-checkin' && (meta._customFields as Record<string, unknown> | undefined)?.date === day;
    });
    if (existing) {
      const cf = ((existing.metadata as Record<string, unknown>)._customFields as Record<string, unknown>) ?? {};
      return (await saveFields(existing, { ...cf, sleepHours: hours }))
        ? { ok: true, text: 'Saved on today’s check-in.' }
        : { ok: false, text: 'That didn’t save. Try again.' };
    }
    let topicId = store.allTopics.find(t => t.name.toLowerCase() === 'wellness')?.id;
    if (!topicId) {
      const created = await topicsApi.create({ name: 'Wellness', icon: 'heart' });
      store.setTopics([...useEntriesStore.getState().allTopics, created]);
      topicId = created.id;
    }
    const metadata: Record<string, unknown> = {
      _widgetType: 'wellness-checkin', _taxonomyId: topicId,
      _customFields: { date: day, sleepHours: hours, sleepQuality: 0, waterGlasses: 0, waterGoal: 8, periodToday: false, flowIntensity: '' },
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
        } else if (item.kind === 'took') r = await took(item.name);
        else r = await slept(item.hours);
      } catch (err) {
        console.error('Log save failed:', err);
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
      {items.map((item, i) => (
        <Item key={item.line}>
          <Checkbox label={logItemLabel(item)} checked={picked.has(i)} disabled={busy || results[i]?.ok}
            onChange={() => toggle(i)} />
          {results[i] && <small data-error={results[i].ok ? undefined : ''}>{results[i].text}</small>}
        </Item>
      ))}
      <Foot>
        <span>Nothing is saved until you press Save.</span>
        <PillButton type="button" disabled={busy || pending.length === 0} onClick={() => void save()}>
          {busy ? 'Saving…' : pending.length ? `Save ${pending.length}` : 'Saved'}
        </PillButton>
      </Foot>
    </Card>
  );
}
