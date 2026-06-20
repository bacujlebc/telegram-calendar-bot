import { Router } from 'express';
import { z } from 'zod';
import { IANAZone } from 'luxon';
import type { Api } from 'grammy';
import type { DB } from '../../db/index.js';
import { getById } from '../../db/events.js';
import { getCtx, requireChatMember, requireEventEditor, AuthError } from '../auth.js';
import {
  createEvent,
  editEvent,
  toEventDetail,
} from '../../events/service.js';
import { safeSend } from '../../telegram.js';
import { formatForDisplay } from '../../time.js';
import { getConfig } from '../../config.js';
import { escapeHtml } from '../../format.js';
import type { EventRow } from '../../types.js';

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const EventBodySchema = z.object({
  title: z.string().min(1).max(200),
  start: z.string().regex(WALL_CLOCK, 'start must be YYYY-MM-DDTHH:mm'),
  end: z.string().regex(WALL_CLOCK, 'end must be YYYY-MM-DDTHH:mm'),
  tz: z.string().refine((tz) => IANAZone.isValidZone(tz), 'invalid IANA timezone'),
  attendeeUserIds: z.array(z.number().int()).max(100),
  includeMe: z.boolean(),
});

function parseSurrogate(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new AuthError(400, 'Invalid event id');
  return n;
}

function getActiveEvent(db: DB, surrogateId: number): EventRow {
  const event = getById(db, surrogateId);
  if (!event || event.status === 'cancelled') throw new AuthError(404, 'Event not found');
  return event;
}

function mentionName(username: string | undefined, firstName: string | undefined): string {
  // Escaped because this is interpolated into an HTML parse_mode message.
  if (username) return `@${escapeHtml(username)}`;
  return escapeHtml(firstName ?? 'someone');
}

export function eventsRouter(db: DB, api: Api): Router {
  const router = Router();

  // POST /api/events — create (create-mode start_param only).
  router.post('/events', async (req, res, next) => {
    try {
      const { user, startRef } = getCtx(res);
      if (startRef.kind !== 'create') throw new AuthError(400, 'Not in create context');
      const chatId = startRef.chatId;
      await requireChatMember(api, chatId, user.id);

      const body = EventBodySchema.parse(req.body);
      const { surrogateId } = await createEvent(db, {
        chatId,
        creatorId: user.id,
        ...body,
      });

      const event = getById(db, surrogateId)!;
      await safeSend(
        db,
        api,
        chatId,
        `✅ Padel: <b>${escapeHtml(event.title)}</b>\n🗓 ${formatForDisplay(
          event.start_utc,
          getConfig().TEAM_TIMEZONE,
        )}\nadded by ${mentionName(user.username, user.firstName)}`,
        { parse_mode: 'HTML' },
      );

      res.json({ surrogateId });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/events/:sid — prefill for the edit form.
  router.get('/events/:sid', async (req, res, next) => {
    try {
      const { user } = getCtx(res);
      const surrogateId = parseSurrogate(req.params.sid);
      const event = getActiveEvent(db, surrogateId);
      await requireEventEditor(api, event, user.id);
      res.json(toEventDetail(db, event, user.id));
    } catch (err) {
      next(err);
    }
  });

  // PATCH /api/events/:sid — edit via events.patch + If-Match.
  router.patch('/events/:sid', async (req, res, next) => {
    try {
      const { user } = getCtx(res);
      const surrogateId = parseSurrogate(req.params.sid);
      const event = getActiveEvent(db, surrogateId);
      await requireEventEditor(api, event, user.id);

      const body = EventBodySchema.parse(req.body);
      await editEvent(db, event, { ...body, submitterId: user.id });

      const updated = getById(db, surrogateId)!;
      await safeSend(
        db,
        api,
        event.chat_id,
        `✏️ Padel updated: <b>${escapeHtml(updated.title)}</b>\n🗓 ${formatForDisplay(
          updated.start_utc,
          getConfig().TEAM_TIMEZONE,
        )}`,
        { parse_mode: 'HTML' },
      );

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
