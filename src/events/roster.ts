import type { Api } from 'grammy';
import type { DB } from '../db/index.js';
import { getById, setRosterMessageId } from '../db/events.js';
import { countParticipants } from '../db/participants.js';
import { renderRoster } from '../format.js';
import { rosterKeyboard } from '../bot/keyboards.js';
import { topicThreadId } from '../telegram.js';
import { log } from '../logger.js';

/**
 * The single live roster message per event. On every change we delete the old
 * message and send a fresh one so the current roster always floats to the bottom
 * of the chat (the user's explicit UX choice).
 *
 * Notifications follow a signal/noise split: high-signal moments (a new game
 * opening, the game getting created) ping the group; low-signal churn (every
 * join/leave) is silent so the float doesn't spam everyone.
 *
 * grammY processes updates concurrently, so all read-modify-repost work for an
 * event must run under `withEventLock` — otherwise two simultaneous joins could
 * race on the status guard or post duplicate messages. The process is a single
 * instance (architecture invariant), so an in-memory lock is sufficient.
 */

const chains = new Map<number, Promise<unknown>>();

/** Serialize async work per event id. Returns fn's result; never deadlocks on rejection. */
export function withEventLock<T>(eventId: number, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(eventId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  chains.set(eventId, settled);
  void settled.then(() => {
    if (chains.get(eventId) === settled) chains.delete(eventId);
  });
  return run;
}

/**
 * Delete the previous roster message (if any) and post the current one.
 * `silent` (default false) suppresses the push notification — pass true for
 * join/leave churn, false for the high-signal create/promote/edit moments.
 */
export async function repostRoster(
  db: DB,
  api: Api,
  eventId: number,
  opts: { silent?: boolean } = {},
): Promise<void> {
  const event = getById(db, eventId);
  if (!event || event.status === 'cancelled') return;

  const text = renderRoster(db, event);
  const keyboard = rosterKeyboard(event, countParticipants(db, eventId));

  if (event.roster_message_id !== null) {
    try {
      await api.deleteMessage(event.chat_id, event.roster_message_id);
    } catch {
      // Best-effort: an already-deleted or too-old message can't be removed.
    }
  }

  try {
    const msg = await api.sendMessage(event.chat_id, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      message_thread_id: topicThreadId(event.message_thread_id),
      disable_notification: opts.silent ?? false,
    });
    setRosterMessageId(db, eventId, msg.message_id);
  } catch (err) {
    log.error('repostRoster send failed', { eventId, err: String(err) });
  }
}

/** Remove the live roster message (on delete / stale-gathering cleanup). */
export async function deleteRosterMessage(db: DB, api: Api, eventId: number): Promise<void> {
  const event = getById(db, eventId);
  if (!event || event.roster_message_id === null) return;
  try {
    await api.deleteMessage(event.chat_id, event.roster_message_id);
  } catch {
    // ignore
  }
}
