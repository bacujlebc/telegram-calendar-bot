import type { Bot, Context } from 'grammy';
import type { DB } from '../db/index.js';
import { upsertMember, getMember } from '../db/members.js';
import { getUpcomingByChat, getUpcomingForAttendee } from '../db/events.js';
import { getConfig } from '../config.js';
import { nowIso } from '../time.js';
import { isBotAdmin } from '../telegram.js';
import { renderEventLine, escapeHtml } from '../format.js';
import { createKeyboard, eventKeyboard } from './keyboards.js';
import type { EventRow } from '../types.js';

// Excludes whitespace, @, and HTML-significant chars (<>"') so a registered email
// can never carry markup into the bot's HTML-parse-mode replies. Exported for tests.
export const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

const HELP = [
  '🎾 <b>Padel Calendar Bot</b>',
  '',
  'Plan padel matches and sync them to a shared Google Calendar.',
  '',
  '<b>First, register your Google email</b> so you can be invited:',
  '<code>/register you@gmail.com</code>',
  '',
  '<b>Commands</b>',
  '/create — create a new match (opens a form)',
  '/myevents — matches you are invited to',
  '/allevents — all upcoming team matches',
  '/register &lt;email&gt; — set your Google email',
  '',
  '⚠️ The bot must be a <b>group admin</b> to work.',
].join('\n');

async function warnIfNotAdmin(ctx: Context): Promise<boolean> {
  if (!ctx.chat || ctx.chat.type === 'private') return true;
  const ok = await isBotAdmin(ctx.api, ctx.me.id, ctx.chat.id);
  if (!ok) {
    await ctx.reply(
      '⚠️ I need to be a <b>group admin</b> to manage events (read members, post, delete prompts). ' +
        'Please promote me, then try again.',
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
      reply_markup: eventKeyboard(event.id),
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
      await ctx.reply('Usage: /register you@gmail.com');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      await ctx.reply('That does not look like a valid email. Try: /register you@gmail.com');
      return;
    }
    upsertMember(db, {
      chatId: ctx.chat.id,
      telegramUserId: ctx.from.id,
      username: ctx.from.username ?? null,
      email,
      nowIso: nowIso(),
    });
    await ctx.reply(
      `✅ Registered <code>${escapeHtml(email)}</code>. You can now be invited to matches.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.command('create', async (ctx) => {
    if (!ctx.chat) return;
    if (ctx.chat.type === 'private') {
      await ctx.reply('Add me to your team group and run /create there.');
      return;
    }
    if (!(await warnIfNotAdmin(ctx))) return;
    await ctx.reply('Tap to create a new padel match:', {
      reply_markup: createKeyboard(ctx.chat.id),
    });
  });

  bot.command('myevents', async (ctx) => {
    if (!ctx.chat || !ctx.from) return;
    const me = getMember(db, ctx.chat.id, ctx.from.id);
    if (!me) {
      await ctx.reply('Register first with /register you@gmail.com to see your matches.');
      return;
    }
    const events = getUpcomingForAttendee(db, ctx.chat.id, me.email, nowIso());
    await renderList(ctx, db, events, 'You have no upcoming matches.');
  });

  bot.command('allevents', async (ctx) => {
    if (!ctx.chat) return;
    const events = getUpcomingByChat(db, ctx.chat.id, nowIso());
    await renderList(ctx, db, events, 'No upcoming matches for this group.');
  });
}

/** Register the slash-command menu shown in Telegram clients. */
export async function publishCommandMenu(bot: Bot): Promise<void> {
  await bot.api.setMyCommands([
    { command: 'create', description: 'Create a new padel match' },
    { command: 'myevents', description: 'Matches you are invited to' },
    { command: 'allevents', description: 'All upcoming team matches' },
    { command: 'register', description: 'Set your Google email' },
    { command: 'help', description: 'How this bot works' },
  ]);
}
