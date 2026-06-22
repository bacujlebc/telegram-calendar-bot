import type { DB } from './index.js';
import type { EventRow } from '../types.js';

/**
 * `events` is the local snapshot of Google calendar events. Google is the
 * source of truth; we keep a short surrogate `id` (for callback_data / startapp,
 * since Google ids exceed Telegram's 64-byte cap) plus etag/status for fast
 * lists and optimistic edits.
 */

export type CreateEventInput = {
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

function insertEvent(db: DB, status: 'gathering' | 'pending', input: CreateEventInput): number {
  const info = db
    .prepare(
      `INSERT INTO events
         (idempotency_key, status, chat_id, creator_telegram_id, title, start_utc, end_utc, tz, message_thread_id, created_at)
       VALUES
         (@idempotencyKey, @status, @chatId, @creatorTelegramId, @title, @startUtc, @endUtc, @tz, @messageThreadId, @nowIso)`,
    )
    .run({ ...input, status, messageThreadId: input.messageThreadId ?? null });
  return Number(info.lastInsertRowid);
}

/**
 * Create a `gathering` row — the event lives only locally while players join via
 * the chat roster. The idempotency key is generated now and reused when the game
 * is later promoted to Google, so a crashed promotion can self-heal.
 */
export function createGathering(db: DB, input: CreateEventInput): number {
  return insertEvent(db, 'gathering', input);
}

/** Test/legacy helper: write a `pending` row directly. */
export function createPending(db: DB, input: CreateEventInput): number {
  return insertEvent(db, 'pending', input);
}

/**
 * Mark a gathering row `pending` right before the Google insert (no-orphans heal
 * window). Returns true only if it actually flipped from `gathering` — guards
 * against a double-promote race.
 */
export function markPending(db: DB, surrogateId: number): boolean {
  const info = db
    .prepare(`UPDATE events SET status = 'pending' WHERE id = ? AND status = 'gathering'`)
    .run(surrogateId);
  return info.changes === 1;
}

/** Revert a pending row back to gathering (a promotion that never reached Google). */
export function revertToGathering(db: DB, surrogateId: number): void {
  db.prepare(`UPDATE events SET status = 'gathering' WHERE id = ?`).run(surrogateId);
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

/** Store the id of the current live roster message (so we can delete+repost it). */
export function setRosterMessageId(db: DB, surrogateId: number, messageId: number | null): void {
  db.prepare(`UPDATE events SET roster_message_id = ? WHERE id = ?`).run(messageId, surrogateId);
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

/** Gathering events whose start time has already passed — these never happened. */
export function getStaleGathering(db: DB, nowIso: string): EventRow[] {
  return db
    .prepare(`SELECT * FROM events WHERE status = 'gathering' AND start_utc < ?`)
    .all(nowIso) as EventRow[];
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

/** Update a local event's schedule without an etag (gathering events not in Google). */
export function setSchedule(
  db: DB,
  surrogateId: number,
  input: { title: string; startUtc: string; endUtc: string; tz: string },
): void {
  db.prepare(
    `UPDATE events
       SET title = @title, start_utc = @startUtc, end_utc = @endUtc, tz = @tz
     WHERE id = @surrogateId`,
  ).run({ ...input, surrogateId });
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
