import { InlineKeyboard } from 'grammy';
import { getConfig } from '../config.js';

/**
 * Inline keyboards. In groups, a Mini App must be opened via a *direct link* URL
 * button (`web_app` buttons are private-chat only — PLAN Decision 1). The chat /
 * event ref travels in `startapp`, which is part of the signed initData.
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

/** Per-event row: ✏️ Edit (URL → edit mode) + 🗑 Cancel (callback). */
export function eventKeyboard(surrogateId: number): InlineKeyboard {
  return new InlineKeyboard()
    .url('✏️ Изменить', miniAppUrl(`e_${surrogateId}`))
    .text('🗑 Отменить', `cxl:${surrogateId}`);
}

/** Yes/No confirmation for a cancel. */
export function confirmCancelKeyboard(surrogateId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Да, отменить', `cxlyes:${surrogateId}`)
    .text('↩️ Оставить', `cxlno:${surrogateId}`);
}
