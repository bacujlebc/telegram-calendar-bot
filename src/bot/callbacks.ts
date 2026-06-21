import type { Bot, Context } from 'grammy';
import type { DB } from '../db/index.js';
import { getBySurrogate } from '../db/events.js';
import { getMembership, safeSend } from '../telegram.js';
import { cancelEvent } from '../events/service.js';
import { renderEventLine, escapeHtml } from '../format.js';
import { getConfig } from '../config.js';
import { confirmCancelKeyboard, eventKeyboard } from './keyboards.js';
import { log } from '../logger.js';
import type { EventRow } from '../types.js';

/**
 * Cancel flow. Buttons are visible to everyone, so authorization (creator or chat
 * admin) is enforced on every tap server-side. Surrogate ids are always resolved
 * scoped to `(chat_id, sid)` to block cross-chat references.
 */

async function loadEvent(ctx: Context, db: DB, sid: number): Promise<EventRow | null> {
  if (!ctx.chat) return null;
  return getBySurrogate(db, ctx.chat.id, sid) ?? null;
}

async function canManage(ctx: Context, event: EventRow): Promise<boolean> {
  if (!ctx.from) return false;
  if (event.creator_telegram_id === ctx.from.id) return true;
  const m = await getMembership(ctx.api, event.chat_id, ctx.from.id);
  return m.isAdmin;
}

export function registerCallbacks(bot: Bot, db: DB): void {
  // Step 1: tap 🗑 Cancel → show Yes/No confirmation.
  bot.callbackQuery(/^cxl:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    const event = await loadEvent(ctx, db, sid);
    if (!event || event.status === 'cancelled') {
      await ctx.answerCallbackQuery({ text: 'Этой игры больше нет.', show_alert: true });
      return;
    }
    if (!(await canManage(ctx, event))) {
      await ctx.answerCallbackQuery({
        text: 'Отменить может только создатель или администратор группы.',
        show_alert: true,
      });
      return;
    }
    await ctx.editMessageReplyMarkup({ reply_markup: confirmCancelKeyboard(sid) });
    await ctx.answerCallbackQuery();
  });

  // Step 2a: confirm → delete in Google + prune locally + notify.
  bot.callbackQuery(/^cxlyes:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    const event = await loadEvent(ctx, db, sid);
    if (!event) {
      await ctx.answerCallbackQuery({ text: 'Этой игры больше нет.', show_alert: true });
      return;
    }
    if (!(await canManage(ctx, event))) {
      await ctx.answerCallbackQuery({
        text: 'Отменить может только создатель или администратор группы.',
        show_alert: true,
      });
      return;
    }
    try {
      await cancelEvent(db, event);
    } catch (err) {
      log.error('cancelEvent failed', { sid, err: String(err) });
      await ctx.answerCallbackQuery({
        text: 'Не удалось отменить. Попробуйте ещё раз.',
        show_alert: true,
      });
      return;
    }
    await ctx.editMessageText(`❌ <s>${escapeHtml(event.title)}</s> — отменено.`, {
      parse_mode: 'HTML',
    });
    await ctx.answerCallbackQuery({ text: 'Игра отменена.' });
    await safeSend(
      db,
      ctx.api,
      event.chat_id,
      `❌ Игра отменена: <b>${escapeHtml(event.title)}</b>`,
      { parse_mode: 'HTML', message_thread_id: event.message_thread_id ?? undefined },
    );
  });

  // Step 2b: keep → restore the normal event buttons.
  bot.callbackQuery(/^cxlno:(\d+)$/, async (ctx) => {
    const sid = Number(ctx.match![1]);
    const event = await loadEvent(ctx, db, sid);
    if (event && event.status !== 'cancelled') {
      await ctx.editMessageText(renderEventLine(db, event, getConfig().TEAM_TIMEZONE), {
        parse_mode: 'HTML',
        reply_markup: eventKeyboard(sid),
      });
    }
    await ctx.answerCallbackQuery({ text: 'Оставлено.' });
  });
}
