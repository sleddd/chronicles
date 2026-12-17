/**
 * The people's names kept from AI (utils/piiRedact.ts finds the rest by pattern):
 * the account's own (username, display name, the email's name part), the
 * names listed in Settings → In-App AI → Names to keep from AI, and every
 * meeting's attendees. Read fresh for each request; nothing here is stored.
 */
import type { AiConfig } from './aiAssistant.js';
import { useUIStore } from '../stores/uiStore.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { namesFromList } from '../utils/piiRedact.js';

export const MAX_PRIVATE_NAMES = 4000;

let account: { email: string; username: string } | null = null;

/** Who is signed in (AuthContext), or null once signed out */
export function setPiiAccount(next: { email: string; username: string } | null): void {
  account = next;
}

/** Attendees per entry, worked out again only when the journal changes */
let attendeeCache: { entries: unknown; names: string[] } | null = null;

function attendeeNames(): string[] {
  const entries = useEntriesStore.getState().decryptedEntries;
  if (attendeeCache?.entries === entries) return attendeeCache.names;
  const names = new Set<string>();
  for (const e of entries) {
    const cf = (e.metadata as Record<string, unknown> | undefined)?._customFields as Record<string, unknown> | undefined;
    const attendees = cf?.attendees;
    if (typeof attendees === 'string' && attendees.trim()) {
      for (const n of namesFromList(attendees)) names.add(n);
    }
  }
  attendeeCache = { entries, names: [...names] };
  return attendeeCache.names;
}

export function piiNames(cfg: Pick<AiConfig, 'privateNames'>): string[] {
  const names: string[] = [];
  const display = useUIStore.getState().displayName.trim();
  if (display) names.push(display);
  if (account) {
    if (account.username.trim().length >= 3) names.push(account.username.trim());
    const local = account.email.split('@')[0] ?? '';
    if (local.length >= 4) names.push(local);
  }
  for (const line of (cfg.privateNames ?? '').split(/\n|,/)) {
    const name = line.trim();
    if (name) names.push(name);
  }
  names.push(...attendeeNames());
  return names;
}
