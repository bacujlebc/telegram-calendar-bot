import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GoogleEventResult } from '../src/types.js';

// Mock the Google calendar module entirely; service logic + real :memory: db.
vi.mock('../src/google/calendar.js', () => {
  class EtagConflictError extends Error {}
  return {
    createEvent: vi.fn(),
    patchEvent: vi.fn(),
    deleteEvent: vi.fn(),
    getEvent: vi.fn(),
    EtagConflictError,
  };
});

const calendar = await import('../src/google/calendar.js');
const { EtagConflictError } = calendar as unknown as { EtagConflictError: new () => Error };
const { openDb } = await import('../src/db/index.js');
const { upsertMember } = await import('../src/db/members.js');
const { createPending, activate, getById } = await import('../src/db/events.js');
const { replaceAttendees, getAttendees } = await import('../src/db/attendees.js');
const {
  resolveAttendeeEmails,
  convertTimes,
  createEvent,
  editEvent,
  cancelEvent,
  toEventDetail,
  ValidationError,
  UnregisteredSubmitterError,
  EventGoneError,
} = await import('../src/events/service.js');

const NOW = '2026-06-01T00:00:00Z';
const CHAT = -100;

function seedMembers(db: ReturnType<typeof openDb>) {
  upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'alice', email: 'alice@x.com', nowIso: NOW });
  upsertMember(db, { chatId: CHAT, telegramUserId: 2, username: 'bob', email: 'bob@x.com', nowIso: NOW });
  upsertMember(db, { chatId: CHAT, telegramUserId: 4, username: 'dave', email: 'ALICE@x.com', nowIso: NOW });
}

const googleResult = (over: Partial<GoogleEventResult> = {}): GoogleEventResult => ({
  googleEventId: 'g1',
  etag: '"e1"',
  status: 'confirmed',
  summary: 'Padel',
  startUtc: '2026-06-20T15:00:00Z',
  endUtc: '2026-06-20T16:00:00Z',
  timeZone: 'Europe/Chisinau',
  attendees: [{ email: 'alice@x.com', responseStatus: 'needsAction' }],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveAttendeeEmails', () => {
  it('resolves picker ids to emails', () => {
    const db = openDb(':memory:');
    seedMembers(db);
    expect(resolveAttendeeEmails(db, CHAT, [1, 2], false, 9)).toEqual(['alice@x.com', 'bob@x.com']);
  });

  it('adds the submitter when includeMe and dedupes case-insensitively', () => {
    const db = openDb(':memory:');
    seedMembers(db);
    // submitter id 1 (alice@x.com) already chosen → no duplicate
    expect(resolveAttendeeEmails(db, CHAT, [1, 2], true, 1)).toEqual(['alice@x.com', 'bob@x.com']);
    // dave's "ALICE@x.com" dedupes against alice's "alice@x.com"
    expect(resolveAttendeeEmails(db, CHAT, [1, 4], false, 9)).toEqual(['alice@x.com']);
  });

  it('throws when includeMe but submitter is unregistered', () => {
    const db = openDb(':memory:');
    seedMembers(db);
    expect(() => resolveAttendeeEmails(db, CHAT, [1], true, 999)).toThrow(UnregisteredSubmitterError);
  });
});

describe('convertTimes', () => {
  it('rejects end <= start', () => {
    expect(() => convertTimes('2026-06-20T18:00', '2026-06-20T17:00', 'Europe/Chisinau')).toThrow(
      ValidationError,
    );
  });
  it('rejects a DST-gap start', () => {
    expect(() => convertTimes('2026-03-29T03:30', '2026-03-29T05:00', 'Europe/Chisinau')).toThrow();
  });
});

describe('createEvent (no-orphans flow)', () => {
  it('writes pending → active, snapshots attendees, passes an idempotency key', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    vi.mocked(calendar.createEvent).mockResolvedValue(googleResult());

    const { surrogateId } = await createEvent(db, {
      chatId: CHAT,
      creatorId: 1,
      title: 'Padel',
      start: '2026-06-20T18:00',
      end: '2026-06-20T19:00',
      tz: 'Europe/Chisinau',
      attendeeUserIds: [1, 2],
      includeMe: true,
    });

    const row = getById(db, surrogateId)!;
    expect(row.status).toBe('active');
    expect(row.google_event_id).toBe('g1');
    expect(row.etag).toBe('"e1"');
    // idempotency key was generated and passed through
    expect(vi.mocked(calendar.createEvent).mock.calls[0]![0].idempotencyKey).toBeTruthy();
    // attendee snapshot present; alice resolves to a telegram id
    const att = getAttendees(db, surrogateId);
    expect(att.find((a) => a.email === 'alice@x.com')?.telegram_user_id).toBe(1);
  });

  it('leaves the row pending if Google fails (reconcilable later)', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    vi.mocked(calendar.createEvent).mockRejectedValue(new Error('boom'));

    await expect(
      createEvent(db, {
        chatId: CHAT,
        creatorId: 1,
        title: 'Padel',
        start: '2026-06-20T18:00',
        end: '2026-06-20T19:00',
        tz: 'Europe/Chisinau',
        attendeeUserIds: [1],
        includeMe: false,
      }),
    ).rejects.toThrow('boom');

    const rows = db.prepare(`SELECT * FROM events`).all() as Array<{ status: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
  });
});

describe('editEvent', () => {
  function seedActiveEvent(db: ReturnType<typeof openDb>): number {
    const sid = createPending(db, {
      idempotencyKey: 'k1',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Old',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    activate(db, sid, 'g1', '"e1"');
    replaceAttendees(db, sid, [{ email: 'alice@x.com', telegramUserId: 1, responseStatus: null }]);
    return sid;
  }

  it('patches and applies the Google result locally', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    const sid = seedActiveEvent(db);
    vi.mocked(calendar.patchEvent).mockResolvedValue(
      googleResult({ etag: '"e2"', summary: 'New' }),
    );

    const event = getById(db, sid)!;
    await editEvent(db, event, {
      title: 'New',
      start: '2026-06-20T18:00',
      end: '2026-06-20T19:30',
      tz: 'Europe/Chisinau',
      attendeeUserIds: [1, 2],
      includeMe: false,
      submitterId: 1,
    });

    const updated = getById(db, sid)!;
    expect(updated.title).toBe('New');
    expect(updated.etag).toBe('"e2"');
    expect(calendar.patchEvent).toHaveBeenCalledTimes(1);
  });

  it('reloads the etag and retries once on a stale precondition', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    const sid = seedActiveEvent(db);
    vi.mocked(calendar.patchEvent)
      .mockRejectedValueOnce(new EtagConflictError())
      .mockResolvedValueOnce(googleResult({ etag: '"e3"' }));
    vi.mocked(calendar.getEvent).mockResolvedValue(googleResult({ etag: '"fresh"' }));

    const event = getById(db, sid)!;
    await editEvent(db, event, {
      title: 'Retry',
      start: '2026-06-20T18:00',
      end: '2026-06-20T19:00',
      tz: 'Europe/Chisinau',
      attendeeUserIds: [1],
      includeMe: false,
      submitterId: 1,
    });

    expect(calendar.patchEvent).toHaveBeenCalledTimes(2);
    expect(getById(db, sid)!.etag).toBe('"e3"');
  });

  it('prunes locally and throws EventGoneError when Google says it is gone', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    const sid = seedActiveEvent(db);
    vi.mocked(calendar.patchEvent).mockRejectedValue(new EtagConflictError());
    vi.mocked(calendar.getEvent).mockResolvedValue(null);

    const event = getById(db, sid)!;
    await expect(
      editEvent(db, event, {
        title: 'x',
        start: '2026-06-20T18:00',
        end: '2026-06-20T19:00',
        tz: 'Europe/Chisinau',
        attendeeUserIds: [1],
        includeMe: false,
        submitterId: 1,
      }),
    ).rejects.toBeInstanceOf(EventGoneError);
    expect(getById(db, sid)).toBeUndefined();
  });
});

describe("admin edits another member's event (viewer-relative prefill)", () => {
  it('keeps the creator an attendee and does not silently add the admin', async () => {
    const db = openDb(':memory:');
    seedMembers(db); // alice=1, bob=2, dave=4
    upsertMember(db, { chatId: CHAT, telegramUserId: 3, username: 'carol', email: 'carol@x.com', nowIso: NOW });

    // Event created by alice (1), attendees = alice (includeMe) + bob.
    const sid = createPending(db, {
      idempotencyKey: 'k-admin',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Match',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    activate(db, sid, 'g1', '"e1"');
    replaceAttendees(db, sid, [
      { email: 'alice@x.com', telegramUserId: 1, responseStatus: null },
      { email: 'bob@x.com', telegramUserId: 2, responseStatus: null },
    ]);

    // Admin carol (3) opens the edit form → prefill is viewer-relative.
    const event = getById(db, sid)!;
    const detail = toEventDetail(db, event, 3);
    expect(detail.attendeeUserIds.sort()).toEqual([1, 2]); // creator + bob, not carol
    expect(detail.includeMe).toBe(false); // carol is not an attendee

    // Admin saves unchanged → editEvent re-resolves submitter-relative (submitter=3).
    vi.mocked(calendar.patchEvent).mockResolvedValue(googleResult({ etag: '"e2"' }));
    await editEvent(db, event, {
      title: detail.title,
      start: detail.start,
      end: detail.end,
      tz: detail.tz,
      attendeeUserIds: detail.attendeeUserIds,
      includeMe: detail.includeMe,
      submitterId: 3,
    });

    const sentEmails = vi.mocked(calendar.patchEvent).mock.calls[0]![0].attendeeEmails;
    expect(sentEmails).toContain('alice@x.com'); // creator preserved
    expect(sentEmails).toContain('bob@x.com');
    expect(sentEmails).not.toContain('carol@x.com'); // admin not silently added
  });
});

describe('cancelEvent', () => {
  it('deletes in Google and prunes the local row', async () => {
    const db = openDb(':memory:');
    seedMembers(db);
    const sid = createPending(db, {
      idempotencyKey: 'k2',
      chatId: CHAT,
      creatorTelegramId: 1,
      title: 'Bye',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    activate(db, sid, 'g9', '"e1"');
    vi.mocked(calendar.deleteEvent).mockResolvedValue(undefined);

    await cancelEvent(db, getById(db, sid)!);
    expect(calendar.deleteEvent).toHaveBeenCalledWith('g9');
    expect(getById(db, sid)).toBeUndefined();
  });
});
