// Telegram WebApp SDK bootstrap.
// telegram-web-app.js is loaded (blocking) in <head> before any module runs,
// so window.Telegram.WebApp is always available here.

export const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();

// initData is the raw signed query string we forward to every API call.
export const initData = tg.initData;

// start_param is either "c_<chatId>" (create) or "e_<surrogateId>" (edit).
export const startParam = tg.initDataUnsafe.start_param || '';

// The viewer's own Telegram id — used to pre-check their own participant row.
export const currentUserId = tg.initDataUnsafe.user ? tg.initDataUnsafe.user.id : null;
