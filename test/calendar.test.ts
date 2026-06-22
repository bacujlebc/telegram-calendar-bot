import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TEST_CALENDAR_ID } from './setup.js';

// Mock only getCalendar; keep the real withGoogleRetry/googleStatus.
const events = {
  insert: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
};
const calendars = { insert: vi.fn() };
const fakeCalendar = { events, calendars };

vi.mock('../src/google/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/google/client.js')>();
  return { ...actual, getCalendar: () => fakeCalendar };
});

const {
  createEvent,
  patchEvent,
  deleteEvent,
  getEvent,
  findByIdempotencyKey,
  EtagConflictError,
} = await import('../src/google/calendar.js');

const sampleData = (over: Record<string, unknown> = {}) => ({
  id: 'g1',
  etag: '"etag-1"',
  status: 'confirmed',
  summary: 'Padel',
  start: { dateTime: '2026-06-20T15:00:00Z', timeZone: 'Europe/Chisinau' },
  end: { dateTime: '2026-06-20T16:00:00Z', timeZone: 'Europe/Chisinau' },
  attendees: [{ email: 'a@x.com', responseStatus: 'needsAction' }],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createEvent → events.insert', () => {
  it('inserts on the PADEL calendar with attendees, sendUpdates:all, and idemKey', async () => {
    events.insert.mockResolvedValue({ data: sampleData() });
    const result = await createEvent({
      title: 'Padel',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:00:00Z',
      tz: 'Europe/Chisinau',
      attendeeEmails: ['a@x.com', 'b@x.com'],
      idempotencyKey: 'idem-123',
      chatId: -100,
      sendUpdates: 'all',
    });

    expect(events.insert).toHaveBeenCalledTimes(1);
    const arg = events.insert.mock.calls[0]![0];
    expect(arg.calendarId).toBe(TEST_CALENDAR_ID);
    expect(arg.sendUpdates).toBe('all');
    expect(arg.requestBody.attendees).toEqual([{ email: 'a@x.com' }, { email: 'b@x.com' }]);
    expect(arg.requestBody.extendedProperties.private.idempotencyKey).toBe('idem-123');
    expect(result.googleEventId).toBe('g1');
    expect(result.etag).toBe('"etag-1"');
  });
});

describe('patchEvent → events.patch with If-Match', () => {
  it('patches with the etag precondition and sendUpdates:all', async () => {
    events.patch.mockResolvedValue({ data: sampleData({ etag: '"etag-2"' }) });
    const result = await patchEvent({
      googleEventId: 'g1',
      etag: '"etag-1"',
      title: 'Padel v2',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:30:00Z',
      tz: 'Europe/Chisinau',
      attendeeEmails: ['a@x.com'],
      sendUpdates: 'all',
    });
    const [params, opts] = events.patch.mock.calls[0]!;
    expect(params.calendarId).toBe(TEST_CALENDAR_ID);
    expect(params.eventId).toBe('g1');
    expect(params.sendUpdates).toBe('all');
    expect(params.requestBody.attendees).toEqual([{ email: 'a@x.com' }]); // not wiped
    expect(opts.headers['If-Match']).toBe('"etag-1"');
    expect(result.etag).toBe('"etag-2"');
  });

  it('maps a 412 precondition failure to EtagConflictError', async () => {
    events.patch.mockRejectedValue({ response: { status: 412, data: { error: 'conflict' } } });
    await expect(
      patchEvent({
        googleEventId: 'g1',
        etag: '"stale"',
        title: 'x',
        startUtc: '2026-06-20T15:00:00Z',
        endUtc: '2026-06-20T16:00:00Z',
        tz: 'Europe/Chisinau',
        attendeeEmails: [],
        sendUpdates: 'all',
      }),
    ).rejects.toBeInstanceOf(EtagConflictError);
  });
});

describe('deleteEvent', () => {
  it('deletes with sendUpdates:all', async () => {
    events.delete.mockResolvedValue({ data: {} });
    await deleteEvent('g1');
    expect(events.delete.mock.calls[0]![0]).toMatchObject({
      calendarId: TEST_CALENDAR_ID,
      eventId: 'g1',
      sendUpdates: 'all',
    });
  });

  it('treats 404/410 as success (idempotent)', async () => {
    events.delete.mockRejectedValue({ response: { status: 410, data: { error: 'gone' } } });
    await expect(deleteEvent('g1')).resolves.toBeUndefined();
  });
});

describe('getEvent', () => {
  it('returns null on 404', async () => {
    events.get.mockRejectedValue({ response: { status: 404, data: { error: 'notFound' } } });
    expect(await getEvent('g1')).toBeNull();
  });
});

describe('findByIdempotencyKey', () => {
  it('queries by privateExtendedProperty and maps the first hit', async () => {
    events.list.mockResolvedValue({ data: { items: [sampleData()] } });
    const found = await findByIdempotencyKey('idem-123');
    expect(events.list.mock.calls[0]![0].privateExtendedProperty).toEqual([
      'idempotencyKey=idem-123',
    ]);
    expect(found?.googleEventId).toBe('g1');
  });

  it('returns null when nothing matches', async () => {
    events.list.mockResolvedValue({ data: { items: [] } });
    expect(await findByIdempotencyKey('nope')).toBeNull();
  });
});
