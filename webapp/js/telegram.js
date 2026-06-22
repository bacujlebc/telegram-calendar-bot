// Telegram WebApp SDK bootstrap.
// telegram-web-app.js is loaded (blocking) in <head> before any module runs,
// so window.Telegram.WebApp is always available here.

export const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();

// initData is the raw signed query string we forward to every API call.
export const initData = tg.initData;

// start_param is either "c_<chatId>" (create) or "e_<surrogateId>" (edit/manage).
export const startParam = tg.initDataUnsafe.start_param || '';
