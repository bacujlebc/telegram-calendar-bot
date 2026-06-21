import type { DB } from './index.js';
import type { EventRow } from '../types.js';

/**
 * `events` is the local snapshot of Google calendar events. Google is the
 * source of truth; we keep a short surrogate `id` (for callback_data / startapp,
 * since Google ids exceed Telegram's 64-byte cap) plus etag/status for fast
 * lists and optimistic edits.
 */

export type CreatePendingInput = {
  idempotencyKey: string;
  chatId: number;
  creatorTelegramId: number;
  title: string;
  startUtc: string;
  endUtc: string;
  tz: string;
  messageThreadId?: number | null;
  nowIso: string;
};

/** Write a `pending` row before calling Google. Returns the surrogate id. */
export function createPending(db: DB, input: CreatePendingInput): number {
  const info = db
    .prepare(
      `INSERT INTO events
         (idempotency_key, status, chat_id, creator_telegram_id, title, start_utc, end_utc, tz, message_thread_id, created_at)
       VALUES
         (@idempotencyKey, 'pending', @chatId, @creatorTelegramId, @title, @startUtc, @endUtc, @tz, @messageThreadId, @nowIso)`,
    )
    .run({ ...input, messageThreadId: input.messageThreadId ?? null });
  return Number(info.lastInsertRowid);
}

/** Flip a pending row to active once Google has confirmed the insert. */
export function activate(
  db: DB,
  surrogateId: number,
  googleEventId: string,
  etag: string,
): void {
  db.prepare(
    `UPDATE events
       SET status = 'active', google_event_id = ?, etag = ?
     WHERE id = ?`,
  ).run(googleEventId, etag, surrogateId);
}

export function getById(db: DB, surrogateId: number): EventRow | undefined {
  return db.prepare(`SELECT * FROM events WHERE id = ?`).get(surrogateId) as
    | EventRow
    | undefined;
}

/** Resolve a surrogate id scoped to its chat — prevents cross-chat reference. */
export function getBySurrogate(
  db: DB,
  chatId: number,
  surrogateId: number,
): EventRow | undefined {
  return db
    .prepare(`SELECT * FROM events WHERE id = ? AND chat_id = ?`)
    .get(surrogateId, chatId) as EventRow | undefined;
}

export function getByIdempotencyKey(db: DB, key: string): EventRow | undefined {
  return db.prepare(`SELECT * FROM events WHERE idempotency_key = ?`).get(key) as
    | EventRow
    | undefined;
}

export function getByGoogleId(db: DB, googleEventId: string): EventRow | undefined {
  return db
    .prepare(`SELECT * FROM events WHERE google_event_id = ?`)
    .get(googleEventId) as EventRow | undefined;
}

/** Upcoming active events for a chat (start >= nowIso), chronological. */
export function getUpcomingByChat(db: DB, chatId: number, nowIso: string): EventRow[] {
  return db
    .prepare(
      `SELECT * FROM events
        WHERE chat_id = ? AND status = 'active' AND start_utc >= ?
        ORDER BY start_utc ASC`,
    )
    .all(chatId, nowIso) as EventRow[];
}

/**
 * Upcoming active events in `chat` where `email` is among the snapshot
 * attendees (for /myevents). Case-insensitive email match.
 */
export function getUpcomingForAttendee(
  db: DB,
  chatId: number,
  email: string,
  nowIso: string,
): EventRow[] {
  return db
    .prepare(
      `SELECT e.* FROM events e
         JOIN event_attendees a ON a.event_id = e.id
        WHERE e.chat_id = ? AND e.status = 'active' AND e.start_utc >= ?
          AND lower(a.email) = lower(?)
        ORDER BY e.start_utc ASC`,
    )
    .all(chatId, nowIso, email) as EventRow[];
}

/** Active events starting within [fromUtc, toUtc). For the 1-hour nudge sweep. */
export function getActiveStartingBetween(
  db: DB,
  fromUtc: string,
  toUtc: string,
): EventRow[] {
  return db
    .prepare(
      `SELECT * FROM events
        WHERE status = 'active' AND start_utc >= ? AND start_utc < ?
        ORDER BY start_utc ASC`,
    )
    .all(fromUtc, toUtc) as EventRow[];
}

/** Pending rows older than `cutoffIso` — reconciled on boot. */
export function getStalePending(db: DB, cutoffIso: string): EventRow[] {
  return db
    .prepare(`SELECT * FROM events WHERE status = 'pending' AND created_at < ?`)
    .all(cutoffIso) as EventRow[];
}

export type UpdateFromGoogleInput = {
  surrogateId: number;
  title: string;
  startUtc: string;
  endUtc: string;
  tz: string;
  etag: string;
};

/** Apply an edit confirmed by Google (events.patch round-trip). */
export function updateFromGoogle(db: DB, input: UpdateFromGoogleInput): void {
  db.prepare(
    `UPDATE events
       SET title = @title, start_utc = @startUtc, end_utc = @endUtc, tz = @tz, etag = @etag
     WHERE id = @surrogateId`,
  ).run(input);
}

/** Refresh just the etag (e.g. after reload-and-retry on a stale precondition). */
export function setEtag(db: DB, surrogateId: number, etag: string): void {
  db.prepare(`UPDATE events SET etag = ? WHERE id = ?`).run(etag, surrogateId);
}

export function markCancelled(db: DB, surrogateId: number): void {
  db.prepare(`UPDATE events SET status = 'cancelled' WHERE id = ?`).run(surrogateId);
}

/** Hard-delete a row (cascades to attendees/outbox). Used on local prune. */
export function deleteEvent(db: DB, surrogateId: number): void {
  db.prepare(`DELETE FROM events WHERE id = ?`).run(surrogateId);
}
