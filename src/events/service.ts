import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import * as eventsDb from '../db/events.js';
import { addParticipant, getParticipants } from '../db/participants.js';
import { getMember, getMemberByEmail } from '../db/members.js';
import { replaceAttendees, type AttendeeSnapshot } from '../db/attendees.js';
import * as calendar from '../google/calendar.js';
import { EtagConflictError } from '../google/calendar.js';
import { wallClockToUtc, nowIso, utcToWallClock } from '../time.js';
import type {
  EventRow,
  GoogleAttendee,
  ParticipantRow,
  ParticipantIdentity,
  ScheduleBody,
  EventDetail,
} from '../types.js';

/**
 * Orchestrates the event lifecycle across the local snapshot and Google.
 *
 * The chat roster (`event_participants`) is the source of truth for who plays.
 * An event starts as `gathering` (local only); once enough players join, the
 * creator promotes it to Google. Roster changes on an active game patch Google's
 * attendee list. All I/O goes through the injected db + the calendar module so
 * the logic stays unit-testable with a `:memory:` db and a mocked calendar.
 */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
export class NotEnoughPlayersError extends Error {
  constructor(min: number) {
    super(`Нужно минимум ${min} игрока, чтобы создать игру.`);
    this.name = 'NotEnoughPlayersError';
  }
}
export class EventGoneError extends Error {
  constructor() {
    super('Этого события больше нет.');
    this.name = 'EventGoneError';
  }
}

const MAX_TITLE = 200;

function cleanTitle(raw: string): string {
  const title = (raw ?? '').trim();
  if (!title) throw new ValidationError('Название обязательно.');
  if (title.length > MAX_TITLE) throw new ValidationError(`Название не длиннее ${MAX_TITLE} символов.`);
  return title;
}

/** Convert naive wall-clock start/end in `tz` to UTC instants; validate order. */
export function convertTimes(
  start: string,
  end: string,
  tz: string,
): { startUtc: string; endUtc: string } {
  const startUtc = wallClockToUtc(start, tz); // throws InvalidLocalTimeError on DST gap
  const endUtc = wallClockToUtc(end, tz);
  if (!(startUtc < endUtc)) throw new ValidationError('Время конца должно быть позже начала.');
  return { startUtc, endUtc };
}

function dedupeEmails(emails: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of emails) {
    const key = e.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(e);
    }
  }
  return out;
}

/** Display name for a participant: registered name → join-time snapshot → @username. */
function participantName(db: DB, chatId: number, p: ParticipantRow): string {
  const member = getMember(db, chatId, p.telegram_user_id);
  const memberFull = member ? [member.first_name, member.last_name].filter(Boolean).join(' ').trim() : '';
  if (memberFull) return memberFull;

  const snapFull = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
  if (snapFull) return snapFull;

  if (p.username) return `@${p.username}`;
  if (member?.telegram_username) return `@${member.telegram_username}`;
  return 'Игрок';
}

/**
 * Emails to invite in Google: only participants who registered (have a member
 * row with an email). Deduped case-insensitively. Unregistered players are left
 * out of attendees but appear by name in the description.
 */
export function resolveParticipantEmails(db: DB, chatId: number, participants: ParticipantRow[]): string[] {
  const emails = participants
    .map((p) => getMember(db, chatId, p.telegram_user_id)?.email)
    .filter((e): e is string => !!e);
  return dedupeEmails(emails);
}

/** Plain-text roster for the Google event body — every player by name. */
export function buildRosterDescription(db: DB, chatId: number, participants: ParticipantRow[]): string {
  if (participants.length === 0) return 'Состав: —';
  const lines = participants.map((p, i) => `${i + 1}. ${participantName(db, chatId, p)}`);
  return `Состав:\n${lines.join('\n')}`;
}

/** Map a Google attendee list to local snapshot rows, resolving telegram ids. */
export function snapshotAttendees(
  db: DB,
  eventId: number,
  chatId: number,
  googleAttendees: GoogleAttendee[],
): void {
  const rows: AttendeeSnapshot[] = googleAttendees.map((a) => {
    const member = getMemberByEmail(db, chatId, a.email);
    return {
      email: a.email,
      telegramUserId: member?.telegram_user_id ?? null,
      responseStatus: a.responseStatus ?? null,
    };
  });
  replaceAttendees(db, eventId, rows);
}

export type CreateGatheringParams = ScheduleBody & {
  chatId: number;
  creator: ParticipantIdentity;
  messageThreadId?: number | null;
};

/**
 * Create a `gathering` event: local only, with the creator as the first
 * participant. Nothing reaches Google yet — players join via the chat roster and
 * the creator promotes the game later.
 */
export function createGathering(db: DB, params: CreateGatheringParams): { surrogateId: number } {
  const title = cleanTitle(params.title);
  const { startUtc, endUtc } = convertTimes(params.start, params.end, params.tz);

  const surrogateId = eventsDb.createGathering(db, {
    idempotencyKey: randomUUID(),
    chatId: params.chatId,
    creatorTelegramId: params.creator.id,
    title,
    startUtc,
    endUtc,
    tz: params.tz,
    messageThreadId: params.messageThreadId ?? null,
    nowIso: nowIso(),
  });

  addParticipant(db, surrogateId, params.creator, nowIso());
  return { surrogateId };
}

/**
 * Promote a gathering to a real Google event (no-orphans): mark `pending` first
 * so a crash mid-insert self-heals via the idempotency key, then insert with the
 * registered players as attendees + the full roster in the description, then
 * activate. The status flip is the double-promote guard (returns early if the
 * row is no longer gathering).
 */
export async function promoteToGame(db: DB, event: EventRow, minPlayers: number): Promise<void> {
  const participants = getParticipants(db, event.id);
  if (participants.length < minPlayers) throw new NotEnoughPlayersError(minPlayers);

  if (!eventsDb.markPending(db, event.id)) return; // already being promoted / not gathering

  // Idempotent: a prior attempt may have created the Google event before failing
  // (e.g. a timeout after the write). Adopt it instead of creating a duplicate.
  const existing = await calendar.findByIdempotencyKey(event.idempotency_key);
  if (existing) {
    eventsDb.activate(db, event.id, existing.googleEventId, existing.etag);
    snapshotAttendees(db, event.id, event.chat_id, existing.attendees);
    return;
  }

  const emails = resolveParticipantEmails(db, event.chat_id, participants);
  const description = buildRosterDescription(db, event.chat_id, participants);

  try {
    const result = await calendar.createEvent({
      title: event.title,
      startUtc: event.start_utc,
      endUtc: event.end_utc,
      tz: event.tz,
      attendeeEmails: emails,
      description,
      idempotencyKey: event.idempotency_key,
      chatId: event.chat_id,
      sendUpdates: 'all',
    });
    eventsDb.activate(db, event.id, result.googleEventId, result.etag);
    snapshotAttendees(db, event.id, event.chat_id, result.attendees);
  } catch (err) {
    // Revert so the creator can retry immediately; the next attempt re-checks the
    // idempotency key, so a timeout that actually created the event won't dupe.
    eventsDb.revertToGathering(db, event.id);
    throw err;
  }
}

/** Patch an active game's Google event with the current roster + schedule. */
async function patchGameToGoogle(
  db: DB,
  event: EventRow,
  schedule: { title: string; startUtc: string; endUtc: string; tz: string },
  sendUpdates: calendar.SendUpdates,
): Promise<void> {
  if (!event.google_event_id || !event.etag) throw new EventGoneError();

  const participants = getParticipants(db, event.id);
  const emails = resolveParticipantEmails(db, event.chat_id, participants);
  const description = buildRosterDescription(db, event.chat_id, participants);

  let etag = event.etag;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await calendar.patchEvent({
        googleEventId: event.google_event_id,
        etag,
        title: schedule.title,
        startUtc: schedule.startUtc,
        endUtc: schedule.endUtc,
        tz: schedule.tz,
        attendeeEmails: emails,
        description,
        sendUpdates,
      });
      eventsDb.updateFromGoogle(db, {
        surrogateId: event.id,
        title: schedule.title,
        startUtc: schedule.startUtc,
        endUtc: schedule.endUtc,
        tz: schedule.tz,
        etag: result.etag,
      });
      snapshotAttendees(db, event.id, event.chat_id, result.attendees);
      return;
    } catch (err) {
      if (err instanceof EtagConflictError && attempt === 0) {
        const fresh = await calendar.getEvent(event.google_event_id);
        if (!fresh) {
          eventsDb.deleteEvent(db, event.id); // pruned in Google's UI
          throw new EventGoneError();
        }
        etag = fresh.etag;
        eventsDb.setEtag(db, event.id, fresh.etag);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Sync an active game's roster to Google after a join/leave. `sendUpdates:'none'`
 * so members aren't emailed on every roster change. No-op for gathering events
 * (they aren't in Google yet).
 */
export async function syncGameRoster(db: DB, event: EventRow): Promise<void> {
  if (event.status !== 'active') return;
  await patchGameToGoogle(
    db,
    event,
    { title: event.title, startUtc: event.start_utc, endUtc: event.end_utc, tz: event.tz },
    'none',
  );
}

/**
 * Edit the schedule (title/time) — the roster is untouched. For a gathering event
 * this only updates the local row; for an active game it patches Google too
 * (`sendUpdates:'all'`, since a time change is worth notifying attendees about).
 */
export async function editEventSchedule(db: DB, event: EventRow, params: ScheduleBody): Promise<void> {
  const title = cleanTitle(params.title);
  const { startUtc, endUtc } = convertTimes(params.start, params.end, params.tz);

  if (event.status === 'active') {
    await patchGameToGoogle(db, event, { title, startUtc, endUtc, tz: params.tz }, 'all');
    return;
  }

  eventsDb.setSchedule(db, event.id, { title, startUtc, endUtc, tz: params.tz });
}

/** Cancel: delete from Google (if created), then prune local rows. */
export async function cancelEvent(db: DB, event: EventRow): Promise<void> {
  if (event.google_event_id) {
    await calendar.deleteEvent(event.google_event_id);
  }
  eventsDb.deleteEvent(db, event.id); // cascades participants + attendees + outbox
}

/** Prefill payload for the Mini App management screen (schedule only). */
export function toEventDetail(event: EventRow): EventDetail {
  return {
    surrogateId: event.id,
    title: event.title,
    start: utcToWallClock(event.start_utc, event.tz),
    end: utcToWallClock(event.end_utc, event.tz),
    tz: event.tz,
  };
}
