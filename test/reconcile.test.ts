import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Api } from 'grammy';
import type { GoogleEventResult } from '../src/types.js';

vi.mock('../src/google/calendar.js', () => {
  class EtagConflictError extends Error {}
  return {
    createEvent: vi.fn(),
    patchEvent: vi.fn(),
    deleteEvent: vi.fn(),
    getEvent: vi.fn(),
    findByIdempotencyKey: vi.fn(),
    EtagConflictError,
  };
});

const calendar = await import('../src/google/calendar.js');
const { openDb } = await import('../src/db/index.js');
const { createPending, createGathering, activate, getById, setRosterMessageId } = await import('../src/db/events.js');
const { getAttendees } = await import('../src/db/attendees.js');
const { reconcilePending, reconcileActive, reconcileStaleGathering } = await import('../src/sync/reconcile.js');

const OLD = '2000-01-01T00:00:00Z';
const CHAT = -100;

function fakeApi() {
  return {
    editMessageText: vi.fn().mockResolvedValue({}),
    deleteMessage: vi.fn().mockResolvedValue(true),
  } as unknown as Api & { editMessageText: ReturnType<typeof vi.fn> };
}

const gres = (over: Partial<GoogleEventResult> = {}): GoogleEventResult => ({
  googleEventId: 'g1',
  etag: '"e1"',
  status: 'confirmed',
  summary: 'Padel',
  startUtc: '2026-06-25T15:00:00Z',
  endUtc: '2026-06-25T16:00:00Z',
  timeZone: 'Europe/Chisinau',
  attendees: [{ email: 'alice@x.com', responseStatus: 'accepted' }],
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('reconcilePending', () => {
  it('heals a pending row found in Google by idempotency key', async () => {
    const db = openDb(':memory:');
    const sid = createPending(db, {
      idempotencyKey: 'idem-1',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Padel',
      startUtc: '2026-06-25T15:00:00Z',
      endUtc: '2026-06-25T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: OLD,
    });
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(gres());

    await reconcilePending(db);

    const row = getById(db, sid)!;
    expect(row.status).toBe('active');
    expect(row.google_event_id).toBe('g1');
    expect(getAttendees(db, sid)).toHaveLength(1);
  });

  it('reverts an unfinished promotion to gathering (does NOT drop the roster)', async () => {
    const db = openDb(':memory:');
    const sid = createPending(db, {
      idempotencyKey: 'idem-2',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Ghost',
      startUtc: '2026-06-25T15:00:00Z',
      endUtc: '2026-06-25T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: OLD,
    });
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);

    await reconcilePending(db);
    expect(getById(db, sid)!.status).toBe('gathering');
  });
});

describe('reconcileActive', () => {
  function seedActive(db: ReturnType<typeof openDb>, title = 'Old'): number {
    const sid = createPending(db, {
      idempotencyKey: `k-${title}`,
      chatId: CHAT,
      creatorTelegramId: 1,
      title,
      startUtc: '2026-06-25T15:00:00Z',
      endUtc: '2026-06-25T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: OLD,
    });
    activate(db, sid, 'g1', '"e1"');
    return sid;
  }

  it('prunes an event deleted in Google', async () => {
    const db = openDb(':memory:');
    const sid = seedActive(db);
    vi.mocked(calendar.getEvent).mockResolvedValue(null);
    await reconcileActive(db);
    expect(getById(db, sid)).toBeUndefined();
  });

  it('repairs drift from a manual Google edit', async () => {
    const db = openDb(':memory:');
    const sid = seedActive(db);
    vi.mocked(calendar.getEvent).mockResolvedValue(
      gres({ summary: 'Renamed in Google', etag: '"e9"' }),
    );
    await reconcileActive(db);
    const row = getById(db, sid)!;
    expect(row.title).toBe('Renamed in Google');
    expect(row.etag).toBe('"e9"');
  });
});

describe('reconcileStaleGathering', () => {
  it('tombstones the roster message and drops a gathering past its start time', async () => {
    const db = openDb(':memory:');
    const api = fakeApi();
    const sid = createGathering(db, {
      idempotencyKey: 'stale',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'No-show',
      startUtc: '2000-01-01T10:00:00Z', // already in the past
      endUtc: '2000-01-01T11:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: OLD,
    });
    setRosterMessageId(db, sid, 777);

    await reconcileStaleGathering(db, api);

    expect(api.editMessageText).toHaveBeenCalledWith(CHAT, 777, expect.stringContaining('не состоялась'), {
      parse_mode: 'HTML',
    });
    expect(getById(db, sid)).toBeUndefined();
  });

  it('leaves a future gathering alone', async () => {
    const db = openDb(':memory:');
    const api = fakeApi();
    const sid = createGathering(db, {
      idempotencyKey: 'future',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Upcoming',
      startUtc: '2999-01-01T10:00:00Z',
      endUtc: '2999-01-01T11:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: OLD,
    });
    await reconcileStaleGathering(db, api);
    expect(getById(db, sid)!.status).toBe('gathering');
  });
});
