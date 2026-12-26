import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { TopicIcon } from '../../molecules/IconPicker.js';
import { focusPosition } from '../EntryImageGallery.js';
import { useDecryptedImage } from '../../../hooks/useDecryptedImage.js';
import { useImagesReady } from '../../../hooks/useImagesReady.js';
import { useOpenInJournal } from '../../../hooks/useOpenInJournal.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { WidgetHead } from '../../../styles/widgetHead.js';
import { toDateStr } from '../../../utils/dateUtils.js';
import { fieldsOf } from '../../../utils/entryFields.js';
import { entryTitleText } from '../../../utils/entryTitle.js';
import { entryImageRef } from '../../../utils/media.js';
import { addDays } from '../../../utils/planner.js';
import { builtinEntryName } from '../../../utils/stripHtml.js';
import { CardFootRow, Muted, Row } from './cardParts.js';

/* Recent entries: the last five Journal entries (topic Journal, or none) —
   the title, its date muted on the right, opening it in the journal; a
   "View journal" link in the head */
/* A recent entry: its topic's icon in a thin outlined circle (no fill), "Meals · 10:24 AM" over its first line, and
   its photo (when it has one) at the right */
const RecentRow = styled(Row)`
  cursor: pointer;
  min-height: 68px;
  padding: 8px 0;
  & > .mark { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; border: 1px solid var(--border-card); background: none; color: var(--color-accent-soft); }
  & > .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  & > .text > small { font-size: 13px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  & > .text > .title { font-size: 15px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & > img { flex: none; width: 56px; height: 44px; border-radius: 8px; object-fit: cover; }
  &:hover > .text > .title { color: var(--color-accent-link); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/** An entry's own photo, small, at the row's right (the encrypted thumbnail, opened like a board card's) */
function RecentThumb({ image }: { image: NonNullable<ReturnType<typeof entryImageRef>> }) {
  const { url } = useDecryptedImage(image.key, image.iv, image.mimeType);
  return url ? <img src={url} alt="" style={{ objectPosition: focusPosition(image) }} /> : null;
}

const RECENT_SHOWN = 5;

/** "10:24 AM" today, "Yesterday", else "Dec 3" */
function recentWhen(at: Date, today: string): string {
  const day = toDateStr(at);
  if (day === today) return at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (day === addDays(today, -1)) return 'Yesterday';
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** The last five things written, whatever their topic (not the app's own records — the wellness
 *  check-in, saved chats, a meal row added by ticking a dose): the topic's icon, "Meals · 10:24 AM"
 *  over the entry's first line, and its photo when it has one */
export function RecentEntries() {
  const navigate = useNavigate();
  const openInJournal = useOpenInJournal();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const imagesReady = useImagesReady();
  const today = toDateStr(new Date());

  const recent = useMemo(() => {
    const topics = new Map(allTopics.map(t => [t.id, t]));
    // One pass keeping the newest five (never a sort of the whole journal on every save)
    const newest: { e: typeof entries[number]; at: number }[] = [];
    for (const e of entries) {
      const meta = (e.metadata as Record<string, unknown> | undefined) ?? {};
      // Not the app's own records: check-ins and saved chats, rows made by ticking a dose or a session
      if (meta._widgetType || meta._doseLink || meta._routineLink) continue;
      const at = new Date(e.createdAt).getTime();
      if (newest.length === RECENT_SHOWN && at <= newest[RECENT_SHOWN - 1].at) continue;
      newest.push({ e, at });
      newest.sort((a, b) => b.at - a.at);
      if (newest.length > RECENT_SHOWN) newest.pop();
    }
    return newest
      .map(({ e }) => {
        const meta = (e.metadata as Record<string, unknown> | undefined) ?? {};
        const topic = topics.get(meta._taxonomyId as number);
        return { e, topic: topic?.name ?? 'Journal', icon: topic?.icon ?? null, image: entryImageRef(meta) };
      });
  }, [entries, allTopics]);

  return (
    <section aria-label="Recent entries">
      <WidgetHead>
        <div className="title">
          <MaterialIcon $size={24} aria-hidden="true">sticky_note_2</MaterialIcon>
          <h2>Recent entries</h2>
        </div>
      </WidgetHead>
      {recent.length === 0 ? <Muted>Nothing written yet.</Muted> : recent.map(({ e, topic, icon, image }) => {
        const title = entryTitleText(e.content) || builtinEntryName(fieldsOf(e)) || 'Untitled';
        const open = () => openInJournal(e.id);
        return (
          <RecentRow key={e.id} role="button" tabIndex={0} onClick={open}
            onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } }}>
            <span className="mark"><TopicIcon name={icon} size={18} /></span>
            <span className="text">
              <small>{topic} · {recentWhen(new Date(e.createdAt), today)}</small>
              <span className="title">{title}</span>
            </span>
            {imagesReady && image && <RecentThumb image={image} />}
          </RecentRow>
        );
      })}
      <CardFootRow>
        <button type="button" onClick={() => navigate('/journal')}>View journal <Icon name="arrow-right" size={16} strokeWidth={1.8} /></button>
      </CardFootRow>
    </section>
  );
}
