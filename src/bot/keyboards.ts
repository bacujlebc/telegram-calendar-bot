import { InlineKeyboard } from 'grammy';
import { getConfig } from '../config.js';
import type { EventRow } from '../types.js';

/**
 * Inline keyboards. In groups, a Mini App must be opened via a *direct link* URL
 * button (`web_app` buttons are private-chat only — PLAN Decision 1). The chat /
 * event ref travels in `startapp`, which is part of the signed initData.
 *
 * Inline keyboards are identical for every viewer, so management actions can't be
 * shown only to the creator. Instead the roster carries a single "⚙️ Управление"
 * URL button to the Mini App, where the server enforces creator-only access.
 */

function miniAppUrl(startParam: string): string {
  const cfg = getConfig();
  return `https://t.me/${cfg.BOT_USERNAME}/${cfg.WEBAPP_SHORT_NAME}?startapp=${startParam}`;
}

/**
 * "Create event" button → opens the Mini App in create mode for this chat.
 * `threadId` is the forum topic the command was run in (so the event remembers
 * its topic); omitted/undefined in General or non-forum groups.
 */
export function createKeyboard(chatId: number, threadId?: number): InlineKeyboard {
  const startParam = threadId ? `c_${chatId}_${threadId}` : `c_${chatId}`;
  return new InlineKeyboard().url('➕ Создать игру', miniAppUrl(startParam));
}

/** Single management entry → Mini App (`e_<sid>`), creator-only enforced server-side. */
export function manageKeyboard(surrogateId: number): InlineKeyboard {
  return new InlineKeyboard().url('⚙️ Управление', miniAppUrl(`e_${surrogateId}`));
}

/**
 * Live roster keyboard: Join/Leave for everyone, "Создать игру" once enough
 * players have gathered (gathering only), and the management entry. The
 * creator-only gate on "Создать игру"/management is enforced when tapped.
 */
export function rosterKeyboard(event: EventRow, participantCount: number): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('✅ Записаться', `join:${event.id}`)
    .text('🚪 Выписаться', `leave:${event.id}`)
    .row();

  if (event.status === 'gathering' && participantCount >= getConfig().MIN_PLAYERS) {
    kb.text('▶️ Создать игру', `mkgame:${event.id}`).row();
  }

  kb.url('⚙️ Управление', miniAppUrl(`e_${event.id}`));
  return kb;
}
