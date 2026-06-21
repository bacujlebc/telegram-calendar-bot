import {
  validate,
  parse,
  isExpiredError,
  isSignatureInvalidError,
  isSignatureMissingError,
} from '@telegram-apps/init-data-node';
import type { Request, Response, NextFunction } from 'express';
import type { Api } from 'grammy';
import { getConfig } from '../config.js';
import { getMembership } from '../telegram.js';
import type { DB } from '../db/index.js';
import type { EventRow, StartRef, TelegramUser } from '../types.js';

/**
 * The API trust boundary. On EVERY request we:
 *   1. verify the initData HMAC + a strict auth_date max-age (via the library's
 *      `expiresIn`) → a trusted user id;
 *   2. parse the `start_param` ref carried *inside* the signed initData;
 *   3. authorize against the live chat membership (getChatMember).
 * A forged `start_param` cannot grant access because the user must actually be a
 * member/creator of the referenced chat.
 */

export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/**
 * Parse the `start_param` ref:
 *   `c_<chatId>` or `c_<chatId>_<threadId>` (create, optional forum topic)
 *   `e_<surrogateId>` (edit).
 */
export function parseStartParam(raw: string | undefined): StartRef {
  if (!raw) throw new AuthError(400, 'Missing start_param');
  const create = /^c_(-?\d+)(?:_(\d+))?$/.exec(raw);
  if (create) {
    const ref: StartRef = { kind: 'create', chatId: Number(create[1]) };
    if (create[2]) ref.threadId = Number(create[2]);
    return ref;
  }
  const edit = /^e_(\d+)$/.exec(raw);
  if (edit) return { kind: 'edit', surrogateId: Number(edit[1]) };
  throw new AuthError(400, `Malformed start_param: ${raw}`);
}

export type VerifiedContext = { user: TelegramUser; startRef: StartRef };

/**
 * Verify the `Authorization: tma <initData>` header. Throws AuthError(401) on any
 * signature/expiry failure. Returns the trusted user + parsed start_param ref.
 */
export function verifyInitData(authHeader: string | undefined): VerifiedContext {
  const [scheme, data = ''] = (authHeader ?? '').split(' ');
  if (scheme !== 'tma' || data === '') {
    throw new AuthError(401, 'Missing or malformed Authorization header');
  }

  const cfg = getConfig();
  try {
    validate(data, cfg.BOT_TOKEN, { expiresIn: cfg.INITDATA_MAX_AGE_SECONDS });
  } catch (err) {
    if (isExpiredError(err)) throw new AuthError(401, 'initData expired');
    if (isSignatureInvalidError(err) || isSignatureMissingError(err)) {
      throw new AuthError(401, 'initData signature invalid');
    }
    throw new AuthError(401, 'initData validation failed');
  }

  const parsed = parse(data);
  if (!parsed.user) throw new AuthError(401, 'initData has no user');

  const user: TelegramUser = {
    id: parsed.user.id,
    username: parsed.user.username,
    firstName: parsed.user.first_name,
    lastName: parsed.user.last_name,
  };
  return { user, startRef: parseStartParam(parsed.start_param) };
}

/** Express middleware: verifies initData and stows the context on res.locals. */
export function initDataAuth(req: Request, res: Response, next: NextFunction): void {
  try {
    res.locals.ctx = verifyInitData(req.header('authorization') ?? undefined);
    next();
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  }
}

export function getCtx(res: Response): VerifiedContext {
  const ctx = res.locals.ctx as VerifiedContext | undefined;
  if (!ctx) throw new AuthError(401, 'Unauthenticated');
  return ctx;
}

/** Require the user to be present in `chatId` (member, restricted, or admin). */
export async function requireChatMember(
  api: Api,
  chatId: number,
  userId: number,
): Promise<void> {
  const m = await getMembership(api, chatId, userId);
  if (!m.isMember) throw new AuthError(403, 'Вы не участник этого чата.');
}

/**
 * Require the user to be allowed to edit/cancel `event`: either its creator or an
 * admin of the event's chat. Membership is resolved live so a demoted admin
 * loses access immediately.
 */
export async function requireEventEditor(
  api: Api,
  event: EventRow,
  userId: number,
): Promise<void> {
  if (event.creator_telegram_id === userId) return;
  const m = await getMembership(api, event.chat_id, userId);
  if (!m.isAdmin) {
    throw new AuthError(403, 'Это может сделать только создатель события или администратор чата.');
  }
}

/** Re-export for routes that need DB-typed helpers without a circular import. */
export type { DB };
