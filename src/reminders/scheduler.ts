import type { Api } from 'grammy';
import type { DB } from '../db/index.js';
import { getActiveStartingBetween } from '../db/events.js';
import { getMentionableAttendees } from '../db/attendees.js';
import { getActiveChats, isActive } from '../db/chats.js';
import {
  claimHour,
  markHourSent,
  claimMorningDigest,
  releaseMorningDigest,
} from '../db/outbox.js';
import { getMember } from '../db/members.js';
import { getConfig } from '../config.js';
import {
  nowIso,
  addMinutesIso,
  dayBoundsUtc,
  localHour,
  localDate,
  formatWhenRu,
} from '../time.js';
import { safeSend } from '../telegram.js';
import { escapeHtml, mention } from '../format.js';
import { log } from '../logger.js';
import type { EventRow } from '../types.js';

/**
 * Polls every REMINDER_POLL_SECONDS and drives two reminder types:
 *   • a 07:00 morning digest (one message per chat per local date), and
 *   • a 1-hour-before nudge per event.
 * Both use claim-then-send so overlapping ticks never double-send and a failed
 * send is retried rather than dropped. Range checks (not exact ticks) mean
 * reminders still fire after a restart.
 */

function mentionsFor(db: DB, event: EventRow): string {
  const attendees = getMentionableAttendees(db, event.id);
  const names = attendees.map((a) => {
    const m = a.telegram_user_id ? getMember(db, event.chat_id, a.telegram_user_id) : undefined;
    const label = m?.telegram_username ? `@${m.telegram_username}` : a.email;
    return mention(a.telegram_user_id, label);
  });
  return names.join(' ');
}

async function runHourNudges(db: DB, api: Api, nowUtc: string): Promise<void> {
  const cfg = getConfig();
  const windowEnd = addMinutesIso(nowUtc, cfg.REMINDER_LEAD_MINUTES);
  const events = getActiveStartingBetween(db, nowUtc, windowEnd);
  for (const event of events) {
    if (!isActive(db, event.chat_id)) continue;
    // Claim first; a concurrent tick that loses gets false and skips.
    if (!claimHour(db, event.id)) continue;

    const when = formatWhenRu(event.start_utc, event.end_utc, cfg.TEAM_TIMEZONE);
    const mentions = mentionsFor(db, event);
    const text =
      `⏰ Падел через ~${cfg.REMINDER_LEAD_MINUTES} мин: <b>${escapeHtml(event.title)}</b>\n` +
      `📅 ${when}` +
      (mentions ? `\n${mentions}` : '');

    const ok = await safeSend(db, api, event.chat_id, text, {
      parse_mode: 'HTML',
      message_thread_id: event.message_thread_id ?? undefined,
    });
    if (ok) {
      markHourSent(db, event.id, nowIso());
    }
    // On failure: leave unsent — claimHour bumped attempts; retried until capped.
  }
}

async function runMorningDigest(db: DB, api: Api, nowUtc: string): Promise<void> {
  const cfg = getConfig();
  if (localHour(nowUtc, cfg.TEAM_TIMEZONE) < cfg.MORNING_REMINDER_HOUR) return;

  const today = localDate(nowUtc, cfg.TEAM_TIMEZONE);
  const { endUtc } = dayBoundsUtc(nowUtc, cfg.TEAM_TIMEZONE);

  for (const chatId of getActiveChats(db)) {
    // Events remaining today (from now until end of local day).
    const todays = getActiveStartingBetween(db, nowUtc, endUtc).filter(
      (e) => e.chat_id === chatId,
    );
    if (todays.length === 0) continue;

    // Claim the whole chat's digest for this date in one atomic insert.
    if (!claimMorningDigest(db, chatId, today, nowIso())) continue;

    const lines = todays.map((e) => {
      const when = formatWhenRu(e.start_utc, e.end_utc, cfg.TEAM_TIMEZONE);
      const mentions = mentionsFor(db, e);
      return `🎾 <b>${escapeHtml(e.title)}</b> — ${when}${mentions ? `\n   ${mentions}` : ''}`;
    });
    const text = `☀️ <b>Сегодня играем</b>\n\n${lines.join('\n')}`;

    const ok = await safeSend(db, api, chatId, text, { parse_mode: 'HTML' });
    if (!ok) {
      // Roll back the claim so a later tick retries the digest.
      releaseMorningDigest(db, chatId, today);
    }
  }
}

// Morning digest temporarily disabled (per user request). The runMorningDigest
// implementation is kept intact — flip this to true to bring it back.
const DIGEST_ENABLED = false;

/** One scheduler tick. Exposed for tests so a tick can be driven deterministically. */
export async function runTick(db: DB, api: Api, nowUtc: string = nowIso()): Promise<void> {
  try {
    await runHourNudges(db, api, nowUtc);
    if (DIGEST_ENABLED) await runMorningDigest(db, api, nowUtc);
  } catch (err) {
    log.error('scheduler tick failed', { err: err instanceof Error ? err.stack : String(err) });
  }
}

/** Start the polling loop. Returns a stop() function. */
export function startScheduler(db: DB, api: Api): () => void {
  const intervalMs = getConfig().REMINDER_POLL_SECONDS * 1000;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // reentrancy guard: skip if the prior tick is still going
    running = true;
    try {
      await runTick(db, api);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  log.info('scheduler started', { intervalMs });
  return () => clearInterval(timer);
}
