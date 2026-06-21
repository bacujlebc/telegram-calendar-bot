// Custom date picker (vanilla, no deps). Apple-Calendar-style: a continuous
// vertical scroll of month sections (current month … +HORIZON_MONTHS). Built
// lazily on first open and rebuilt on each open so "today"/past stay correct.
// On Save it invokes the onSave(ymd) callback supplied to openCalendar.

import { MONTHS, WEEKDAYS } from '../config.js';
import { toYmd, parseYmd, todayYmd, firstWeekdayMon } from '../datetime.js';
import { getSelectedDate } from '../state/formState.js';

const HORIZON_MONTHS = 12; // current month + next 12 are bookable

let calOverlay = null;
let calScroll = null;
let stagedYmd = null;
let onSave = null;

/** Months to render: current month through +HORIZON_MONTHS, as { y, m } (0-based m). */
function getVisibleMonths() {
  const t = new Date();
  return Array.from({ length: HORIZON_MONTHS + 1 }, (_, i) => {
    const d = new Date(t.getFullYear(), t.getMonth() + i, 1);
    return { y: d.getFullYear(), m: d.getMonth() };
  });
}

/** One month section: sticky title + 7-col grid (blank leading cells + days). */
function renderMonthBlock(y, m) {
  const today = todayYmd();
  const section = document.createElement('section');
  section.className = 'cal-month';

  const title = document.createElement('div');
  title.className = 'cal-month-title';
  title.textContent = `${MONTHS[m]} ${y}`;
  section.appendChild(title);

  const grid = document.createElement('div');
  grid.className = 'cal-month-grid';

  // Empty cells before the 1st so day columns line up under ПН…ВС.
  const lead = firstWeekdayMon(y, m);
  for (let i = 0; i < lead; i++) {
    const blank = document.createElement('span');
    blank.className = 'cal-day cal-day--empty';
    grid.appendChild(blank);
  }

  const days = new Date(y, m + 1, 0).getDate();
  for (let d = 1; d <= days; d++) {
    const ymd = toYmd(y, m, d);
    const past = ymd < today; // lexicographic == chronological for YYYY-MM-DD
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className =
      'cal-day' +
      (past ? ' cal-day--disabled' : '') +
      (ymd === today ? ' cal-day--today' : '') +
      (ymd === stagedYmd ? ' cal-day--selected' : '');
    cell.setAttribute('data-ymd', ymd);
    cell.textContent = String(d);
    grid.appendChild(cell);
  }

  section.appendChild(grid);
  return section;
}

function buildScrollableCalendar() {
  calOverlay = document.createElement('div');
  calOverlay.className = 'cal-overlay';
  calOverlay.hidden = true;
  calOverlay.innerHTML =
    '<div class="cal-sheet" role="dialog" aria-modal="true">' +
    '  <div class="cal-head">' +
    '    <div class="cal-title">Дата</div>' +
    '    <button type="button" class="cal-today-btn">Сегодня</button>' +
    '  </div>' +
    '  <div class="cal-weekdays"></div>' +
    '  <div class="cal-scroll"></div>' +
    '  <div class="cal-footer">' +
    '    <button type="button" class="cal-save">Выбрать</button>' +
    '    <button type="button" class="cal-cancel">Отменить</button>' +
    '  </div>' +
    '</div>';
  document.body.appendChild(calOverlay);

  calScroll = calOverlay.querySelector('.cal-scroll');

  const wd = calOverlay.querySelector('.cal-weekdays');
  WEEKDAYS.forEach(function (w) {
    const s = document.createElement('span');
    s.className = 'cal-weekday';
    s.textContent = w;
    wd.appendChild(s);
  });

  // Backdrop tap closes (cancel).
  calOverlay.addEventListener('click', function (e) {
    if (e.target === calOverlay) closeCalendar();
  });
  calOverlay.querySelector('.cal-cancel').addEventListener('click', closeCalendar);
  calOverlay.querySelector('.cal-save').addEventListener('click', function () {
    if (stagedYmd && onSave) onSave(stagedYmd);
    closeCalendar();
  });
  calOverlay.querySelector('.cal-today-btn').addEventListener('click', function () {
    calScroll.scrollTop = 0; // current month is the first section
  });

  // Delegated day selection — update classes in place (keeps scroll position).
  calScroll.addEventListener('click', function (e) {
    const cell = e.target.closest('.cal-day');
    if (!cell) return;
    if (cell.classList.contains('cal-day--empty') || cell.classList.contains('cal-day--disabled')) return;
    const prev = calScroll.querySelector('.cal-day--selected');
    if (prev) prev.classList.remove('cal-day--selected');
    cell.classList.add('cal-day--selected');
    stagedYmd = cell.getAttribute('data-ymd');
  });
}

/** (Re)build the month list so "today"/past stay accurate across opens. */
function fillMonths() {
  calScroll.innerHTML = '';
  for (const { y, m } of getVisibleMonths()) {
    calScroll.appendChild(renderMonthBlock(y, m));
  }
}

function closeCalendar() {
  if (calOverlay) calOverlay.hidden = true;
}

export function openCalendar(onSaveCallback) {
  onSave = onSaveCallback;
  if (!calOverlay) buildScrollableCalendar();

  stagedYmd = getSelectedDate() || null;
  fillMonths();
  calScroll.scrollTop = 0; // current month at the top
  calOverlay.hidden = false;
}
