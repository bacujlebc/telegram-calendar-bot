import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Api } from 'grammy';
import { openDb, type DB } from '../src/db/index.js';
import { upsertMember } from '../src/db/members.js';
import { upsertChat, setActive } from '../src/db/chats.js';
import { createPending, activate } from '../src/db/events.js';
import { addParticipant } from '../src/db/participants.js';
import { runTick } from '../src/reminders/scheduler.js';

const CHAT = -100;
const NOW_SEED = '2026-06-01T00:00:00Z';

function fakeApi() {
  return { sendMessage: vi.fn().mockResolvedValue({}) } as unknown as Api & {
    sendMessage: ReturnType<typeof vi.fn>;
  };
}

function seedEvent(db: DB, startUtc: string, title = 'Padel'): number {
  const sid = createPending(db, {
    idempotencyKey: `k-${startUtc}-${title}`,
    chatId: CHAT,
    creatorTelegramId: 1,
    title,
    startUtc,
    endUtc: '2999-01-01T00:00:00Z',
    tz: 'Europe/Chisinau',
    nowIso: NOW_SEED,
  });
  activate(db, sid, `g-${sid}`, '"e1"');
  addParticipant(db, sid, { id: 1, username: 'alice', firstName: 'Alice', lastName: null }, NOW_SEED);
  return sid;
}

function setup(): { db: DB; api: ReturnType<typeof fakeApi> } {
  const db = openDb(':memory:');
  upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'alice', email: 'alice@x.com', nowIso: NOW_SEED });
  upsertChat(db, CHAT, NOW_SEED);
  return { db, api: fakeApi() };
}

beforeEach(() => vi.clearAllMocks());

// Helpers to separate the two reminder kinds (an afternoon tick can legitimately
// fire BOTH a 1h nudge and a not-yet-sent morning digest on a fresh db).
const nudges = (api: ReturnType<typeof fakeApi>) =>
  api.sendMessage.mock.calls.filter((c) => String(c[1]).includes('мин:'));
const digests = (api: ReturnType<typeof fakeApi>) =>
  api.sendMessage.mock.calls.filter((c) => String(c[1]).includes('Сегодня играем'));

describe('hour nudge', () => {
  it('sends once and never double-sends', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T12:30:00Z');
    // a tick anywhere inside the [start-60m, start) window fires it (range, not exact tick)
    await runTick(db, api, '2026-06-20T12:25:00Z');
    await runTick(db, api, '2026-06-20T12:29:00Z');
    expect(nudges(api)).toHaveLength(1);
    expect(nudges(api)[0]![1]).toContain('Padel');
  });

  it('does not nudge a past event', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T11:00:00Z');
    await runTick(db, api, '2026-06-20T12:25:00Z'); // event already started
    expect(nudges(api)).toHaveLength(0);
  });

  it('retries after a send failure (not dropped)', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T12:30:00Z');
    api.sendMessage.mockRejectedValueOnce(new Error('network blip'));
    await runTick(db, api, '2026-06-20T12:25:00Z'); // nudge fails, stays unsent
    api.sendMessage.mockClear();
    await runTick(db, api, '2026-06-20T12:26:00Z'); // retries, succeeds
    await runTick(db, api, '2026-06-20T12:27:00Z'); // no double-send
    expect(nudges(api)).toHaveLength(1);
  });

  it('skips chats marked inactive', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T12:30:00Z');
    setActive(db, CHAT, false, NOW_SEED);
    await runTick(db, api, '2026-06-20T12:25:00Z');
    expect(api.sendMessage).not.toHaveBeenCalled();
  });
});

// Morning digest is currently disabled in runTick (DIGEST_ENABLED=false), so
// these are skipped until it's re-enabled.
describe.skip('morning digest', () => {
  // 05:00Z == 08:00 local (EEST) — past the 07:00 threshold.
  const morning = '2026-06-20T05:00:00Z';

  it('sends one digest per (chat, date) even across ticks', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T15:00:00Z'); // later today, outside the 1h window
    await runTick(db, api, morning);
    await runTick(db, api, '2026-06-20T05:30:00Z');
    expect(digests(api)).toHaveLength(1);
  });

  it('does not send before the morning hour', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T15:00:00Z');
    // 03:00Z == 06:00 local, before 07:00
    await runTick(db, api, '2026-06-20T03:00:00Z');
    expect(digests(api)).toHaveLength(0);
  });

  it('retries the digest after a send failure', async () => {
    const { db, api } = setup();
    seedEvent(db, '2026-06-20T15:00:00Z');
    api.sendMessage.mockRejectedValueOnce(new Error('blip'));
    await runTick(db, api, morning); // fails → claim released
    api.sendMessage.mockClear();
    await runTick(db, api, '2026-06-20T05:30:00Z'); // retries, succeeds
    await runTick(db, api, '2026-06-20T05:31:00Z'); // no duplicate
    expect(digests(api)).toHaveLength(1);
  });
});
