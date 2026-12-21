/**
 * Dates and times in the person's local time (the runtime's time zone: the device's in a browser
 * or JavaScriptCore). Formatted by hand, so every runtime writes them the same way.
 */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** yyyy-MM-dd, local. */
export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** "9:40 PM". */
export function clockTime(date: Date): string {
  const hours = date.getHours();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${twoDigits(date.getMinutes())} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** "Saturday, October 31, 2026 at 9:40 PM" (Smith's TimeNote format, from Oread). */
export function longDateTime(date: Date): string {
  return `${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} at ${clockTime(date)}`;
}

/** "Saturday, December 19, 10:00 AM" (HenryPrompt.timeLine's "EEEE, MMMM d, h:mm a"). */
export function letterClock(date: Date): string {
  return `${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${clockTime(date)}`;
}

/**
 * When a message was sent, as it heads the message in what the model reads (theirs and the replies):
 * "[Saturday, December 19, 10:00 AM] " (the owner, 21 December 2026: so Sam knows when each thing was said).
 */
export function sentAt(date: Date): string {
  return `[${letterClock(date)}] `;
}

/** "Wednesday 9 December 2026" (WrapUp's long date). */
export function longDate(date: Date): string {
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** Whole local days from `then` to `now` (0 = the same day). */
export function daysBetween(then: Date, now: Date): number {
  const startOfThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((startOfNow - startOfThen) / MILLISECONDS_PER_DAY);
}

/** When something was, counted from now: "earlier today at 9:40 AM", "yesterday at 9:40 PM", "3 days ago (Monday, December 14)". */
export function describeWhen(then: Date, now: Date): string {
  const days = daysBetween(then, now);
  if (days <= 0) return `earlier today at ${clockTime(then)}`;
  if (days === 1) return `yesterday at ${clockTime(then)}`;
  return `${days} days ago (${WEEKDAYS[then.getDay()]}, ${MONTHS[then.getMonth()]} ${then.getDate()})`;
}

/**
 * When a conversation last happened: when it ended, if it did (a moved conversation's turns were
 * stamped by the server on the day they moved, so its end is the true time), else its last turn,
 * else when it started.
 */
export function conversationTime(row: { endedAt?: string | null; lastTurnAt: string | null; startedAt: string }): string {
  return row.endedAt ?? row.lastTurnAt ?? row.startedAt;
}
