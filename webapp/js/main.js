// Entry point. Orchestrates startup and wires the cross-feature interactions
// (this is the only module that knows about more than one feature).

import { startParam } from './telegram.js';
import { plusOneHour } from './datetime.js';
import { datePill, form, startTimeInput, endTimeInput, deleteBtn } from './ui/dom.js';
import { setLoading, showForm, showError } from './ui/feedback.js';
import {
  getSelectedDate,
  setSelectedDate,
  isEndManuallyEdited,
  setEndManuallyEdited,
} from './state/formState.js';
import { openCalendar } from './features/calendar.js';
import {
  parseStartParam,
  setCreateDefaults,
  prefillForm,
  renderForm,
  validateDates,
  handleSubmit,
  handleDelete,
} from './features/form.js';

async function init() {
  const context = parseStartParam(startParam);
  if (!context) {
    setLoading(false);
    showError('Откройте форму через бота.');
    return;
  }

  try {
    renderForm(context.mode);

    if (context.mode === 'edit') {
      await prefillForm(context.surrogateId);
    } else {
      setCreateDefaults();
    }

    setLoading(false);
    showForm();

    // Date is picked via the custom calendar; main wires the cross-feature save.
    datePill.addEventListener('click', function () {
      openCalendar(function (ymd) {
        setSelectedDate(ymd);
        validateDates();
      });
    });

    // End auto-follows start (+1h) until the user edits it themselves.
    startTimeInput.addEventListener('change', function () {
      if (!isEndManuallyEdited() && getSelectedDate() && startTimeInput.value) {
        endTimeInput.value = plusOneHour(getSelectedDate(), startTimeInput.value);
      }
      validateDates();
    });
    endTimeInput.addEventListener('input', function () {
      setEndManuallyEdited(true);
      validateDates();
    });

    form.addEventListener('submit', function (e) {
      handleSubmit(e, context);
    });

    deleteBtn.addEventListener('click', function () {
      handleDelete(context);
    });
  } catch (err) {
    setLoading(false);
    showError(err.message || 'Не удалось загрузить. Попробуйте ещё раз.');
  }
}

init();
