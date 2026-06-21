// Shared mutable UI state. ESM imported bindings are read-only, so state is
// exposed through getters/setters rather than exported `let` variables.

import { datePill, startTimeInput, endTimeInput } from '../ui/dom.js';
import { fmtPill, todayYmd, timeStr } from '../datetime.js';

// The selected date as a wall-clock "YYYY-MM-DD" string — source of truth
// (replaces the native <input type="date">).
let selectedDate = '';

// True once the user has typed their own end time — then we stop auto-syncing it.
let endManuallyEdited = false;

export function getSelectedDate() {
  return selectedDate;
}

export function isEndManuallyEdited() {
  return endManuallyEdited;
}

export function setEndManuallyEdited(value) {
  endManuallyEdited = value;
}

/** When the date is today, forbid times earlier than now (soft native hint). */
function applyTimeMin() {
  if (selectedDate === todayYmd()) {
    const m = timeStr(new Date());
    startTimeInput.min = m;
    endTimeInput.min = m;
    return;
  }

  startTimeInput.removeAttribute('min');
  endTimeInput.removeAttribute('min');
}

export function setSelectedDate(ymd) {
  selectedDate = ymd;
  datePill.textContent = fmtPill(ymd);
  applyTimeMin();
}
