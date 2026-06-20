import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sign } from '@telegram-apps/init-data-node';
import type { Api } from 'grammy';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { GoogleEventResult } from '../src/types.js';
import { TEST_BOT_TOKEN } from './setup.js';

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
const { openDb } = await import('../src/db/index.js');
const { upsertMember } = await import('../src/db/members.js');
const { createApp } = await import('../src/server/app.js');

const CHAT = -100;
const USER = 7;

// Mutable membership so tests can flip member/non-member/not-admin.
let chatMemberStatus: string | 'throw' = 'member';
function makeApi(): Api {
  return {
    getChatMember: vi.fn(async () => {
      if (chatMemberStatus === 'throw') throw new Error('bot is not an admin');
      return { status: chatMemberStatus };
    }),
    sendMessage: vi.fn(async () => ({})),
  } as unknown as Api;
}

const gres = (): GoogleEventResult => ({
  googleEventId: 'g1',
  etag: '"e1"',
  status: 'confirmed',
  summary: 'Padel',
  startUtc: '2026-06-20T15:00:00Z',
  endUtc: '2026-06-20T16:00:00Z',
  timeZone: 'Europe/Chisinau',
  attendees: [{ email: 'alice@x.com', responseStatus: 'needsAction' }],
});

const initData = (startParam: string) =>
  sign({ user: { id: USER, first_name: 'Al', username: 'al' }, start_param: startParam }, TEST_BOT_TOKEN, new Date());

let server: Server;
let base: string;
let db: ReturnType<typeof openDb>;

beforeEach(async () => {
  chatMemberStatus = 'member';
  vi.clearAllMocks();
  db = openDb(':memory:');
  upsertMember(db, { chatId: CHAT, telegramUserId: USER, username: 'al', email: 'alice@x.com', nowIso: '2026-06-01T00:00:00Z' });
  upsertMember(db, { chatId: CHAT, telegramUserId: 8, username: 'bo', email: 'bob@x.com', nowIso: '2026-06-01T00:00:00Z' });
  const app = createApp(db, makeApi());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function authHeaders(startParam: string): Record<string, string> {
  return { Authorization: `tma ${initData(startParam)}`, 'Content-Type': 'application/json' };
}

describe('GET /api/members', () => {
  it('returns the chat members for an authenticated member', async () => {
    const res = await fetch(`${base}/api/members`, { headers: authHeaders('c_-100') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ telegramUserId: number }>;
    expect(body).toHaveLength(2);
    expect(body[0]).toHaveProperty('telegramUserId');
  });

  it('rejects a request with no Authorization header (401)', async () => {
    const res = await fetch(`${base}/api/members`);
    expect(res.status).toBe(401);
  });

  it('rejects a non-member (403)', async () => {
    chatMemberStatus = 'left';
    const res = await fetch(`${base}/api/members`, { headers: authHeaders('c_-100') });
    expect(res.status).toBe(403);
  });

  it('denies when the bot is not an admin / lookup throws (403)', async () => {
    chatMemberStatus = 'throw';
    const res = await fetch(`${base}/api/members`, { headers: authHeaders('c_-100') });
    expect(res.status).toBe(403);
  });
});

describe('POST /api/events', () => {
  it('creates an event and persists it active', async () => {
    vi.mocked(calendar.createEvent).mockResolvedValue(gres());
    const res = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: authHeaders('c_-100'),
      body: JSON.stringify({
        title: 'Padel Sunday',
        start: '2026-06-20T18:00',
        end: '2026-06-20T19:00',
        tz: 'Europe/Chisinau',
        attendeeUserIds: [8],
        includeMe: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { surrogateId: number };
    expect(body.surrogateId).toBeGreaterThan(0);

    const row = db.prepare(`SELECT * FROM events WHERE id = ?`).get(body.surrogateId) as { status: string };
    expect(row.status).toBe('active');
    expect(calendar.createEvent).toHaveBeenCalledTimes(1);
  });

  it('rejects a DST-gap start time (400)', async () => {
    const res = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: authHeaders('c_-100'),
      body: JSON.stringify({
        title: 'Bad',
        start: '2026-03-29T03:30', // does not exist in Europe/Chisinau
        end: '2026-03-29T05:00',
        tz: 'Europe/Chisinau',
        attendeeUserIds: [],
        includeMe: false,
      }),
    });
    expect(res.status).toBe(400);
  });
});
