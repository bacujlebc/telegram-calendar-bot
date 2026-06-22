import type { DB } from './index.js';
import type { EventRow, ParticipantRow, ParticipantIdentity } from '../types.js';

/**
 * `event_participants` is the source of truth for who is playing — Telegram users
 * who tapped "Записаться". It is independent of Google (which only learns about
 * registered players' emails when the game is promoted to the calendar). Display
 * names are snapshotted at join time so the roster renders even for users who
 * never ran /register.
 */

/** Add a participant (idempotent — re-joining refreshes the name snapshot). */
export function addParticipant(db: DB, eventId: number, who: ParticipantIdentity, joinedAt: string): void {
  db.prepare(
    `INSERT INTO event_participants (event_id, telegram_user_id, first_name, last_name, username, joined_at)
     VALUES (@eventId, @telegramUserId, @firstName, @lastName, @username, @joinedAt)
     ON CONFLICT(event_id, telegram_user_id) DO UPDATE SET
       first_name = excluded.first_name,
       last_name = excluded.last_name,
       username = excluded.username`,
  ).run({
    eventId,
    telegramUserId: who.id,
    firstName: who.firstName ?? null,
    lastName: who.lastName ?? null,
    username: who.username ?? null,
    joinedAt,
  });
}

export function removeParticipant(db: DB, eventId: number, telegramUserId: number): void {
  db.prepare(
    `DELETE FROM event_participants WHERE event_id = ? AND telegram_user_id = ?`,
  ).run(eventId, telegramUserId);
}

/** Roster in join order (oldest first), for stable slot numbering. */
export function getParticipants(db: DB, eventId: number): ParticipantRow[] {
  return db
    .prepare(
      `SELECT * FROM event_participants WHERE event_id = ? ORDER BY joined_at ASC, telegram_user_id ASC`,
    )
    .all(eventId) as ParticipantRow[];
}

export function countParticipants(db: DB, eventId: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM event_participants WHERE event_id = ?`)
    .get(eventId) as { n: number };
  return row.n;
}

export function isParticipant(db: DB, eventId: number, telegramUserId: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM event_participants WHERE event_id = ? AND telegram_user_id = ?`,
    )
    .get(eventId, telegramUserId);
  return !!row;
}

/**
 * Upcoming active events in `chat` where `userId` is a participant — for /myevents.
 */
export function getUpcomingForParticipant(
  db: DB,
  chatId: number,
  userId: number,
  nowIso: string,
): EventRow[] {
  return db
    .prepare(
      `SELECT e.* FROM events e
         JOIN event_participants p ON p.event_id = e.id
        WHERE e.chat_id = ? AND e.status = 'active' AND e.start_utc >= ?
          AND p.telegram_user_id = ?
        ORDER BY e.start_utc ASC`,
    )
    .all(chatId, nowIso, userId) as EventRow[];
}
