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

/** Display label for a member: real name → @username → email. */
export function memberName(member) {
  const full = [member.firstName, member.lastName].filter(Boolean).join(' ').trim();
  if (full) return full;

  if (member.username) return `@${member.username}`;

  return member.email;
}
