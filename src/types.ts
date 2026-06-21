/**
 * Shared domain types. These mirror the SQLite schema (all datetimes are
 * UTC ISO-8601 strings ending in `Z`) and the API payloads exchanged with the
 * Mini App. Every module imports from here so interfaces stay coherent.
 */

export type EventStatus = 'pending' | 'active' | 'cancelled';
export type ReminderType = 'hour';
export type ResponseStatus = 'needsAction' | 'accepted' | 'declined' | 'tentative';

// ── DB row shapes ─────────────────────────────────────────────────────────────

export type MemberRow = {
  chat_id: number;
  telegram_user_id: number;
  telegram_username: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string;
  created_at: string;
};

export type EventRow = {
  id: number;
  google_event_id: string | null;
  idempotency_key: string;
  etag: string | null;
  status: EventStatus;
  chat_id: number;
  creator_telegram_id: number;
  title: string;
  /** UTC instant, ISO-8601 `…Z`. Lexicographic comparison is valid. */
  start_utc: string;
  /** UTC instant, ISO-8601 `…Z`. */
  end_utc: string;
  /** Original IANA zone the user entered the event in (for display/edit). */
  tz: string;
  /** Forum topic the event was created in (null = General / non-forum group). */
  message_thread_id: number | null;
  created_at: string;
};

export type AttendeeRow = {
  event_id: number;
  email: string;
  telegram_user_id: number | null;
  response_status: ResponseStatus | null;
};

export type OutboxRow = {
  event_id: number;
  type: ReminderType;
  attempts: number;
  sent_at: string | null;
};

export type ChatRow = {
  chat_id: number;
  is_active: number; // 0 | 1
  updated_at: string;
};

// ── Trusted identity derived from verified Telegram initData ───────────────────

export type TelegramUser = {
  id: number;
  username?: string;
  firstName?: string;
  lastName?: string;
};

/** Parsed `start_param` reference carried in the signed initData. */
export type StartRef =
  | { kind: 'create'; chatId: number; threadId?: number }
  | { kind: 'edit'; surrogateId: number };

// ── Mini App API payloads ─────────────────────────────────────────────────────

export type ApiMember = {
  telegramUserId: number;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
};

export type CreateEventBody = {
  title: string;
  /** Naive wall-clock `YYYY-MM-DDTHH:mm` from a <datetime-local> input. */
  start: string;
  end: string;
  /** IANA zone the wall-clock times are expressed in. */
  tz: string;
  /** Telegram user ids of selected registered participants. */
  attendeeUserIds: number[];
  includeMe: boolean;
};

export type UpdateEventBody = CreateEventBody;

export type EventDetail = {
  surrogateId: number;
  title: string;
  /** Wall-clock `YYYY-MM-DDTHH:mm` in `tz`, for prefilling the form. */
  start: string;
  end: string;
  tz: string;
  attendeeUserIds: number[];
  includeMe: boolean;
};

// ── Google calendar abstraction shapes ─────────────────────────────────────────

export type GoogleAttendee = { email: string; responseStatus?: ResponseStatus };

/** Result of a successful events.insert/patch/get round-trip. */
export type GoogleEventResult = {
  googleEventId: string;
  etag: string;
  attendees: GoogleAttendee[];
  status: string; // Google's event status: 'confirmed' | 'cancelled' | ...
  summary: string;
  /** UTC instant of the event start, normalised to `…Z`. */
  startUtc: string;
  endUtc: string;
  /** IANA zone reported by Google (for display/edit prefill). */
  timeZone: string | null;
};
