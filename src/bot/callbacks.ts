import type { Bot, Context } from 'grammy';
import type { DB } from '../db/index.js';
import { getBySurrogate } from '../db/events.js';
import { addParticipant, removeParticipant, isParticipant, countParticipants } from '../db/participants.js';
import { promoteToGame, syncGameRoster, cancelEvent, NotEnoughPlayersError } from '../events/service.js';
import { repostRoster, deleteRosterMessage, withEventLock } from '../events/roster.js';
import { getConfig } from '../config.js';
import { nowIso } from '../time.js';
import { log } from '../logger.js';
import type { EventRow, ParticipantIdentity } from '../types.js';

/**
 * Roster callbacks. Buttons are visible to everyone, so the creator-only gate on
 * "Создать игру" is enforced on tap. Join/leave is open to any chat member. All
 * read-modify-repost work runs under a per-event lock (grammY is concurrent).
 * Surrogate ids are resolved scoped to `(chat_id, sid)` to block cross-chat refs.
 */

function loadEvent(ctx: Context, db: DB, sid: number): EventRow | null {
  if (!ctx.chat) return null;
  return getBySurrogate(db, ctx.chat.id, sid) ?? null;
}

function identityOf(ctx: Context): ParticipantIdentity | null {
  if (!ctx.from) return null;
  return {
    id: ctx.from.id,
    username: ctx.from.username ?? null,
    firstName: ctx.from.first_name ?? null,
    lastName: ctx.from.last_name ?? null,
  };
}

export function registerCallbacks(bot: Bot, db: DB): void {
  // Записаться — join the roster.
  bot.callbackQuery(/^join:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    await withEventLock(sid, async () => {
      const who = identityOf(ctx);
      const event = loadEvent(ctx, db, sid);
      if (!event || event.status === 'cancelled' || !who) {
        await ctx.answerCallbackQuery({ text: 'Этой игры больше нет.', show_alert: true });
        return;
      }
      if (isParticipant(db, event.id, who.id)) {
        await ctx.answerCallbackQuery({ text: 'Вы уже в составе 😎' });
        return;
      }

      addParticipant(db, event.id, who, nowIso());
      if (event.status === 'active') {
        try {
          await syncGameRoster(db, event);
        } catch (err) {
          log.error('syncGameRoster (join) failed', { sid, err: String(err) });
        }
      }
      await repostRoster(db, ctx.api, event.id, { silent: true });
      await ctx.answerCallbackQuery({ text: 'Записал вас в состав 🎾' });
    });
  });

  // Выписаться — leave the roster. An empty gathering self-destructs.
  bot.callbackQuery(/^leave:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    await withEventLock(sid, async () => {
      const event = loadEvent(ctx, db, sid);
      if (!event || event.status === 'cancelled' || !ctx.from) {
        await ctx.answerCallbackQuery({ text: 'Этой игры больше нет.', show_alert: true });
        return;
      }
      if (!isParticipant(db, event.id, ctx.from.id)) {
        await ctx.answerCallbackQuery({ text: 'Вас и так нет в составе 😉' });
        return;
      }

      removeParticipant(db, event.id, ctx.from.id);

      // Last player out of a gathering → the game never happened: clean it up.
      if (event.status === 'gathering' && countParticipants(db, event.id) === 0) {
        await deleteRosterMessage(db, ctx.api, event.id);
        await cancelEvent(db, event);
        await ctx.answerCallbackQuery({ text: 'Вы вышли. Игра удалена — никого не осталось.' });
        return;
      }

      if (event.status === 'active') {
        try {
          await syncGameRoster(db, event);
        } catch (err) {
          log.error('syncGameRoster (leave) failed', { sid, err: String(err) });
        }
      }
      await repostRoster(db, ctx.api, event.id, { silent: true });
      await ctx.answerCallbackQuery({ text: 'Вы вышли из состава 🚪' });
    });
  });

  // Создать игру — promote to the calendar (creator-only, ≥ MIN_PLAYERS).
  bot.callbackQuery(/^mkgame:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    await withEventLock(sid, async () => {
      const event = loadEvent(ctx, db, sid);
      if (!event || event.status === 'cancelled' || !ctx.from) {
        await ctx.answerCallbackQuery({ text: 'Этой игры больше нет.', show_alert: true });
        return;
      }
      if (event.creator_telegram_id !== ctx.from.id) {
        await ctx.answerCallbackQuery({ text: 'Создать игру может только создатель.', show_alert: true });
        return;
      }
      if (event.status !== 'gathering') {
        await ctx.answerCallbackQuery({ text: 'Игра уже создана.' });
        return;
      }

      try {
        await promoteToGame(db, event, getConfig().MIN_PLAYERS);
      } catch (err) {
        if (err instanceof NotEnoughPlayersError) {
          await ctx.answerCallbackQuery({ text: err.message, show_alert: true });
          return;
        }
        log.error('promoteToGame failed', { sid, err: String(err) });
        await ctx.answerCallbackQuery({
          text: 'Не удалось создать игру. Попробуйте ещё раз через минуту.',
          show_alert: true,
        });
        await repostRoster(db, ctx.api, event.id, { silent: true });
        return;
      }

      // Promotion is a high-signal moment — let it ping the group.
      await repostRoster(db, ctx.api, event.id);
      await ctx.answerCallbackQuery({ text: 'Игра создана ✅' });
    });
  });
}
