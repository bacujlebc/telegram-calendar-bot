/**
 * Shared domain types. These mirror the SQLite schema (all datetimes are
 * UTC ISO-8601 strings ending in `Z`) and the API payloads exchanged with the
 * Mini App. Every module imports from here so interfaces stay coherent.
 */

/**
 * Event lifecycle:
 *   gathering — created in the chat, players join/leave via buttons; NOT in Google yet.
 *   pending   — transient while the Google insert is in flight (no-orphans heal window).
 *   active    — has a Google event id; reminders apply; roster stays open.
 *   cancelled — soft-cancelled marker (hard delete is the usual path).
 */
export type EventStatus = 'gathering' | 'pending' | 'active' | 'cancelled';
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
  /** Telegram id of the single live roster message in the chat (null until posted). */
  roster_message_id: number | null;
  created_at: string;
};

export type AttendeeRow = {
  event_id: number;
  email: string;
  telegram_user_id: number | null;
  response_status: ResponseStatus | null;
};

/**
 * Source of truth for who is playing — a Telegram user who tapped "Записаться".
 * Name fields are snapshotted at join time so the roster renders even for users
 * who never ran /register (no email / no member row).
 */
export type ParticipantRow = {
  event_id: number;
  telegram_user_id: number;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  joined_at: string;
};

/** Minimal identity used to add a participant (from initData or ctx.from). */
export type ParticipantIdentity = {
  id: number;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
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

/**
 * Create/edit form payload. Attendees are NOT picked here anymore — players join
 * via the chat roster buttons. The form only sets the schedule.
 */
export type ScheduleBody = {
  title: string;
  /** Naive wall-clock `YYYY-MM-DDTHH:mm` from the time inputs. */
  start: string;
  end: string;
  /** IANA zone the wall-clock times are expressed in. */
  tz: string;
};

export type EventDetail = {
  surrogateId: number;
  title: string;
  /** Wall-clock `YYYY-MM-DDTHH:mm` in `tz`, for prefilling the form. */
  start: string;
  end: string;
  tz: string;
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
