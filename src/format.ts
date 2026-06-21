import type { DB } from './db/index.js';
import { getAttendees } from './db/attendees.js';
import { getMember } from './db/members.js';
import { formatWhenRu } from './time.js';
import type { EventRow } from './types.js';

/** Escape user text for Telegram HTML parse mode. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Russian plural for the player count: 1 игрок, 2–4 игрока, 5+ игроков. */
export function pluralPlayers(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  let word: string;
  if (mod100 >= 11 && mod100 <= 14) word = 'игроков';
  else if (mod10 === 1) word = 'игрок';
  else if (mod10 >= 2 && mod10 <= 4) word = 'игрока';
  else word = 'игроков';
  return `${n} ${word}`;
}

/** One event rendered as an HTML line for /myevents and /allevents. */
export function renderEventLine(db: DB, event: EventRow, tz: string): string {
  const count = getAttendees(db, event.id).length;
  const when = formatWhenRu(event.start_utc, event.end_utc, tz);
  return `🎾 <b>${escapeHtml(event.title)}</b>\n📅 ${when} · ${pluralPlayers(count)}`;
}

/** Build a `tg://user?id=` mention, falling back to a plain name. */
export function mention(userId: number | null, name: string): string {
  const safe = escapeHtml(name);
  return userId ? `<a href="tg://user?id=${userId}">${safe}</a>` : safe;
}

/** Display name for an attendee: "Имя Фамилия" → @username → email. */
function attendeeName(db: DB, chatId: number, telegramUserId: number | null, email: string): string {
  const member = telegramUserId ? getMember(db, chatId, telegramUserId) : undefined;
  if (member) {
    const full = [member.first_name, member.last_name].filter(Boolean).join(' ').trim();
    if (full) return full;
    if (member.telegram_username) return `@${member.telegram_username}`;
  }
  return email;
}

/** Numbered, clickable player list for an event: "Игроки:\n1. Имя\n2. …". */
export function renderPlayers(db: DB, event: EventRow): string {
  const attendees = getAttendees(db, event.id);
  if (attendees.length === 0) return 'Игроки: —';
  const lines = attendees.map((a, i) => {
    const name = attendeeName(db, event.chat_id, a.telegram_user_id, a.email);
    return `${i + 1}. ${mention(a.telegram_user_id, name)}`;
  });
  return `Игроки:\n${lines.join('\n')}`;
}
