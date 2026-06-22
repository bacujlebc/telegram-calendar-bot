import type { DB } from './db/index.js';
import { getParticipants } from './db/participants.js';
import { getMember } from './db/members.js';
import { getConfig } from './config.js';
import { formatWhenRu } from './time.js';
import type { EventRow, ParticipantRow } from './types.js';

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
  const count = getParticipants(db, event.id).length;
  const when = formatWhenRu(event.start_utc, event.end_utc, tz);
  return `🎾 <b>${escapeHtml(event.title)}</b>\n📅 ${when} · ${pluralPlayers(count)}`;
}

/** Build a `tg://user?id=` mention, falling back to a plain name. */
export function mention(userId: number | null, name: string): string {
  const safe = escapeHtml(name);
  return userId ? `<a href="tg://user?id=${userId}">${safe}</a>` : safe;
}

/** Display name for a participant: registered name → join snapshot → @username. */
export function participantDisplayName(db: DB, chatId: number, p: ParticipantRow): string {
  const member = getMember(db, chatId, p.telegram_user_id);
  const memberFull = member ? [member.first_name, member.last_name].filter(Boolean).join(' ').trim() : '';
  if (memberFull) return memberFull;

  const snapFull = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
  if (snapFull) return snapFull;

  if (p.username) return `@${p.username}`;
  if (member?.telegram_username) return `@${member.telegram_username}`;
  return 'Игрок';
}

/** Status line under the roster, reflecting the gathering → active lifecycle. */
function rosterStatusLine(status: EventRow['status'], count: number, min: number): string {
  if (status === 'active') return '✅ Игра создана в календаре';
  if (count >= min) return '✅ Можно создавать игру';
  return `⏳ Нужно ещё ${min - count}`;
}

/**
 * The single live roster card posted in the chat. Filled slots show the player;
 * empty slots up to MIN_PLAYERS show "⏳ Свободно" so it's obvious how many are needed.
 */
export function renderRoster(db: DB, event: EventRow): string {
  const min = getConfig().MIN_PLAYERS;
  const tz = getConfig().TEAM_TIMEZONE;
  const participants = getParticipants(db, event.id);
  const when = formatWhenRu(event.start_utc, event.end_utc, tz);

  // ✉️ marks participants who registered an email — i.e. who will actually get
  // a Google Calendar invite. The marker (and its legend) only appear when at
  // least one player is registered, so an all-unregistered roster stays clean.
  const filled = participants.map((p, i) => {
    const hasEmail = !!getMember(db, event.chat_id, p.telegram_user_id)?.email;
    const name = mention(p.telegram_user_id, participantDisplayName(db, event.chat_id, p));

    return { line: `${i + 1}. ✅ ${name}${hasEmail ? ' ✉️' : ''}`, hasEmail };
  });
  const anyRegistered = filled.some((f) => f.hasEmail);

  const emptyCount = Math.max(0, min - participants.length);
  const empty = Array.from({ length: emptyCount }, (_, i) => `${participants.length + i + 1}. ⏳ Свободно`);

  return [
    `🎾 <b>${escapeHtml(event.title)}</b>`,
    `📅 ${when}`,
    `👥 Состав: ${participants.length}/${min}+`,
    '',
    ...filled.map((f) => f.line),
    ...empty,
    '',
    rosterStatusLine(event.status, participants.length, min),
    ...(anyRegistered ? ['✉️ — получит инвайт в календарь'] : []),
  ].join('\n');
}
