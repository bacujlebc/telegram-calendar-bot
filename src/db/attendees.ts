import type { DB } from './index.js';
import type { AttendeeRow, ResponseStatus } from '../types.js';

/**
 * Snapshot of each event's attendees, reconciled from Google. Drives /myevents
 * (match by email) and reminder mentions (resolve to telegram_user_id).
 */

export type AttendeeSnapshot = {
  email: string;
  telegramUserId: number | null;
  responseStatus: ResponseStatus | null;
};

/**
 * Replace the full attendee set for an event in one transaction. We always
 * snapshot the authoritative Google list, so a wholesale replace keeps the
 * snapshot exact (no stale rows after someone is removed).
 */
export function replaceAttendees(
  db: DB,
  eventId: number,
  attendees: AttendeeSnapshot[],
): void {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM event_attendees WHERE event_id = ?`).run(eventId);
    const insert = db.prepare(
      `INSERT INTO event_attendees (event_id, email, telegram_user_id, response_status)
       VALUES (?, ?, ?, ?)`,
    );
    for (const a of attendees) {
      insert.run(eventId, a.email, a.telegramUserId, a.responseStatus);
    }
  });
  tx();
}

export function getAttendees(db: DB, eventId: number): AttendeeRow[] {
  return db
    .prepare(`SELECT * FROM event_attendees WHERE event_id = ? ORDER BY email`)
    .all(eventId) as AttendeeRow[];
}

/** Attendees that map to a known telegram user — for @-mentions in reminders. */
export function getMentionableAttendees(db: DB, eventId: number): AttendeeRow[] {
  return db
    .prepare(
      `SELECT * FROM event_attendees
        WHERE event_id = ? AND telegram_user_id IS NOT NULL
        ORDER BY email`,
    )
    .all(eventId) as AttendeeRow[];
}
