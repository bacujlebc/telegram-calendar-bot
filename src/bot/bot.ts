import { Bot, GrammyError, HttpError } from 'grammy';
import type { DB } from '../db/index.js';
import { getConfig } from '../config.js';
import { upsertChat, setActive } from '../db/chats.js';
import { refreshIdentity } from '../db/members.js';
import { nowIso } from '../time.js';
import { log } from '../logger.js';
import { registerCommands, publishCommandMenu } from './commands.js';
import { registerCallbacks } from './callbacks.js';

/**
 * Builds the grammY bot: activity-tracking middleware, command + callback
 * handlers, membership tracking, and a top-level error handler. Long-polling is
 * started by the caller (index.ts) so boot order stays explicit.
 */
export function createBot(db: DB): Bot {
  const bot = new Bot(getConfig().BOT_TOKEN);

  // On every group interaction: keep the chat marked active (so the scheduler
  // targets it) and refresh the (stale-prone) username for known members.
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== 'private') {
      upsertChat(db, ctx.chat.id, nowIso());
      if (ctx.from) {
        refreshIdentity(
          db,
          ctx.chat.id,
          ctx.from.id,
          ctx.from.username ?? null,
          ctx.from.first_name ?? null,
          ctx.from.last_name ?? null,
        );
      }
    }
    await next();
  });

  registerCommands(bot, db);
  registerCallbacks(bot, db);

  // Track being added to / removed from groups.
  bot.on('my_chat_member', async (ctx) => {
    const status = ctx.myChatMember.new_chat_member.status;
    const chatId = ctx.chat.id;
    const removed = status === 'left' || status === 'kicked';
    setActive(db, chatId, !removed, nowIso());
    log.info('my_chat_member', { chatId, status });
  });

  bot.catch((err) => {
    const ctx = err.ctx;
    const e = err.error;
    if (e instanceof GrammyError) {
      log.error('grammy.api_error', {
        update: ctx.update.update_id,
        code: e.error_code,
        desc: e.description,
      });
      // A 403 inside an update means we lost access to that chat.
      if (e.error_code === 403 && ctx.chat) {
        setActive(db, ctx.chat.id, false, nowIso());
      }
    } else if (e instanceof HttpError) {
      log.error('grammy.network_error', { err: String(e) });
    } else {
      log.error('grammy.unknown_error', { err: e instanceof Error ? e.stack : String(e) });
    }
  });

  return bot;
}

export { publishCommandMenu };
