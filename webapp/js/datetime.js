// Wall-clock date/time helpers. No timezone math and no DOM access here —
// the backend converts wall-clock to a UTC instant using TEAM_TIMEZONE.

import { MONTHS_SHORT } from './config.js';

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Build "YYYY-MM-DD" from numeric parts (month is 0-based). */
export function toYmd(y, m, d) {
  return `${y}-${pad2(m + 1)}-${pad2(d)}`;
}

/** Parse "YYYY-MM-DD" → { y, m (0-based), d }. */
export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m: m - 1, d };
}

/** "YYYY-MM-DD" → "20 июн. 2026" for the pill label. */
export function fmtPill(ymd) {
  if (!ymd) return 'Выберите дату';

  const { y, m, d } = parseYmd(ymd);
  return `${d} ${MONTHS_SHORT[m]} ${y}`;
}

/** Today as "YYYY-MM-DD" in the device's local zone. */
export function todayYmd() {
  const t = new Date();
  return toYmd(t.getFullYear(), t.getMonth(), t.getDate());
}

/** Local HH:mm for a Date. */
export function timeStr(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Now, rounded up to the next half hour. */
export function nextHalfHour() {
  const d = new Date();
  d.setSeconds(0, 0);
  const m = d.getMinutes();
  d.setMinutes(m <= 30 ? (m === 0 ? 0 : 30) : 60);
  return d;
}

/** Given a YYYY-MM-DD date + a HH:mm time, return HH:mm one hour later. */
export function plusOneHour(date, time) {
  const base = new Date(`${date}T${time}`);
  if (isNaN(base.getTime())) return time;

  base.setHours(base.getHours() + 1);
  return timeStr(base);
}

/** Mon-first weekday index (Пн=0 … Вс=6) of the 1st of (y, m). */
export function firstWeekdayMon(y, m) {
  return (new Date(y, m, 1).getDay() + 6) % 7;
}
