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

/** "Create event" button → opens the Mini App in create mode for this chat. */
export function createKeyboard(chatId: number): InlineKeyboard {
  return new InlineKeyboard().url('➕ Create event', miniAppUrl(`c_${chatId}`));
}

/** Per-event row: ✏️ Edit (URL → edit mode) + 🗑 Cancel (callback). */
export function eventKeyboard(surrogateId: number): InlineKeyboard {
  return new InlineKeyboard()
    .url('✏️ Edit', miniAppUrl(`e_${surrogateId}`))
    .text('🗑 Cancel', `cxl:${surrogateId}`);
}

/** Yes/No confirmation for a cancel. */
export function confirmCancelKeyboard(surrogateId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Yes, cancel', `cxlyes:${surrogateId}`)
    .text('↩️ Keep it', `cxlno:${surrogateId}`);
}
