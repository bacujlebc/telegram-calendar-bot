// Thin fetch wrapper: attaches the signed initData auth header and maps
// non-OK responses to thrown Errors carrying the server's message.

import { initData } from '../telegram.js';

export async function apiFetch(path, options = {}) {
  const headers = {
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
    if (!res.ok) throw new Error(`Ошибка сервера: ${res.status}`);
    return null;
  }

  if (!res.ok) {
    throw new Error(json.error || `Ошибка сервера: ${res.status}`);
  }

  return json;
}
