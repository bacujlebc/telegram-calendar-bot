// Participants feature: loads registered members from the API and renders the
// checkbox list, plus helpers to read/set the checked attendee ids.

import { apiFetch } from '../api/client.js';
import { membersList } from '../ui/dom.js';
import { memberName } from '../ui/feedback.js';
import { currentUserId } from '../telegram.js';

export async function loadMembers(mode) {
  const members = await apiFetch('/api/members');
  membersList.innerHTML = '';
  if (!members || members.length === 0) {
    membersList.innerHTML = '<span class="hint">Нет зарегистрированных участников.</span>';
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
    // In create mode, pre-check the viewer's own row (replaces "Include me").
    if (mode === 'create' && currentUserId !== null && member.telegramUserId === currentUserId) {
      chk.checked = true;
    }

    const name = document.createElement('span');
    const isSelf = currentUserId !== null && member.telegramUserId === currentUserId;
    name.textContent = memberName(member) + (isSelf ? ' (вы)' : '');

    label.appendChild(chk);
    label.appendChild(name);
    membersList.appendChild(label);
  });

  return members;
}

export function getCheckedUserIds() {
  const checkboxes = membersList.querySelectorAll('input[type="checkbox"]:checked');
  return Array.from(checkboxes).map(function (cb) { return Number(cb.value); });
}

export function setCheckedUserIds(ids) {
  const set = new Set(ids);
  const checkboxes = membersList.querySelectorAll('input[type="checkbox"]');
  checkboxes.forEach(function (cb) {
    cb.checked = set.has(Number(cb.value));
  });
}

export function checkUserId(id) {
  const cb = membersList.querySelector(`input[type="checkbox"][value="${id}"]`);
  if (cb) cb.checked = true;
}
