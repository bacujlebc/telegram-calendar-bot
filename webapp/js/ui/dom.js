// Cached references to the static shell elements declared in index.html.
// Module scripts are deferred, so the DOM is fully parsed before this runs.

export const loadingEl = document.getElementById('loading');
export const errorBanner = document.getElementById('error-banner');
export const form = document.getElementById('event-form');
export const formTitle = document.getElementById('form-title');
export const datePill = document.getElementById('date-pill');
export const startTimeInput = document.getElementById('start-time');
export const endTimeInput = document.getElementById('end-time');
export const endError = document.getElementById('end-error');
export const membersList = document.getElementById('members-list');
export const submitBtn = document.getElementById('submit-btn');
