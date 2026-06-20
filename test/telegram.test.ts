import { describe, it, expect, vi } from 'vitest';
import { GrammyError } from 'grammy';
import type { Api } from 'grammy';
import { openDb } from '../src/db/index.js';
import { upsertChat, isActive } from '../src/db/chats.js';
import { safeSend, isForbiddenError, getMembership } from '../src/telegram.js';

const CHAT = -100;
const NOW = '2026-06-01T00:00:00Z';

function forbidden(): GrammyError {
  return new GrammyError(
    'Call to sendMessage failed',
    { ok: false, error_code: 403, description: 'Forbidden: bot was kicked' },
    'sendMessage',
    {},
  );
}

describe('safeSend', () => {
  it('marks the chat inactive on a 403', async () => {
    const db = openDb(':memory:');
    upsertChat(db, CHAT, NOW);
    const api = { sendMessage: vi.fn().mockRejectedValue(forbidden()) } as unknown as Api;

    const ok = await safeSend(db, api, CHAT, 'hi');
    expect(ok).toBe(false);
    expect(isActive(db, CHAT)).toBe(false);
  });

  it('returns true and keeps the chat active on success', async () => {
    const db = openDb(':memory:');
    upsertChat(db, CHAT, NOW);
    const api = { sendMessage: vi.fn().mockResolvedValue({}) } as unknown as Api;
    expect(await safeSend(db, api, CHAT, 'hi')).toBe(true);
    expect(isActive(db, CHAT)).toBe(true);
  });
});

describe('isForbiddenError', () => {
  it('recognises a 403 GrammyError', () => {
    expect(isForbiddenError(forbidden())).toBe(true);
    expect(isForbiddenError(new Error('nope'))).toBe(false);
  });
});

describe('getMembership', () => {
  it('classifies admin vs member vs absent and never throws', async () => {
    const api = {
      getChatMember: vi
        .fn()
        .mockResolvedValueOnce({ status: 'creator' })
        .mockResolvedValueOnce({ status: 'member' })
        .mockRejectedValueOnce(new Error('bot not admin')),
    } as unknown as Api;

    expect(await getMembership(api, CHAT, 1)).toMatchObject({ isAdmin: true, isMember: true });
    expect(await getMembership(api, CHAT, 2)).toMatchObject({ isAdmin: false, isMember: true });
    expect(await getMembership(api, CHAT, 3)).toMatchObject({ isAdmin: false, isMember: false });
  });
});
