import type { DB } from './index.js';
import type { ChatRow } from '../types.js';

/**
 * Tracks which chats the bot is active in. Set inactive on a 403 (kicked /
 * blocked) or `my_chat_member` removal so the scheduler skips them; reactivate
 * on re-add.
 */

export function upsertChat(db: DB, chatId: number, nowIso: string): void {
  db.prepare(
    `INSERT INTO chats (chat_id, is_active, updated_at)
     VALUES (?, 1, ?)
     ON CONFLICT(chat_id) DO UPDATE SET updated_at = excluded.updated_at`,
  ).run(chatId, nowIso);
}

export function setActive(
  db: DB,
  chatId: number,
  active: boolean,
  nowIso: string,
): void {
  db.prepare(
    `INSERT INTO chats (chat_id, is_active, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       is_active = excluded.is_active,
       updated_at = excluded.updated_at`,
  ).run(chatId, active ? 1 : 0, nowIso);
}

export function isActive(db: DB, chatId: number): boolean {
  const row = db
    .prepare(`SELECT is_active FROM chats WHERE chat_id = ?`)
    .get(chatId) as Pick<ChatRow, 'is_active'> | undefined;
  // Unknown chats default to active (we may not have recorded them yet).
  return row === undefined ? true : row.is_active === 1;
}

export function getActiveChats(db: DB): number[] {
  const rows = db
    .prepare(`SELECT chat_id FROM chats WHERE is_active = 1`)
    .all() as Array<Pick<ChatRow, 'chat_id'>>;
  return rows.map((r) => r.chat_id);
}
