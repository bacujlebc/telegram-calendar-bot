import type { Bot, Context } from 'grammy';
import type { DB } from '../db/index.js';
import { upsertMember } from '../db/members.js';
import { getUpcomingByChat } from '../db/events.js';
import { getUpcomingForParticipant } from '../db/participants.js';
import { getConfig } from '../config.js';
import { nowIso } from '../time.js';
import { isBotAdmin } from '../telegram.js';
import { renderEventLine, escapeHtml } from '../format.js';
import { createKeyboard, manageKeyboard } from './keyboards.js';
import type { EventRow } from '../types.js';

// Excludes whitespace, @, and HTML-significant chars (<>"') so a registered email
// can never carry markup into the bot's HTML-parse-mode replies. Exported for tests.
export const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

const HELP = [
  '🎾 <b>Падел-календарь</b>',
  '',
  'Создавайте игры и набирайте состав прямо в чате кнопками «Записаться».',
  'Когда наберётся достаточно игроков, создатель жмёт «Создать игру» — и она',
  'появляется в общем Google-календаре.',
  '',
  '<b>Хотите запись в календаре и приглашение на почту?</b> Укажите свой Google-email:',
  '<code>/register you@gmail.com</code> (необязательно — без него вы всё равно в составе).',
  '',
  '<b>Команды</b>',
  '/create — создать игру (откроется форма даты и времени)',
  '/myevents — игры, где вы записаны',
  '/allevents — все ближайшие игры команды',
  '/register &lt;email&gt; — указать ваш Google-email',
  '',
  '⚠️ Бот должен быть <b>администратором группы</b>.',
].join('\n');

async function warnIfNotAdmin(ctx: Context): Promise<boolean> {
  if (!ctx.chat || ctx.chat.type === 'private') return true;
  const ok = await isBotAdmin(ctx.api, ctx.me.id, ctx.chat.id);
  if (!ok) {
    await ctx.reply(
      '⚠️ Мне нужны права <b>администратора группы</b>, чтобы управлять играми ' +
        '(читать участников, публиковать сообщения, удалять). Повысьте меня и попробуйте снова.',
      { parse_mode: 'HTML' },
    );
  }
  return ok;
}

async function renderList(ctx: Context, db: DB, events: EventRow[], empty: string): Promise<void> {
  if (events.length === 0) {
    await ctx.reply(empty);
    return;
  }
  const tz = getConfig().TEAM_TIMEZONE;
  for (const event of events) {
    await ctx.reply(renderEventLine(db, event, tz), {
      parse_mode: 'HTML',
      reply_markup: manageKeyboard(event.id),
    });
  }
}

export function registerCommands(bot: Bot, db: DB): void {
  bot.command(['start', 'help'], async (ctx) => {
    await ctx.reply(HELP, { parse_mode: 'HTML' });
    if (ctx.chat && ctx.chat.type !== 'private') await warnIfNotAdmin(ctx);
  });

  bot.command('register', async (ctx) => {
    if (!ctx.chat || !ctx.from) return;
    const email = (ctx.match ?? '').toString().trim();
    if (!email) {
      await ctx.reply('Использование: /register you@gmail.com');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      await ctx.reply('Это не похоже на email. Пример: /register you@gmail.com');
      return;
    }
    upsertMember(db, {
      chatId: ctx.chat.id,
      telegramUserId: ctx.from.id,
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
      email,
      nowIso: nowIso(),
    });
    await ctx.reply(
      `✅ Email <code>${escapeHtml(email)}</code> сохранён. Теперь вас можно приглашать на игры.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.command('create', async (ctx) => {
    if (!ctx.chat) return;
    if (ctx.chat.type === 'private') {
      await ctx.reply('Добавьте меня в группу команды и выполните /create там.');
      return;
    }
    if (!(await warnIfNotAdmin(ctx))) return;
    await ctx.reply('Нажмите, чтобы создать игру:', {
      reply_markup: createKeyboard(ctx.chat.id, ctx.message?.message_thread_id),
    });
  });

  bot.command('myevents', async (ctx) => {
    if (!ctx.chat || !ctx.from) return;
    const events = getUpcomingForParticipant(db, ctx.chat.id, ctx.from.id, nowIso());
    await renderList(ctx, db, events, 'У вас нет ближайших игр.');
  });

  bot.command('allevents', async (ctx) => {
    if (!ctx.chat) return;
    const events = getUpcomingByChat(db, ctx.chat.id, nowIso());
    await renderList(ctx, db, events, 'В этой группе нет ближайших игр.');
  });
}

/** Register the slash-command menu shown in Telegram clients. */
export async function publishCommandMenu(bot: Bot): Promise<void> {
  await bot.api.setMyCommands([
    { command: 'create', description: 'Создать игру' },
    { command: 'myevents', description: 'Игры, где вы записаны' },
    { command: 'allevents', description: 'Все ближайшие игры команды' },
    { command: 'register', description: 'Указать ваш Google-email' },
    { command: 'help', description: 'Как работает бот' },
  ]);
}
