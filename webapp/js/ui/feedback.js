// Presentation helpers for the shell: error banner, loading spinner, form
// visibility, and member display names.

import { loadingEl, errorBanner, form } from './dom.js';

export function showError(msg) {
  errorBanner.textContent = msg;
  errorBanner.hidden = false;
}

export function hideError() {
  errorBanner.hidden = true;
  errorBanner.textContent = '';
}

export function setLoading(on) {
  loadingEl.hidden = !on;
}

export function showForm() {
  form.hidden = false;
}
