// Event form feature: start_param parsing, create/manage defaults, prefill,
// validation, submit (POST create / PATCH edit) and delete (manage mode).
//
// Attendees are NOT picked here anymore — players join via the chat roster
// buttons. The form only sets the schedule. In manage mode (e_<sid>) the creator
// also gets a Delete button; the server enforces creator-only access.

import { EVENT_TITLE } from '../config.js';
import { todayYmd, timeStr, nextHalfHour, plusOneHour } from '../datetime.js';
import { getSelectedDate, setSelectedDate, setEndManuallyEdited } from '../state/formState.js';
import { formTitle, startTimeInput, endTimeInput, endError, submitBtn, deleteBtn } from '../ui/dom.js';
import { showError, hideError } from '../ui/feedback.js';
import { apiFetch } from '../api/client.js';
import { tg } from '../telegram.js';

export function parseStartParam(param) {
  if (!param) return null;

  if (param.startsWith('c_')) {
    // "c_<chatId>" or "c_<chatId>_<threadId>" (forum topic). The thread id is
    // only used server-side (read from initData); here we just need the chatId.
    const m = /^c_(-?\d+)(?:_\d+)?$/.exec(param);
    if (!m) return null;
    return { mode: 'create', chatId: m[1] };
  }

  if (param.startsWith('e_')) {
    const id = parseInt(param.slice(2), 10);
    if (!Number.isFinite(id) || id <= 0) return null;
    return { mode: 'edit', surrogateId: id };
  }

  return null;
}

export function setCreateDefaults() {
  setSelectedDate(todayYmd());
  startTimeInput.value = timeStr(nextHalfHour());
  endTimeInput.value = plusOneHour(getSelectedDate(), startTimeInput.value);
}

export async function prefillForm(surrogateId) {
  const event = await apiFetch(`/api/events/${surrogateId}`);
  // event.start / event.end are wall-clock "YYYY-MM-DDTHH:mm".
  setSelectedDate((event.start || '').slice(0, 10));
  startTimeInput.value = (event.start || '').slice(11, 16);
  endTimeInput.value = (event.end || '').slice(11, 16);
  setEndManuallyEdited(true); // don't auto-rewrite a saved end time
}

export function renderForm(mode) {
  const isEdit = mode === 'edit';
  formTitle.textContent = isEdit ? 'Управление игрой' : 'Новая игра';
  submitBtn.textContent = isEdit ? 'Сохранить' : 'Создать';
  deleteBtn.hidden = !isEdit;
}

export function validateDates() {
  endError.hidden = true;

  const selectedDate = getSelectedDate();
  if (!selectedDate || !startTimeInput.value || !endTimeInput.value) return true;

  const start = new Date(`${selectedDate}T${startTimeInput.value}`);
  const end = new Date(`${selectedDate}T${endTimeInput.value}`);
  if (start.getTime() < Date.now()) {
    endError.textContent = 'Нельзя выбрать прошедшее время.';
    endError.hidden = false;
    return false;
  }

  if (!(start < end)) {
    endError.textContent = 'Конец должен быть позже начала.';
    endError.hidden = false;
    return false;
  }

  return true;
}

export async function handleSubmit(e, context) {
  e.preventDefault();
  hideError();

  if (!validateDates()) return;

  submitBtn.disabled = true;

  const selectedDate = getSelectedDate();
  const body = {
    title: EVENT_TITLE,
    start: `${selectedDate}T${startTimeInput.value}`,
    end:   `${selectedDate}T${endTimeInput.value}`,
    tz:    Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  try {
    if (context.mode === 'create') {
      await apiFetch('/api/events', { method: 'POST', body: JSON.stringify(body) });
    } else {
      await apiFetch(`/api/events/${context.surrogateId}`, {
        method: 'PATCH',
        body:   JSON.stringify(body),
      });
    }
    tg.close();
  } catch (err) {
    showError(err.message || 'Что-то пошло не так. Попробуйте ещё раз.');
    submitBtn.disabled = false;
  }
}

export function handleDelete(context) {
  if (context.mode !== 'edit') return;

  tg.showConfirm('Удалить эту игру?', async (confirmed) => {
    if (!confirmed) return;

    hideError();
    deleteBtn.disabled = true;
    try {
      await apiFetch(`/api/events/${context.surrogateId}`, { method: 'DELETE' });
      tg.close();
    } catch (err) {
      showError(err.message || 'Не удалось удалить. Попробуйте ещё раз.');
      deleteBtn.disabled = false;
    }
  });
}
