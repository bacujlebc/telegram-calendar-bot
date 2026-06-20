import { Router } from 'express';
import type { Api } from 'grammy';
import type { DB } from '../../db/index.js';
import { getMembersByChat } from '../../db/members.js';
import { getById } from '../../db/events.js';
import { getCtx, requireChatMember, AuthError } from '../auth.js';
import type { ApiMember, StartRef } from '../../types.js';

/** Resolve the chat a request refers to: directly for create, via the event for edit. */
export function resolveChatId(db: DB, ref: StartRef): number {
  if (ref.kind === 'create') return ref.chatId;
  const event = getById(db, ref.surrogateId);
  if (!event) throw new AuthError(404, 'Event not found');
  return event.chat_id;
}

export function membersRouter(db: DB, api: Api): Router {
  const router = Router();

  // GET /api/members → registered members of the request's chat.
  router.get('/members', async (_req, res, next) => {
    try {
      const { user, startRef } = getCtx(res);
      const chatId = resolveChatId(db, startRef);
      await requireChatMember(api, chatId, user.id);
      const members: ApiMember[] = getMembersByChat(db, chatId).map((m) => ({
        telegramUserId: m.telegram_user_id,
        username: m.telegram_username,
        email: m.email,
      }));
      res.json(members);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
