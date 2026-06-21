import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import * as eventsDb from '../db/events.js';
import { getMember, getMembersByIds, getMemberByEmail } from '../db/members.js';
import { replaceAttendees, type AttendeeSnapshot } from '../db/attendees.js';
import * as calendar from '../google/calendar.js';
import { EtagConflictError } from '../google/calendar.js';
import { wallClockToUtc, nowIso } from '../time.js';
import type { EventRow, GoogleAttendee, CreateEventBody, EventDetail } from '../types.js';
import { utcToWallClock } from '../time.js';
import { getAttendees } from '../db/attendees.js';

/**
 * Orchestrates create / edit / cancel across the local snapshot and Google.
 * Pure-ish: all I/O goes through injected db + the calendar module, so the
 * resolution/validation logic is unit-testable with a `:memory:` db and a mocked
 * calendar.
 */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
export class UnregisteredSubmitterError extends Error {
  constructor() {
    super('Сначала зарегистрируйте свой Google-email командой /register, чтобы добавить себя.');
    this.name = 'UnregisteredSubmitterError';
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

/**
 * Resolve the final attendee email list: registered members chosen in the picker,
 * plus the submitter when `includeMe`. Deduped case-insensitively. Throws if the
 * submitter opted in but hasn't registered.
 */
export function resolveAttendeeEmails(
  db: DB,
  chatId: number,
  attendeeUserIds: number[],
  includeMe: boolean,
  submitterId: number,
): string[] {
  const members = getMembersByIds(db, chatId, attendeeUserIds);
  const emails = members.map((m) => m.email);
  if (includeMe) {
    const me = getMember(db, chatId, submitterId);
    if (!me) throw new UnregisteredSubmitterError();
    emails.push(me.email);
  }
  return dedupeEmails(emails);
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

export type CreateParams = CreateEventBody & {
  chatId: number;
  creatorId: number;
  messageThreadId?: number | null;
};

/**
 * No-orphans create: write a `pending` row + idempotency key BEFORE calling
 * Google, flip to active after. If Google succeeds but the process dies before
 * activation, boot reconciliation finds the event by idempotency key and heals.
 */
export async function createEvent(
  db: DB,
  params: CreateParams,
): Promise<{ surrogateId: number; googleEventId: string }> {
  const title = cleanTitle(params.title);
  const { startUtc, endUtc } = convertTimes(params.start, params.end, params.tz);
  const emails = resolveAttendeeEmails(
    db,
    params.chatId,
    params.attendeeUserIds,
    params.includeMe,
    params.creatorId,
  );

  const idempotencyKey = randomUUID();
  const surrogateId = eventsDb.createPending(db, {
    idempotencyKey,
    chatId: params.chatId,
    creatorTelegramId: params.creatorId,
    title,
    startUtc,
    endUtc,
    tz: params.tz,
    messageThreadId: params.messageThreadId ?? null,
    nowIso: nowIso(),
  });

  // On failure we deliberately leave the pending row for boot reconciliation.
  const result = await calendar.createEvent({
    title,
    startUtc,
    endUtc,
    tz: params.tz,
    attendeeEmails: emails,
    idempotencyKey,
    chatId: params.chatId,
  });

  eventsDb.activate(db, surrogateId, result.googleEventId, result.etag);
  snapshotAttendees(db, surrogateId, params.chatId, result.attendees);
  return { surrogateId, googleEventId: result.googleEventId };
}

export type EditParams = CreateEventBody & { submitterId: number };

/**
 * Edit via events.patch with the stored etag as an If-Match precondition. On a
 * stale etag (412) reload once from Google and retry; if Google says it's gone,
 * prune locally and surface EventGoneError.
 */
export async function editEvent(db: DB, event: EventRow, params: EditParams): Promise<void> {
  const title = cleanTitle(params.title);
  const { startUtc, endUtc } = convertTimes(params.start, params.end, params.tz);
  const emails = resolveAttendeeEmails(
    db,
    event.chat_id,
    params.attendeeUserIds,
    params.includeMe,
    params.submitterId,
  );
  if (!event.google_event_id || !event.etag) {
    throw new EventGoneError();
  }

  let etag = event.etag;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await calendar.patchEvent({
        googleEventId: event.google_event_id,
        etag,
        title,
        startUtc,
        endUtc,
        tz: params.tz,
        attendeeEmails: emails,
      });
      eventsDb.updateFromGoogle(db, {
        surrogateId: event.id,
        title,
        startUtc,
        endUtc,
        tz: params.tz,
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

/** Cancel: delete from Google (sendUpdates:'all'), then prune local rows. */
export async function cancelEvent(db: DB, event: EventRow): Promise<void> {
  if (event.google_event_id) {
    await calendar.deleteEvent(event.google_event_id);
  }
  eventsDb.deleteEvent(db, event.id); // cascades attendees + outbox
}

/**
 * Build the prefill payload for the Mini App edit form, computed RELATIVE TO THE
 * VIEWER (`viewerId`) — the person who opened the form, who may be an admin
 * editing someone else's event, not the creator. The "include me" checkbox and
 * the participant list must match how `editEvent` re-resolves attendees (also
 * submitter-relative), otherwise saving unchanged would drop/add the wrong
 * person. So: participants = all attendees except the viewer; includeMe = the
 * viewer is currently an attendee.
 */
export function toEventDetail(db: DB, event: EventRow, viewerId: number): EventDetail {
  const attendees = getAttendees(db, event.id);
  const attendeeUserIds = attendees
    .map((a) => a.telegram_user_id)
    .filter((id): id is number => id !== null && id !== viewerId);
  const includeMe = attendees.some((a) => a.telegram_user_id === viewerId);
  return {
    surrogateId: event.id,
    title: event.title,
    start: utcToWallClock(event.start_utc, event.tz),
    end: utcToWallClock(event.end_utc, event.tz),
    tz: event.tz,
    attendeeUserIds,
    includeMe,
  };
}
