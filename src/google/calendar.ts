import type { calendar_v3 } from 'googleapis';
import { getConfig } from '../config.js';
import { getCalendar, withGoogleRetry, googleStatus } from './client.js';
import { toUtcIso } from '../time.js';
import type { GoogleEventResult } from '../types.js';

/**
 * Calendar operations scoped to the single dedicated PADEL calendar. We NEVER
 * reference the primary calendar — privacy is enforced here in code by always
 * passing `PADEL_CALENDAR_ID`, independent of the OAuth scope. Every mutating
 * call sets `sendUpdates: 'all'` so Google emails invitations/updates/cancellations.
 */

const IDEMPOTENCY_PROP = 'idempotencyKey';
const CHAT_PROP = 'chatId';

function calendarId(): string {
  return getConfig().PADEL_CALENDAR_ID;
}

/** Normalise a Google start/end (dateTime or all-day date) to a UTC instant. */
function toUtc(dt: calendar_v3.Schema$EventDateTime | undefined): string {
  const raw = dt?.dateTime ?? dt?.date;
  if (!raw) throw new Error('Google event missing start/end datetime');
  return toUtcIso(raw);
}

function mapResult(data: calendar_v3.Schema$Event): GoogleEventResult {
  if (!data.id || !data.etag) {
    throw new Error('Google event response missing id/etag');
  }
  return {
    googleEventId: data.id,
    etag: data.etag,
    status: data.status ?? 'confirmed',
    summary: data.summary ?? '(untitled)',
    startUtc: toUtc(data.start ?? undefined),
    endUtc: toUtc(data.end ?? undefined),
    timeZone: data.start?.timeZone ?? null,
    attendees: (data.attendees ?? [])
      .filter((a) => !!a.email)
      .map((a) => ({
        email: a.email!,
        responseStatus: (a.responseStatus as GoogleEventResult['attendees'][number]['responseStatus']) ?? undefined,
      })),
  };
}

/**
 * `sendUpdates` controls whether Google emails attendees. Use 'all' for the
 * high-signal moments (create, delete) and 'none' for incremental roster syncs
 * (join/leave) so members aren't spammed on every change.
 */
export type SendUpdates = 'all' | 'none';

export type CreateEventInput = {
  title: string;
  startUtc: string;
  endUtc: string;
  tz: string;
  attendeeEmails: string[];
  /** Plain-text roster (incl. unregistered guests by name) shown in the event body. */
  description?: string;
  idempotencyKey: string;
  chatId: number;
  sendUpdates: SendUpdates;
};

export async function createEvent(input: CreateEventInput): Promise<GoogleEventResult> {
  const cal = getCalendar();
  const res = await withGoogleRetry('events.insert', () =>
    cal.events.insert({
      calendarId: calendarId(),
      sendUpdates: input.sendUpdates,
      requestBody: {
        summary: input.title,
        description: input.description,
        start: { dateTime: input.startUtc, timeZone: input.tz },
        end: { dateTime: input.endUtc, timeZone: input.tz },
        attendees: input.attendeeEmails.map((email) => ({ email })),
        extendedProperties: {
          private: {
            [IDEMPOTENCY_PROP]: input.idempotencyKey,
            [CHAT_PROP]: String(input.chatId),
          },
        },
      },
    }),
  );
  return mapResult(res.data);
}

export type PatchEventInput = {
  googleEventId: string;
  etag: string;
  title: string;
  startUtc: string;
  endUtc: string;
  tz: string;
  attendeeEmails: string[];
  description?: string;
  sendUpdates: SendUpdates;
};

export class EtagConflictError extends Error {
  constructor() {
    super('Event was modified concurrently (etag precondition failed).');
    this.name = 'EtagConflictError';
  }
}

/**
 * Edit via events.patch (NOT update — update is a full replace that wipes
 * metadata). `If-Match: etag` makes it optimistic-concurrency safe; a 412 means
 * the stored etag is stale → caller reloads and retries.
 */
export async function patchEvent(input: PatchEventInput): Promise<GoogleEventResult> {
  const cal = getCalendar();
  try {
    const res = await withGoogleRetry('events.patch', () =>
      cal.events.patch(
        {
          calendarId: calendarId(),
          eventId: input.googleEventId,
          sendUpdates: input.sendUpdates,
          requestBody: {
            summary: input.title,
            description: input.description,
            start: { dateTime: input.startUtc, timeZone: input.tz },
            end: { dateTime: input.endUtc, timeZone: input.tz },
            attendees: input.attendeeEmails.map((email) => ({ email })),
          },
        },
        { headers: { 'If-Match': input.etag } },
      ),
    );
    return mapResult(res.data);
  } catch (err) {
    if (googleStatus(err) === 412) throw new EtagConflictError();
    throw err;
  }
}

/** Delete an event. 404/410 (already gone) is treated as success (idempotent). */
export async function deleteEvent(googleEventId: string): Promise<void> {
  const cal = getCalendar();
  try {
    await withGoogleRetry('events.delete', () =>
      cal.events.delete({
        calendarId: calendarId(),
        eventId: googleEventId,
        sendUpdates: 'all',
      }),
    );
  } catch (err) {
    const status = googleStatus(err);
    if (status === 404 || status === 410) return;
    throw err;
  }
}

/** Fetch one event. Returns null on 404/410 (deleted in Google's UI). */
export async function getEvent(googleEventId: string): Promise<GoogleEventResult | null> {
  const cal = getCalendar();
  try {
    const res = await withGoogleRetry('events.get', () =>
      cal.events.get({ calendarId: calendarId(), eventId: googleEventId }),
    );
    return mapResult(res.data);
  } catch (err) {
    const status = googleStatus(err);
    if (status === 404 || status === 410) return null;
    throw err;
  }
}

/**
 * Find an event we previously tried to create, by its idempotency key in
 * extendedProperties.private. Used to self-heal a crash between Google-write and
 * DB-write. `events.list` IS available under `calendar.app.created`.
 */
export async function findByIdempotencyKey(key: string): Promise<GoogleEventResult | null> {
  const cal = getCalendar();
  const res = await withGoogleRetry('events.list', () =>
    cal.events.list({
      calendarId: calendarId(),
      privateExtendedProperty: [`${IDEMPOTENCY_PROP}=${key}`],
      showDeleted: false,
      maxResults: 1,
    }),
  );
  const item = res.data.items?.[0];
  return item ? mapResult(item) : null;
}

/**
 * Create the dedicated secondary "Padel" calendar. Used ONCE by
 * scripts/setup-calendar.ts. Requires the `calendar` or `calendar.app.created`
 * scope (the `calendar.events` fallback cannot create calendars). Returns the new
 * calendar id to persist as PADEL_CALENDAR_ID.
 */
export async function createSecondaryCalendar(
  summary: string,
  timeZone: string,
): Promise<{ id: string; summary: string }> {
  const cal = getCalendar();
  const res = await withGoogleRetry('calendars.insert', () =>
    cal.calendars.insert({ requestBody: { summary, timeZone } }),
  );
  if (!res.data.id) throw new Error('calendars.insert returned no id');
  return { id: res.data.id, summary: res.data.summary ?? summary };
}
