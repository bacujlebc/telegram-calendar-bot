import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * SQLite connection + stepped migrations driven by `PRAGMA user_version`.
 *
 * All datetimes are stored as UTC ISO-8601 strings ending in `Z` so that
 * lexicographic ordering equals chronological ordering.
 */

export type DB = Database.Database;

/** Ordered migrations. Index 0 takes user_version 0 → 1, etc. */
const MIGRATIONS: Array<(db: DB) => void> = [
  // ── v1: initial schema ──────────────────────────────────────────────────────
  (db) => {
    db.exec(`
      CREATE TABLE members (
        chat_id INTEGER NOT NULL,
        telegram_user_id INTEGER NOT NULL,
        telegram_username TEXT,
        email TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (chat_id, telegram_user_id)
      );

      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        google_event_id TEXT UNIQUE,
        idempotency_key TEXT NOT NULL UNIQUE,
        etag TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        chat_id INTEGER NOT NULL,
        creator_telegram_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        start_utc TEXT NOT NULL,
        end_utc TEXT NOT NULL,
        tz TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX ix_events_chat_start ON events(chat_id, start_utc);
      CREATE INDEX ix_events_start_status ON events(start_utc, status);

      CREATE TABLE event_attendees (
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        telegram_user_id INTEGER,
        response_status TEXT,
        PRIMARY KEY (event_id, email)
      );
      CREATE INDEX ix_attendees_email ON event_attendees(email);

      CREATE TABLE reminder_outbox (
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        sent_at TEXT,
        PRIMARY KEY (event_id, type)
      );

      CREATE TABLE digest_sent (
        chat_id INTEGER NOT NULL,
        local_date TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        PRIMARY KEY (chat_id, local_date)
      );

      CREATE TABLE chats (
        chat_id INTEGER PRIMARY KEY,
        is_active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
    `);
  },
  // ── v2: store the member's Telegram display name (shown in the Mini App
  //        participant list instead of @username) ─────────────────────────────
  (db) => {
    db.exec(`
      ALTER TABLE members ADD COLUMN first_name TEXT;
      ALTER TABLE members ADD COLUMN last_name TEXT;
    `);
  },
  // ── v3: remember the forum topic an event was created in, so all event
  //        messages (confirm/edit/reminder/cancel) post into that topic ───────
  (db) => {
    db.exec(`
      ALTER TABLE events ADD COLUMN message_thread_id INTEGER;
    `);
  },
  // ── v4: chat-roster model — events gather players via Join/Leave buttons in a
  //        single live message before they ever reach Google. `event_participants`
  //        is the source of truth for the roster; `roster_message_id` is the id of
  //        the current live message so we can delete+repost it on every change. ──
  (db) => {
    db.exec(`
      ALTER TABLE events ADD COLUMN roster_message_id INTEGER;

      CREATE TABLE event_participants (
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        telegram_user_id INTEGER NOT NULL,
        first_name TEXT,
        last_name TEXT,
        username TEXT,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (event_id, telegram_user_id)
      );
      CREATE INDEX ix_participants_user ON event_participants(telegram_user_id);
    `);
  },
];

/** Apply any migrations whose version is ahead of the DB's user_version. */
export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    const step = MIGRATIONS[v]!;
    const run = db.transaction(() => {
      step(db);
      // user_version must be set via string interpolation — pragmas reject params.
      db.pragma(`user_version = ${v + 1}`);
    });
    run();
  }
}

/**
 * Open (creating parent dirs as needed), configure pragmas, and migrate.
 * `:memory:` is supported for tests.
 */
export function openDb(path: string): DB {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}
