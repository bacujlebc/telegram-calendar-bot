// Telegram Mini App — Padel calendar event form
// The telegram-web-app.js SDK is loaded in <head> before this script,
// so window.Telegram.WebApp is always available here.

(function () {
  'use strict';

  // ── Telegram bootstrap ──────────────────────────────────────────────────────
  const tg = window.Telegram.WebApp;
  // Tell Telegram the app is ready and expand to full height
  tg.ready();
  tg.expand();

  // initData is the raw signed query string we forward to every API call
  const initData = tg.initData;
  // start_param is either "c_<chatId>" (create) or "e_<surrogateId>" (edit)
  const startParam = tg.initDataUnsafe.start_param || '';

  // ── DOM refs ────────────────────────────────────────────────────────────────
  const loadingEl    = document.getElementById('loading');
  const errorBanner  = document.getElementById('error-banner');
  const form         = document.getElementById('event-form');
  const formTitle    = document.getElementById('form-title');
  const titleInput   = document.getElementById('title');
  const startInput   = document.getElementById('start');
  const endInput     = document.getElementById('end');
  const endError     = document.getElementById('end-error');
  const membersList  = document.getElementById('members-list');
  const includeMeChk = document.getElementById('include-me');
  const submitBtn    = document.getElementById('submit-btn');

  // ── Parse startParam ────────────────────────────────────────────────────────
  /**
   * Returns { mode: 'create', chatId: string }
   *      or { mode: 'edit',   surrogateId: number }
   *      or null on invalid input.
   */
  function parseStartParam(param) {
    if (!param) return null;
    if (param.startsWith('c_')) {
      const chatId = param.slice(2);
      // chatId may be negative (group chats), just check it is a non-empty number string
      if (!/^-?\d+$/.test(chatId)) return null;
      return { mode: 'create', chatId };
    }
    if (param.startsWith('e_')) {
      const id = parseInt(param.slice(2), 10);
      if (!Number.isFinite(id) || id <= 0) return null;
      return { mode: 'edit', surrogateId: id };
    }
    return null;
  }

  // ── API helpers ─────────────────────────────────────────────────────────────
  /**
   * Thin fetch wrapper that:
   *  - sets Authorization: tma <initData>
   *  - sets Content-Type: application/json for non-GET requests
   *  - returns parsed JSON on 2xx, throws Error with server message on non-2xx
   */
  async function apiFetch(path, options = {}) {
    const headers = {
      // Telegram Mini App auth: the signed initData string
      'Authorization': `tma ${initData}`,
      ...options.headers,
    };
    if (options.body) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, { ...options, headers });
    let json;
    try {
      json = await res.json();
    } catch (_) {
      // Body was not JSON (e.g. 500 HTML error page)
      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      return null;
    }
    if (!res.ok) {
      throw new Error(json.error || `Server error: ${res.status}`);
    }
    return json;
  }

  // ── UI helpers ──────────────────────────────────────────────────────────────
  function showError(msg) {
    errorBanner.textContent = msg;
    errorBanner.hidden = false;
  }

  function hideError() {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
  }

  function setLoading(on) {
    loadingEl.hidden = !on;
  }

  function showForm() {
    form.hidden = false;
  }

  // ── Load members ────────────────────────────────────────────────────────────
  /**
   * Fetches GET /api/members and renders a checkbox row for each member.
   * Returns the array of member objects so callers can use it for prefill.
   */
  async function loadMembers() {
    const members = await apiFetch('/api/members');
    membersList.innerHTML = '';
    if (!members || members.length === 0) {
      membersList.innerHTML = '<span class="hint">No registered members found.</span>';
      return [];
    }
    members.forEach(function (member) {
      const label = document.createElement('label');
      label.className = 'member-row';
      label.setAttribute('data-user-id', member.telegramUserId);

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.value = member.telegramUserId;
      chk.name = 'attendee';

      const name = document.createElement('span');
      // Prefer @username, fall back to email
      name.textContent = member.username ? `@${member.username}` : member.email;

      label.appendChild(chk);
      label.appendChild(name);
      membersList.appendChild(label);
    });
    return members;
  }

  /**
   * Returns the list of checked telegramUserId values from the member list.
   */
  function getCheckedUserIds() {
    const checkboxes = membersList.querySelectorAll('input[type="checkbox"]:checked');
    return Array.from(checkboxes).map(function (cb) { return Number(cb.value); });
  }

  /**
   * Checks the checkboxes whose telegramUserId values are in the given array.
   */
  function setCheckedUserIds(ids) {
    const set = new Set(ids);
    const checkboxes = membersList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(function (cb) {
      cb.checked = set.has(Number(cb.value));
    });
  }

  // ── Prefill form for EDIT mode ───────────────────────────────────────────────
  async function prefillForm(surrogateId) {
    const event = await apiFetch(`/api/events/${surrogateId}`);
    titleInput.value    = event.title  || '';
    startInput.value    = event.start  || '';
    endInput.value      = event.end    || '';
    includeMeChk.checked = !!event.includeMe;
    if (Array.isArray(event.attendeeUserIds)) {
      setCheckedUserIds(event.attendeeUserIds);
    }
  }

  // ── Render form ──────────────────────────────────────────────────────────────
  /**
   * Sets up the form chrome (title, button label) for the given mode.
   */
  function renderForm(mode) {
    formTitle.textContent = mode === 'edit' ? 'Edit event' : 'New event';
    submitBtn.textContent = mode === 'edit' ? 'Save' : 'Create';
  }

  // ── Validation ───────────────────────────────────────────────────────────────
  /** Returns true if start < end (both must be non-empty). */
  function validateDates() {
    if (!startInput.value || !endInput.value) return true; // Let :required handle empties
    const valid = new Date(startInput.value) < new Date(endInput.value);
    endError.hidden = valid;
    return valid;
  }

  // ── Submit handler ────────────────────────────────────────────────────────────
  /**
   * Builds the request body and POSTs (create) or PATCHes (edit) the event.
   * On success closes the Mini App; on failure shows the error inline.
   */
  async function handleSubmit(e, context) {
    e.preventDefault();
    hideError();

    if (!validateDates()) return;

    // Disable button to prevent double-submit
    submitBtn.disabled = true;

    const body = {
      title:            titleInput.value.trim(),
      start:            startInput.value,
      end:              endInput.value,
      // Send the browser's IANA timezone so the server stores the correct wall-clock time
      tz:               Intl.DateTimeFormat().resolvedOptions().timeZone,
      attendeeUserIds:  getCheckedUserIds(),
      includeMe:        includeMeChk.checked,
    };

    try {
      if (context.mode === 'create') {
        await apiFetch('/api/events', {
          method: 'POST',
          body:   JSON.stringify(body),
        });
      } else {
        await apiFetch(`/api/events/${context.surrogateId}`, {
          method: 'PATCH',
          body:   JSON.stringify(body),
        });
      }
      // Success — close the Mini App so the bot can react to the close event
      tg.close();
    } catch (err) {
      showError(err.message || 'Something went wrong. Please try again.');
      submitBtn.disabled = false;
    }
  }

  // ── Main init ─────────────────────────────────────────────────────────────────
  async function init() {
    const context = parseStartParam(startParam);
    if (!context) {
      setLoading(false);
      showError(
        'Invalid or missing start parameter. Please open this form via the bot.'
      );
      return;
    }

    try {
      // Load members first (needed before prefill so checkboxes exist)
      await loadMembers();

      renderForm(context.mode);

      if (context.mode === 'edit') {
        await prefillForm(context.surrogateId);
      }

      setLoading(false);
      showForm();

      // Wire up end-date validation on change (not just on submit)
      endInput.addEventListener('change', validateDates);
      startInput.addEventListener('change', validateDates);

      // Submit handler receives context via closure
      form.addEventListener('submit', function (e) {
        handleSubmit(e, context);
      });
    } catch (err) {
      setLoading(false);
      showError(err.message || 'Failed to load. Please try again.');
    }
  }

  init();
})();
