import { Api, GrammyError } from 'grammy';
import type { ChatMember } from 'grammy/types';
import type { DB } from './db/index.js';
import { setActive } from './db/chats.js';
import { getConfig } from './config.js';
import { nowIso } from './time.js';
import { log } from './logger.js';

/**
 * Resolve which forum topic a padel message should go to: a configured fixed
 * topic (`PADEL_TOPIC_ID`) wins over the event's own topic (where /create ran);
 * with neither, the message goes to the General topic (`undefined`).
 */
export function topicThreadId(eventThreadId: number | null): number | undefined {
  return getConfig().PADEL_TOPIC_ID ?? eventThreadId ?? undefined;
}

/**
 * Thin Telegram helpers shared by the bot, the API authorizer, and the
 * scheduler. The whole authorization model relies on `getChatMember`, which only
 * returns *other* members reliably when the bot is an administrator (see PLAN
 * Decision 3) — so callers must handle the not-admin / lookup-failure path.
 */

const PRESENT: ReadonlySet<ChatMember['status']> = new Set([
  'creator',
  'administrator',
  'member',
  'restricted',
]);
const ADMIN: ReadonlySet<ChatMember['status']> = new Set(['creator', 'administrator']);

export type Membership = {
  /** Raw Telegram status, or 'left' if the lookup failed / user not present. */
  status: ChatMember['status'];
  /** Present in the chat (can use /create and lists). */
  isMember: boolean;
  /** Chat admin or creator (can edit/cancel anyone's events). */
  isAdmin: boolean;
};

const DENIED: Membership = { status: 'left', isMember: false, isAdmin: false };

/**
 * Resolve a user's membership in a chat. Never throws — a failed lookup (bot not
 * admin, user unknown, network) denies access rather than crashing the request.
 */
export async function getMembership(
  api: Api,
  chatId: number,
  userId: number,
): Promise<Membership> {
  try {
    const m = await api.getChatMember(chatId, userId);
    return {
      status: m.status,
      isMember: PRESENT.has(m.status),
      isAdmin: ADMIN.has(m.status),
    };
  } catch (err) {
    log.warn('getChatMember failed (denying)', {
      chatId,
      userId,
      err: err instanceof GrammyError ? err.description : String(err),
    });
    return DENIED;
  }
}

/** Is the bot itself an administrator in this chat? */
export async function isBotAdmin(api: Api, botId: number, chatId: number): Promise<boolean> {
  try {
    const m = await api.getChatMember(chatId, botId);
    return ADMIN.has(m.status);
  } catch {
    return false;
  }
}

export function isForbiddenError(err: unknown): boolean {
  return err instanceof GrammyError && err.error_code === 403;
}

/**
 * Send a message, tolerating a 403 (bot kicked/blocked) by marking the chat
 * inactive so the scheduler stops targeting it. Returns true on success.
 */
export async function safeSend(
  db: DB,
  api: Api,
  chatId: number,
  text: string,
  extra?: Parameters<Api['sendMessage']>[2],
): Promise<boolean> {
  try {
    await api.sendMessage(chatId, text, extra);
    return true;
  } catch (err) {
    if (isForbiddenError(err)) {
      log.warn('send 403 — marking chat inactive', { chatId });
      setActive(db, chatId, false, nowIso());
      return false;
    }
    log.error('sendMessage failed', { chatId, err: String(err) });
    return false;
  }
}
