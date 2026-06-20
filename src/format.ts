import type { DB } from './db/index.js';
import { getAttendees } from './db/attendees.js';
import { formatForDisplay } from './time.js';
import type { EventRow } from './types.js';

/** Escape user text for Telegram HTML parse mode. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** One event rendered as an HTML line for /myevents and /allevents. */
export function renderEventLine(db: DB, event: EventRow, tz: string): string {
  const count = getAttendees(db, event.id).length;
  const when = formatForDisplay(event.start_utc, tz);
  const players = count === 1 ? '1 player' : `${count} players`;
  return `🎾 <b>${escapeHtml(event.title)}</b>\n🗓 ${when} · ${players}`;
}

/** Build a `tg://user?id=` mention, falling back to a plain name. */
export function mention(userId: number | null, name: string): string {
  const safe = escapeHtml(name);
  return userId ? `<a href="tg://user?id=${userId}">${safe}</a>` : safe;
}
