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
  if (!event) throw new AuthError(404, 'Событие не найдено.');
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
      const rows = getMembersByChat(db, chatId);

      // Backfill display names for members registered before names were stored:
      // pull first/last name from Telegram once (best-effort, in parallel).
      const names = await Promise.all(
        rows.map(async (m) => {
          if (m.first_name) return { first: m.first_name, last: m.last_name };
          try {
            const cm = await api.getChatMember(chatId, m.telegram_user_id);
            return { first: cm.user.first_name ?? null, last: cm.user.last_name ?? null };
          } catch {
            return { first: null as string | null, last: null as string | null };
          }
        }),
      );

      const members: ApiMember[] = rows.map((m, i) => ({
        telegramUserId: m.telegram_user_id,
        username: m.telegram_username,
        firstName: names[i]!.first,
        lastName: names[i]!.last,
        email: m.email,
      }));
      res.json(members);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
