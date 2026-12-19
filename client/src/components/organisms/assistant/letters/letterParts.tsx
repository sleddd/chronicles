import styled from 'styled-components';
import type { AiLetter, LetterWriter } from '@chronicles/shared';
import type { Stored } from '@chronicles/sam';
import { wallpaperById, wallpaperSrc, wallpaperThumb } from '../../../../utils/wallpapers.js';
import { writerName } from '../../../../utils/letterWriters.js';
import { MaterialIcon } from '../../../atoms/MaterialIcon.js';

/* Pieces the Letters tab's three panes share: who a letter is from, a writer's picture (only ever
   one of Chronicles' own wallpapers, looked up by id — never an address kept in a letter, so
   nothing loads from elsewhere), when a letter came, and the favourite heart. */

export type StoredLetter = Stored<AiLetter>;

/** When it was written: a moved letter keeps its own day (writtenAt); the row's createdAt is when it moved. */
export const writtenOn = (letter: StoredLetter): string => letter.value.writtenAt ?? letter.createdAt;

/** Newest first. */
export const newestFirst = (letters: StoredLetter[]): StoredLetter[] =>
  [...letters].sort((first, second) => writtenOn(second).localeCompare(writtenOn(first)));

/** Who wrote it: the writer it names, else (a deleted writer) the character it was written as, else the assistant. */
export function letterFrom(letter: AiLetter, writers: LetterWriter[], assistantName: string): { name: string; writer?: LetterWriter } {
  const writer = letter.writerId ? writers.find(w => w.id === letter.writerId) : undefined;
  if (writer) return { name: writerName(writer, assistantName), writer };
  if (letter.writerId && letter.character?.trim()) return { name: letter.character.trim() };
  return { name: assistantName };
}

/** The picture shown with a letter: its writer's, else the one it came with (a known wallpaper only). */
export const letterPicture = (letter: AiLetter, writer: LetterWriter | undefined): string | undefined =>
  wallpaperById(writer?.wallpaper)?.id ?? wallpaperById(letter.wallpaper)?.id;

/** "Dec 8", or with the year when it isn't this one; with the time for the reader. */
export function letterDay(iso: string, withTime = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  return withTime ? `${day}, ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : day;
}

const PictureBox = styled.span<{ $size?: number }>`
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  width: ${({ $size }) => ($size ? `${$size}px` : '100%')};
  height: ${({ $size }) => ($size ? `${$size}px` : '100%')};
  border-radius: var(--r-lg, 6px);
  overflow: hidden;
  background: var(--bg-tile);
  color: var(--text-muted);
  font-family: var(--font-display);
  font-weight: 300;
  font-size: ${({ $size }) => Math.round(($size ?? 48) * 0.42)}px;
  & > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
`;

/** A writer's picture: their wallpaper, or (none chosen) their initial on a tile. */
export function WriterPicture({ wallpaper, name, size, large }: { wallpaper?: string; name: string; size?: number; large?: boolean }) {
  const known = wallpaperById(wallpaper);
  return (
    <PictureBox $size={size} aria-hidden="true">
      {/* The initial on the small pictures only: across a header it would float in the middle */}
      {!large && (name.trim()[0] ?? '').toUpperCase()}
      {known && <img src={large ? wallpaperSrc(known.id) : wallpaperThumb(known.id)} alt="" loading="lazy" />}
    </PictureBox>
  );
}

const Heart = styled.button<{ $on: boolean }>`
  flex: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: ${({ $on }) => ($on ? 'var(--color-accent-soft)' : 'var(--text-muted)')};
  cursor: pointer;
  & > span { font-variation-settings: 'FILL' ${({ $on }) => ($on ? 1 : 0)}, 'wght' 300, 'GRAD' 0, 'opsz' 24; }
  &:hover { color: ${({ $on }) => ($on ? 'var(--color-accent-soft)' : 'var(--text-primary)')}; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/** The favourite heart: filled in the accent when it's a favourite. */
export function FavoriteHeart({ on, onToggle, size = 20, title }: { on: boolean; onToggle: () => void; size?: number; title?: string }) {
  const label = on ? 'Remove from favourites' : 'Favourite';
  return (
    <Heart type="button" $on={on} aria-pressed={on} aria-label={title ? `${label}: ${title}` : label} title={label} onClick={onToggle}>
      <MaterialIcon $size={size} aria-hidden="true">favorite</MaterialIcon>
    </Heart>
  );
}

/* A small heading inside a pane, in the thin display face */
export const PaneTitle = styled.h3`
  margin: 0;
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 300;
  line-height: 1.2;
  color: var(--text-primary);
  overflow-wrap: anywhere;
`;
