import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GoogleEventResult, ParticipantIdentity } from '../src/types.js';

// Mock the Google calendar module entirely; service logic + real :memory: db.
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
const { upsertMember } = await import('../src/db/members.js');
const { getById } = await import('../src/db/events.js');
const { addParticipant, getParticipants } = await import('../src/db/participants.js');
const {
  convertTimes,
  createGathering,
  promoteToGame,
  editEventSchedule,
  syncGameRoster,
  cancelEvent,
  toEventDetail,
  resolveParticipantEmails,
  buildRosterDescription,
  ValidationError,
  NotEnoughPlayersError,
} = await import('../src/events/service.js');

const NOW = '2026-06-01T00:00:00Z';
const CHAT = -100;
const MIN = 4;

function id(n: number, over: Partial<ParticipantIdentity> = {}): ParticipantIdentity {
  return { id: n, username: `u${n}`, firstName: `User${n}`, lastName: null, ...over };
}

const googleResult = (over: Partial<GoogleEventResult> = {}): GoogleEventResult => ({
  googleEventId: 'g1',
  etag: '"e1"',
  status: 'confirmed',
  summary: 'Падел 🎾',
  startUtc: '2026-06-20T15:00:00Z',
  endUtc: '2026-06-20T16:00:00Z',
  timeZone: 'Europe/Chisinau',
  attendees: [{ email: 'alice@x.com', responseStatus: 'needsAction' }],
  ...over,
});

/** Create a gathering (creator = id 1) and add `extra` participants. */
function seedGathering(db: ReturnType<typeof openDb>, extra: number[] = []): number {
  const { surrogateId } = createGathering(db, {
    chatId: CHAT,
    creator: id(1),
    title: 'Падел 🎾',
    start: '2026-06-20T18:00',
    end: '2026-06-20T19:00',
    tz: 'Europe/Chisinau',
  });
  for (const n of extra) addParticipant(db, surrogateId, id(n), NOW);
  return surrogateId;
}

beforeEach(() => {
  vi.clearAllMocks();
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

describe('createGathering', () => {
  it('writes a gathering row with no Google id and the creator as first participant', () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db);

    const row = getById(db, sid)!;
    expect(row.status).toBe('gathering');
    expect(row.google_event_id).toBeNull();
    expect(row.idempotency_key).toBeTruthy();

    const players = getParticipants(db, sid);
    expect(players.map((p) => p.telegram_user_id)).toEqual([1]);
  });
});

describe('resolveParticipantEmails / buildRosterDescription', () => {
  it('invites only registered players (deduped); lists everyone by name', () => {
    const db = openDb(':memory:');
    upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'a', firstName: 'Alice', lastName: 'A', email: 'alice@x.com', nowIso: NOW });
    upsertMember(db, { chatId: CHAT, telegramUserId: 2, username: 'b', firstName: 'Bob', lastName: null, email: 'ALICE@x.com', nowIso: NOW });
    // id 3 never registered → no email, name from join snapshot
    const sid = seedGathering(db, [2, 3]);

    const players = getParticipants(db, sid);
    // alice@x.com and ALICE@x.com dedupe case-insensitively; id 3 has no email
    const emails = resolveParticipantEmails(db, CHAT, players);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.toLowerCase()).toBe('alice@x.com');

    const desc = buildRosterDescription(db, CHAT, players);
    expect(desc).toContain('Alice A'); // registered name
    expect(desc).toContain('User3'); // unregistered guest by snapshot name
  });
});

describe('promoteToGame', () => {
  it('promotes gathering → active with registered attendees + roster description', async () => {
    const db = openDb(':memory:');
    upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'a', firstName: 'Alice', lastName: null, email: 'alice@x.com', nowIso: NOW });
    const sid = seedGathering(db, [2, 3, 4]); // 4 players total
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);
    vi.mocked(calendar.createEvent).mockResolvedValue(googleResult());

    await promoteToGame(db, getById(db, sid)!, MIN);

    const row = getById(db, sid)!;
    expect(row.status).toBe('active');
    expect(row.google_event_id).toBe('g1');

    const arg = vi.mocked(calendar.createEvent).mock.calls[0]![0];
    expect(arg.sendUpdates).toBe('all');
    expect(arg.attendeeEmails).toEqual(['alice@x.com']); // only registered
    expect(arg.description).toContain('User2'); // full roster in body
    expect(arg.idempotencyKey).toBe(row.idempotency_key);
  });

  it('rejects below MIN_PLAYERS without touching Google', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db, [2]); // only 2 players
    await expect(promoteToGame(db, getById(db, sid)!, MIN)).rejects.toBeInstanceOf(NotEnoughPlayersError);
    expect(calendar.createEvent).not.toHaveBeenCalled();
    expect(getById(db, sid)!.status).toBe('gathering');
  });

  it('adopts an existing Google event (idempotent) instead of creating a duplicate', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db, [2, 3, 4]);
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(googleResult({ googleEventId: 'g-existing' }));

    await promoteToGame(db, getById(db, sid)!, MIN);

    expect(calendar.createEvent).not.toHaveBeenCalled();
    expect(getById(db, sid)!.google_event_id).toBe('g-existing');
    expect(getById(db, sid)!.status).toBe('active');
  });

  it('reverts to gathering when the Google insert fails (so the creator can retry)', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db, [2, 3, 4]);
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);
    vi.mocked(calendar.createEvent).mockRejectedValue(new Error('boom'));

    await expect(promoteToGame(db, getById(db, sid)!, MIN)).rejects.toThrow('boom');
    expect(getById(db, sid)!.status).toBe('gathering');
  });
});

describe('syncGameRoster', () => {
  it('patches an active game with sendUpdates:none', async () => {
    const db = openDb(':memory:');
    upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'a', firstName: 'Alice', lastName: null, email: 'alice@x.com', nowIso: NOW });
    const sid = seedGathering(db, [2, 3, 4]);
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);
    vi.mocked(calendar.createEvent).mockResolvedValue(googleResult());
    await promoteToGame(db, getById(db, sid)!, MIN);

    addParticipant(db, sid, id(5), NOW);
    vi.mocked(calendar.patchEvent).mockResolvedValue(googleResult({ etag: '"e2"' }));
    await syncGameRoster(db, getById(db, sid)!);

    const arg = vi.mocked(calendar.patchEvent).mock.calls[0]![0];
    expect(arg.sendUpdates).toBe('none');
    expect(getById(db, sid)!.etag).toBe('"e2"');
  });

  it('is a no-op for a gathering event (not in Google yet)', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db, [2]);
    await syncGameRoster(db, getById(db, sid)!);
    expect(calendar.patchEvent).not.toHaveBeenCalled();
  });
});

describe('editEventSchedule', () => {
  it('updates a gathering locally without touching Google', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db);
    await editEventSchedule(db, getById(db, sid)!, {
      title: 'Падел вечер',
      start: '2026-06-21T20:00',
      end: '2026-06-21T21:30',
      tz: 'Europe/Chisinau',
    });
    expect(calendar.patchEvent).not.toHaveBeenCalled();
    expect(getById(db, sid)!.title).toBe('Падел вечер');
  });

  it('patches Google with sendUpdates:all for an active game', async () => {
    const db = openDb(':memory:');
    upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'a', firstName: 'Alice', lastName: null, email: 'alice@x.com', nowIso: NOW });
    const sid = seedGathering(db, [2, 3, 4]);
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);
    vi.mocked(calendar.createEvent).mockResolvedValue(googleResult());
    await promoteToGame(db, getById(db, sid)!, MIN);

    vi.mocked(calendar.patchEvent).mockResolvedValue(googleResult({ etag: '"e2"', summary: 'New' }));
    await editEventSchedule(db, getById(db, sid)!, {
      title: 'New',
      start: '2026-06-20T18:00',
      end: '2026-06-20T19:30',
      tz: 'Europe/Chisinau',
    });
    expect(vi.mocked(calendar.patchEvent).mock.calls[0]![0].sendUpdates).toBe('all');
    expect(getById(db, sid)!.title).toBe('New');
  });
});

describe('cancelEvent', () => {
  it('deletes a gathering locally with no Google call', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db);
    await cancelEvent(db, getById(db, sid)!);
    expect(calendar.deleteEvent).not.toHaveBeenCalled();
    expect(getById(db, sid)).toBeUndefined();
  });

  it('deletes an active game in Google then prunes locally', async () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db, [2, 3, 4]);
    vi.mocked(calendar.findByIdempotencyKey).mockResolvedValue(null);
    vi.mocked(calendar.createEvent).mockResolvedValue(googleResult({ googleEventId: 'g9' }));
    await promoteToGame(db, getById(db, sid)!, MIN);
    vi.mocked(calendar.deleteEvent).mockResolvedValue(undefined);

    await cancelEvent(db, getById(db, sid)!);
    expect(calendar.deleteEvent).toHaveBeenCalledWith('g9');
    expect(getById(db, sid)).toBeUndefined();
  });
});

describe('toEventDetail', () => {
  it('returns the schedule for the management prefill', () => {
    const db = openDb(':memory:');
    const sid = seedGathering(db);
    const detail = toEventDetail(getById(db, sid)!);
    expect(detail).toMatchObject({
      surrogateId: sid,
      title: 'Падел 🎾',
      start: '2026-06-20T18:00',
      end: '2026-06-20T19:00',
      tz: 'Europe/Chisinau',
    });
  });
});
