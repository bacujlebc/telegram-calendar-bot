import { Router } from 'express';
import { z } from 'zod';
import { IANAZone } from 'luxon';
import type { Api } from 'grammy';
import type { DB } from '../../db/index.js';
import { getById } from '../../db/events.js';
import { getCtx, requireChatMember, requireEventCreator, AuthError } from '../auth.js';
import { createGathering, editEventSchedule, cancelEvent, toEventDetail } from '../../events/service.js';
import { repostRoster, deleteRosterMessage, withEventLock } from '../../events/roster.js';
import { safeSend, topicThreadId } from '../../telegram.js';
import { escapeHtml } from '../../format.js';
import type { EventRow, TelegramUser } from '../../types.js';

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// Attendees are no longer picked here — players join via the chat roster buttons.
const EventBodySchema = z.object({
  title: z.string().min(1).max(200),
  start: z.string().regex(WALL_CLOCK, 'start must be YYYY-MM-DDTHH:mm'),
  end: z.string().regex(WALL_CLOCK, 'end must be YYYY-MM-DDTHH:mm'),
  tz: z.string().refine((tz) => IANAZone.isValidZone(tz), 'invalid IANA timezone'),
});

function parseSurrogate(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new AuthError(400, 'Invalid event id');
  return n;
}

function getLiveEvent(db: DB, surrogateId: number): EventRow {
  const event = getById(db, surrogateId);
  if (!event || event.status === 'cancelled') throw new AuthError(404, 'Событие не найдено.');
  return event;
}

function creatorIdentity(user: TelegramUser) {
  return {
    id: user.id,
    username: user.username ?? null,
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
  };
}

export function eventsRouter(db: DB, api: Api): Router {
  const router = Router();

  // POST /api/events — create a gathering (any chat member). Creator auto-joins.
  router.post('/events', async (req, res, next) => {
    try {
      const { user, startRef } = getCtx(res);
      if (startRef.kind !== 'create') throw new AuthError(400, 'Not in create context');
      const chatId = startRef.chatId;
      await requireChatMember(api, chatId, user.id);

      const body = EventBodySchema.parse(req.body);
      const { surrogateId } = createGathering(db, {
        chatId,
        creator: creatorIdentity(user),
        messageThreadId: startRef.threadId ?? null,
        ...body,
      });

      await repostRoster(db, api, surrogateId);
      res.json({ surrogateId });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/events/:sid — management prefill (creator only).
  router.get('/events/:sid', async (req, res, next) => {
    try {
      const { user } = getCtx(res);
      const surrogateId = parseSurrogate(req.params.sid);
      const event = getLiveEvent(db, surrogateId);
      await requireEventCreator(event, user.id);
      res.json(toEventDetail(event));
    } catch (err) {
      next(err);
    }
  });

  // PATCH /api/events/:sid — edit the schedule (creator only).
  router.patch('/events/:sid', async (req, res, next) => {
    try {
      const { user } = getCtx(res);
      const surrogateId = parseSurrogate(req.params.sid);
      const event = getLiveEvent(db, surrogateId);
      await requireEventCreator(event, user.id);

      const body = EventBodySchema.parse(req.body);
      await withEventLock(surrogateId, async () => {
        await editEventSchedule(db, event, body);
        await repostRoster(db, api, surrogateId);
      });

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/events/:sid — delete the event (creator only).
  router.delete('/events/:sid', async (req, res, next) => {
    try {
      const { user } = getCtx(res);
      const surrogateId = parseSurrogate(req.params.sid);
      const event = getLiveEvent(db, surrogateId);
      await requireEventCreator(event, user.id);

      await withEventLock(surrogateId, async () => {
        await deleteRosterMessage(db, api, surrogateId);
        await cancelEvent(db, event);
      });

      await safeSend(db, api, event.chat_id, `❌ Игра удалена: <b>${escapeHtml(event.title)}</b>`, {
        parse_mode: 'HTML',
        message_thread_id: topicThreadId(event.message_thread_id),
      });

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
