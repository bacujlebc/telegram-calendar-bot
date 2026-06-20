import type { DB } from './index.js';
import type { OutboxRow } from '../types.js';

/**
 * Crash-safe, deduped, retryable reminder delivery.
 *
 * `reminder_outbox` handles the per-event 1-hour nudge (`type = 'hour'`), keyed
 * uniquely on (event_id, type). `digest_sent` handles the once-per-(chat,date)
 * morning digest. Both use a "claim in a transaction, send, mark/keep" flow so
 * overlapping scheduler ticks never double-send and a send failure leaves the
 * work for a bounded retry rather than dropping it.
 */

const MAX_ATTEMPTS = 5;

/**
 * Atomically claim the hour-nudge row for an event. Returns true if THIS caller
 * won the claim (row created or attempts bumped while still unsent and under the
 * retry cap). A concurrent tick that loses the race gets false.
 *
 * The claim bumps `attempts` immediately; on a successful send call `markHourSent`,
 * on failure leave it — it stays eligible until attempts hit MAX_ATTEMPTS.
 */
export function claimHour(db: DB, eventId: number): boolean {
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO reminder_outbox (event_id, type, attempts, sent_at)
       VALUES (?, 'hour', 0, NULL)
       ON CONFLICT(event_id, type) DO NOTHING`,
    ).run(eventId);

    const info = db
      .prepare(
        `UPDATE reminder_outbox
            SET attempts = attempts + 1
          WHERE event_id = ? AND type = 'hour'
            AND sent_at IS NULL AND attempts < ?`,
      )
      .run(eventId, MAX_ATTEMPTS);
    return info.changes === 1;
  });
  return tx();
}

export function markHourSent(db: DB, eventId: number, nowIso: string): void {
  db.prepare(
    `UPDATE reminder_outbox SET sent_at = ? WHERE event_id = ? AND type = 'hour'`,
  ).run(nowIso, eventId);
}

export function getOutbox(db: DB, eventId: number): OutboxRow | undefined {
  return db
    .prepare(`SELECT * FROM reminder_outbox WHERE event_id = ? AND type = 'hour'`)
    .get(eventId) as OutboxRow | undefined;
}

/**
 * Atomically claim the morning digest for (chat, local date). Returns true only
 * for the single caller that inserts the row; overlapping ticks get false, so a
 * chat's digest is sent exactly once per local date even under concurrency.
 *
 * Unlike the hour nudge, the digest claim is recorded immediately as sent
 * (digest covers many events; we accept at-most-once semantics here per plan).
 */
export function claimMorningDigest(
  db: DB,
  chatId: number,
  localDate: string,
  nowIso: string,
): boolean {
  const info = db
    .prepare(
      `INSERT INTO digest_sent (chat_id, local_date, sent_at)
       VALUES (?, ?, ?)
       ON CONFLICT(chat_id, local_date) DO NOTHING`,
    )
    .run(chatId, localDate, nowIso);
  return info.changes === 1;
}

/** Roll back a digest claim so a failed send can be retried on a later tick. */
export function releaseMorningDigest(db: DB, chatId: number, localDate: string): void {
  db.prepare(`DELETE FROM digest_sent WHERE chat_id = ? AND local_date = ?`).run(
    chatId,
    localDate,
  );
}
