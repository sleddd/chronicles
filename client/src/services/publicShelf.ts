/*
 * The public shelf — pure helpers. What the owner's browser publishes is built
 * here from the media items flagged `onPublicShelf`: only the fields the public
 * page shows (title, maker, year, type, rating, the Shelf status, a found
 * catalogue cover and the item's link — Goodreads, Rotten Tomatoes…), never notes, progress, genre, album / season, the entry id
 * or the entry's own photo. `pageOf` is the one paging rule shared by the
 * owner's grid and the public page.
 */

import { PUBLIC_SHELF_COVER_MAX, PUBLIC_SHELF_LINK_MAX, PUBLIC_SHELF_ITEMS_MAX, PUBLIC_SHELF_PAGE_SIZE, type PublicShelfItem } from '@shared/validation/schemas';
import { clampRating, mediaLinkUrl, type MediaItem } from '../utils/media.js';
import { publicWebOrigin } from './publicOrigin.js';

/** The custom field a media entry carries while it's on the public shelf (never the journal's `_isFavorite`) */
export const ON_PUBLIC_SHELF = 'onPublicShelf';

export function isOnPublicShelf(item: Pick<MediaItem, 'fields'>): boolean {
  return item.fields[ON_PUBLIC_SHELF] === true;
}

const JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

/** A found cover the public page may carry: a JPEG data URL under the cap (an entry's own photo never is) */
export function publishableCover(cover: string | undefined): string | undefined {
  return cover && cover.length <= PUBLIC_SHELF_COVER_MAX && JPEG_DATA_URL.test(cover) ? cover : undefined;
}

/** An item's link the public page may open: http(s) only, under the cap */
export function publishableLink(link: unknown): string | undefined {
  const url = typeof link === 'string' ? mediaLinkUrl(link) : null;
  return url && url.length <= PUBLIC_SHELF_LINK_MAX ? url : undefined;
}

/** Shown text as one line: the server refuses control characters (a pasted line break or tab becomes a space) */
export const shelfText = (text: string, max: number): string => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/** The flagged items as what the public page shows, in the shelf's order */
export function buildPublicShelfItems(items: MediaItem[]): PublicShelfItem[] {
  const out: PublicShelfItem[] = [];
  for (const item of items) {
    if (!isOnPublicShelf(item)) continue;
    const cover = publishableCover(item.cover);
    const link = publishableLink(item.fields.link);
    out.push({
      title: shelfText(item.title, 200) || 'Untitled',
      creator: shelfText(item.creator, 200),
      year: shelfText(item.year, 12),
      type: item.type,
      rating: clampRating(item.rating),
      shelf: item.shelf,
      ...(cover ? { cover } : {}),
      ...(link ? { link } : {}),
    });
    if (out.length >= PUBLIC_SHELF_ITEMS_MAX) break;
  }
  return out;
}

export function publicShelfUrl(token: string, origin = publicWebOrigin()): string {
  return `${origin}/public-shelf/${token}`;
}

export interface Paged<T> {
  items: T[];
  page: number;
  pages: number;
  total: number;
}

/** One page of a list (1-based; a page past the end is the last one; no items = one empty page) */
export function pageOf<T>(items: T[], page: number, size = PUBLIC_SHELF_PAGE_SIZE): Paged<T> {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  const start = (current - 1) * size;
  return { items: items.slice(start, start + size), page: current, pages, total };
}
