import type { DB } from '../db/index.js';
import {
  getStalePending,
  getActiveStartingBetween,
  activate,
  updateFromGoogle,
  deleteEvent,
} from '../db/events.js';
import * as calendar from '../google/calendar.js';
import { snapshotAttendees } from '../events/service.js';
import { nowIso, addMinutesIso } from '../time.js';
import { log } from '../logger.js';

/**
 * Keeps the local snapshot aligned with Google (the source of truth):
 *   • reconcilePending — boot self-heal for rows stuck in 'pending' (a crash
 *     between Google-write and DB-write);
 *   • reconcileActive — periodic drift repair for manual edits/deletes made in
 *     Google's own UI.
 */

const PENDING_GRACE_MINUTES = 2;
// How far ahead we keep the snapshot fresh (past events need no reminders/lists).
const SYNC_HORIZON_MINUTES = 60 * 24 * 60; // ~60 days

/** Boot: resolve every stale pending row by its idempotency key. */
export async function reconcilePending(db: DB): Promise<void> {
  const cutoff = addMinutesIso(nowIso(), -PENDING_GRACE_MINUTES);
  const pending = getStalePending(db, cutoff);
  for (const row of pending) {
    try {
      const found = await calendar.findByIdempotencyKey(row.idempotency_key);
      if (found) {
        activate(db, row.id, found.googleEventId, found.etag);
        snapshotAttendees(db, row.id, row.chat_id, found.attendees);
        log.info('reconcile: healed pending → active', { surrogateId: row.id });
      } else {
        deleteEvent(db, row.id); // never reached Google — drop the orphan
        log.info('reconcile: dropped orphan pending', { surrogateId: row.id });
      }
    } catch (err) {
      log.warn('reconcile pending failed (will retry next boot)', {
        surrogateId: row.id,
        err: String(err),
      });
    }
  }
}

/** Periodic: pull each upcoming active event from Google and repair drift. */
export async function reconcileActive(db: DB): Promise<void> {
  const from = nowIso();
  const to = addMinutesIso(from, SYNC_HORIZON_MINUTES);
  const events = getActiveStartingBetween(db, from, to);

  for (const event of events) {
    if (!event.google_event_id) continue;
    try {
      const fresh = await calendar.getEvent(event.google_event_id);
      if (!fresh || fresh.status === 'cancelled') {
        deleteEvent(db, event.id); // removed in Google → prune locally
        log.info('reconcile: pruned event missing in Google', { surrogateId: event.id });
        continue;
      }
      // Repair drift (title/time/etag) and refresh the attendee snapshot.
      updateFromGoogle(db, {
        surrogateId: event.id,
        title: fresh.summary,
        startUtc: fresh.startUtc,
        endUtc: fresh.endUtc,
        tz: fresh.timeZone ?? event.tz,
        etag: fresh.etag,
      });
      snapshotAttendees(db, event.id, event.chat_id, fresh.attendees);
    } catch (err) {
      log.warn('reconcile active failed for event', { surrogateId: event.id, err: String(err) });
    }
  }
}
