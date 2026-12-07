import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import styled from 'styled-components';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { StarRating } from './StarRating.js';
import { ProgressSlider } from './ProgressSlider.js';
import { glassCard, glassControl } from '../../styles/wallpaper.js';
import {
  SHELVES, mediaSubtitle, mediaTypeInfo, shelfLabel, progressLabel, showsProgress,
  type MediaShelf, type MediaType,
} from '../../utils/media.js';

/* The media journal's poster card, shared by the owner's shelf (interactive:
   re-rate, change the Shelf status and the progress in place, open the entry)
   and the public page (readOnly: nothing to press). The cover fills the card;
   with none, the title is written on the tile. `corner` sits over the cover's
   top-right (the public-shelf bookmark). Props only. */

export interface PosterItem {
  title: string;
  type: MediaType;
  creator: string;
  album?: string;
  season?: string;
  year: string;
  rating: number;
  shelf: MediaShelf;
  progress?: number;
}

/* A poster grid: five across on desktop, fewer as the screen narrows */
export const PosterGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 24px;
  margin-top: 40px;
  @media (max-width: 1100px) { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 20px; }
  @media (max-width: 860px) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  @media (max-width: 560px) { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
`;

/* A shelf card: a lifted panel holding the cover, the stars and the shelf */
const Card = styled.article`
  position: relative;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg);
  background: var(--bg-panel);
  ${glassCard}
  /* Light: the cards' darker edge, like the dashboard widgets */
  html[data-theme='light'] & { border-color: var(--edge-card); box-shadow: var(--shadow-soft); }
`;

/* The cover fills the card's width, 2:3; with none, the title is written on the
   tile — a dark slate "book cover" in both themes, its words in white */
const coverLook = `
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  aspect-ratio: 2 / 3;
  padding: 14px 12px;
  border: 1px solid var(--border-card);
  border-radius: 8px;
  overflow: hidden;
  background: #2c2e37;
  color: rgba(255, 255, 255, 0.6);
  text-align: center;
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
  /* Square art (music): the whole cover, centred, over a soft blurred copy of itself so the 2:3
     frame stays full — never cropped to a strip of the middle */
  &[data-square] img { object-fit: contain; }
  & > .backdrop { position: absolute; inset: -12px; background-size: cover; background-position: center; filter: blur(16px) brightness(0.55); transform: scale(1.1); }
`;

const CoverBtn = styled.button`
  ${coverLook}
  cursor: pointer;
  &:hover { border-color: var(--control-border); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const CoverStill = styled.div`
  ${coverLook}
`;

/* The public page, when the item has a link: the cover opens it in a new tab */
const CoverLink = styled.a`
  ${coverLook}
  cursor: pointer;
  text-decoration: none;
  &:hover { border-color: var(--control-border); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The title on a cover-less tile */
const TileTitle = styled.span`
  font-family: var(--font-display);
  font-size: clamp(15px, 1.6cqi, 19px);
  font-weight: 300;
  line-height: 1.25;
  color: #ffffff;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
`;

const TileSub = styled.span`
  font-family: var(--font-sans);
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
`;

/* Whatever sits over the cover's top-right corner (the public-shelf bookmark) */
const Corner = styled.div`
  position: absolute;
  top: 18px;
  right: 18px;
  z-index: 1;
`;

/* How far through it: the rule under the cover, dragged to update; the figure on its right */
const ProgressRow = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 2px 2px 0;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
`;

/* Stars over the shelf pill, centred under the cover, with air around them */
const Foot = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  padding: 8px 0 6px;
`;

/* The Shelf status as a small outlined pill: "Reading ⌄", the select invisible over it */
const ShelfPill = styled.label<{ $set: boolean }>`
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  max-width: 100%;
  padding: 0 8px 0 10px;
  border: 1px solid ${({ $set }) => ($set ? 'var(--color-accent-line)' : 'var(--border-pill, var(--border-card))')};
  border-radius: 999px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: ${({ $set }) => ($set ? 'var(--color-accent-soft)' : 'var(--text-soft)')};
  cursor: pointer;
  &:hover { border-color: ${({ $set }) => ($set ? 'var(--color-accent-line)' : 'var(--control-border)')}; }
  &:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > span:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & > span:last-of-type { display: inline-flex; }
  select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
  option { color: var(--text-primary); background: var(--bg-surface); }
  ${glassControl}
`;

/* The Shelf status as a plain word on the public page */
const ShelfWord = styled.span`
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-muted);
`;

function CardProgress({ item, onProgress }: { item: PosterItem; onProgress: (p: number) => void }) {
  // The rule follows the drag at once; the entry is saved when the drag (or key press) ends
  const value = item.progress ?? 0;
  const [shown, setShown] = useState(value);
  useEffect(() => { setShown(value); }, [value]);
  return (
    <ProgressRow>
      <ProgressSlider value={shown} onChange={setShown} onCommit={p => { if (p !== value) onProgress(p); }}
        label={`Progress for ${item.title}`} valueText={progressLabel(shown, item.type)} />
      <span>{progressLabel(shown, item.type)}</span>
    </ProgressRow>
  );
}

interface MediaPosterCardProps {
  item: PosterItem;
  /** The cover to draw (an object URL or a data URL); none = the title on the tile */
  coverSrc?: string | null;
  coverStyle?: CSSProperties;
  /** The public page: nothing to press, the Shelf status as a word, no progress */
  readOnly?: boolean;
  /** readOnly only: the item's own page (Goodreads, Rotten Tomatoes…), opened in a new tab from the cover */
  href?: string;
  onOpen?: () => void;
  onRate?: (rating: number) => void;
  onShelve?: (shelf: MediaShelf) => void;
  onProgress?: (progress: number) => void;
  /** Sits over the cover's top-right corner */
  corner?: ReactNode;
}

export function MediaPosterCard({ item, coverSrc, coverStyle, readOnly = false, href, onOpen, onRate, onShelve, onProgress, corner }: MediaPosterCardProps) {
  const sub = mediaSubtitle({ ...item, album: item.album ?? '', season: item.season ?? '' });
  const tip = sub ? `${item.title} · ${sub}` : item.title;
  // Music covers are square: shown whole over a blurred copy of themselves (data-square on the frame)
  const square = !!coverSrc && item.type === 'music';
  const inside = coverSrc ? (
    square
      ? <><i className="backdrop" aria-hidden="true" style={{ backgroundImage: `url("${coverSrc}")` }} /><img src={coverSrc} alt="" /></>
      : <img src={coverSrc} alt="" style={coverStyle} />
  ) : (
    <>
      <MaterialIcon $size={28} aria-hidden="true">{mediaTypeInfo(item.type).glyph}</MaterialIcon>
      <TileTitle>{item.title}</TileTitle>
      {sub && <TileSub>{sub}</TileSub>}
    </>
  );
  return (
    <Card>
      {readOnly && href
        ? <CoverLink data-square={square ? '' : undefined} href={href} target="_blank" rel="noopener noreferrer" aria-label={`${tip} (opens in a new tab)`} title={tip}>{inside}</CoverLink>
        : readOnly
        ? <CoverStill data-square={square ? '' : undefined} role="img" aria-label={tip} title={tip}>{inside}</CoverStill>
        : <CoverBtn data-square={square ? '' : undefined} type="button" onClick={onOpen} aria-label={`Open ${item.title}`} title={tip}>{inside}</CoverBtn>}
      {corner && <Corner>{corner}</Corner>}
      {!readOnly && onProgress && showsProgress({ shelf: item.shelf, progress: item.progress ?? 0 }) && (
        <CardProgress item={item} onProgress={onProgress} />
      )}
      <Foot>
        <StarRating value={item.rating} onChange={readOnly ? undefined : onRate} readOnly={readOnly} size={18} label={readOnly ? `${item.title} rating` : `Rating for ${item.title}`} />
        {readOnly ? (
          item.shelf ? <ShelfWord>{shelfLabel(item.shelf, item.type)}</ShelfWord> : null
        ) : (
          <ShelfPill $set={!!item.shelf}>
            <span>{shelfLabel(item.shelf, item.type)}</span>
            <span aria-hidden="true"><Icon name="chevron-down" size={13} strokeWidth={2} /></span>
            <select aria-label={`Shelf for ${item.title}`} value={item.shelf} onChange={e => onShelve?.(e.target.value as MediaShelf)}>
              <option value="">No shelf</option>
              {SHELVES.map(s => <option key={s.value} value={s.value}>{shelfLabel(s.value, item.type)}</option>)}
            </select>
          </ShelfPill>
        )}
      </Foot>
    </Card>
  );
}
