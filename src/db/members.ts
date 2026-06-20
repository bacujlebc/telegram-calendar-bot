import type { DB } from './index.js';
import type { MemberRow } from '../types.js';

/**
 * `members` maps a (chat, telegram user) to a Google email. Chat-scoped: the
 * same person may register in multiple chats. `telegram_username` is refreshed
 * on every interaction because usernames go stale.
 */

export type UpsertMemberInput = {
  chatId: number;
  telegramUserId: number;
  username: string | null;
  email: string;
  nowIso: string;
};

/** Insert or update a member; refreshes username + email, preserves created_at. */
export function upsertMember(db: DB, input: UpsertMemberInput): void {
  db.prepare(
    `INSERT INTO members (chat_id, telegram_user_id, telegram_username, email, created_at)
     VALUES (@chatId, @telegramUserId, @username, @email, @nowIso)
     ON CONFLICT(chat_id, telegram_user_id) DO UPDATE SET
       telegram_username = excluded.telegram_username,
       email = excluded.email`,
  ).run(input);
}

/**
 * Refresh just the username for a (chat, user) if the member exists. Used on any
 * interaction (commands, callbacks) where we learn a fresh username but must not
 * create a half-registered member without an email.
 */
export function refreshUsername(
  db: DB,
  chatId: number,
  telegramUserId: number,
  username: string | null,
): void {
  db.prepare(
    `UPDATE members SET telegram_username = ?
     WHERE chat_id = ? AND telegram_user_id = ?`,
  ).run(username, chatId, telegramUserId);
}

export function getMember(
  db: DB,
  chatId: number,
  telegramUserId: number,
): MemberRow | undefined {
  return db
    .prepare(`SELECT * FROM members WHERE chat_id = ? AND telegram_user_id = ?`)
    .get(chatId, telegramUserId) as MemberRow | undefined;
}

export function getMembersByChat(db: DB, chatId: number): MemberRow[] {
  return db
    .prepare(`SELECT * FROM members WHERE chat_id = ? ORDER BY telegram_username, telegram_user_id`)
    .all(chatId) as MemberRow[];
}

/** Look up registered members by their telegram ids within one chat. */
export function getMembersByIds(
  db: DB,
  chatId: number,
  telegramUserIds: number[],
): MemberRow[] {
  if (telegramUserIds.length === 0) return [];
  const placeholders = telegramUserIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT * FROM members
       WHERE chat_id = ? AND telegram_user_id IN (${placeholders})`,
    )
    .all(chatId, ...telegramUserIds) as MemberRow[];
}

/** Find a chat-scoped member by email (used to map attendees back to users). */
export function getMemberByEmail(
  db: DB,
  chatId: number,
  email: string,
): MemberRow | undefined {
  return db
    .prepare(`SELECT * FROM members WHERE chat_id = ? AND lower(email) = lower(?)`)
    .get(chatId, email) as MemberRow | undefined;
}
