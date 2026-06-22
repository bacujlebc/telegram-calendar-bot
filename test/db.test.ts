import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { openDb, migrate } from '../src/db/index.js';
import { upsertMember, getMember, getMembersByChat } from '../src/db/members.js';
import { createPending, activate, getBySurrogate } from '../src/db/events.js';
import { addParticipant, getUpcomingForParticipant } from '../src/db/participants.js';
import {
  claimHour,
  markHourSent,
  claimMorningDigest,
  releaseMorningDigest,
} from '../src/db/outbox.js';

const NOW = '2026-06-01T00:00:00Z';

describe('migrations', () => {
  it('brings a fresh db to the latest user_version with all tables', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(4);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>)
      .map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'members',
        'events',
        'event_attendees',
        'event_participants',
        'reminder_outbox',
        'digest_sent',
        'chats',
      ]),
    );
  });

  it('upgrades an older user_version and is idempotent', () => {
    const raw = new Database(':memory:');
    expect(raw.pragma('user_version', { simple: true })).toBe(0);
    migrate(raw);
    expect(raw.pragma('user_version', { simple: true })).toBe(4);
    // re-running is a no-op
    expect(() => migrate(raw)).not.toThrow();
    expect(raw.pragma('user_version', { simple: true })).toBe(4);
  });
});

describe('members: chat-scoped + idempotent', () => {
  it('upserts without duplicating and scopes by chat', () => {
    const db = openDb(':memory:');
    upsertMember(db, { chatId: -100, telegramUserId: 1, username: 'a', email: 'a@x.com', nowIso: NOW });
    upsertMember(db, { chatId: -100, telegramUserId: 1, username: 'a2', email: 'a2@x.com', nowIso: NOW });
    upsertMember(db, { chatId: -200, telegramUserId: 1, username: 'a', email: 'other@x.com', nowIso: NOW });

    expect(getMembersByChat(db, -100)).toHaveLength(1);
    expect(getMember(db, -100, 1)?.email).toBe('a2@x.com'); // updated, not duplicated
    expect(getMember(db, -200, 1)?.email).toBe('other@x.com'); // separate chat
  });
});

describe('events: surrogate is chat-scoped', () => {
  it('does not resolve a surrogate from another chat', () => {
    const db = openDb(':memory:');
    const sid = createPending(db, {
      idempotencyKey: 'k',
      chatId: -100,
      creatorTelegramId: 1,
      title: 'T',
      startUtc: '2026-06-20T15:00:00Z',
      endUtc: '2026-06-20T16:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    expect(getBySurrogate(db, -100, sid)?.id).toBe(sid);
    expect(getBySurrogate(db, -200, sid)).toBeUndefined(); // cross-chat blocked
  });
});

describe('getUpcomingForParticipant', () => {
  it('returns active + future games where the user is a participant', () => {
    const db = openDb(':memory:');
    const who = { id: 1, username: null, firstName: 'Me', lastName: null };

    const future = createPending(db, {
      idempotencyKey: 'f',
      chatId: -100,
      creatorTelegramId: 1,
      title: 'Future',
      startUtc: '2999-01-01T10:00:00Z',
      endUtc: '2999-01-01T11:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    activate(db, future, 'g1', '"e1"');
    addParticipant(db, future, who, NOW);

    const past = createPending(db, {
      idempotencyKey: 'p',
      chatId: -100,
      creatorTelegramId: 1,
      title: 'Past',
      startUtc: '2000-01-01T10:00:00Z',
      endUtc: '2000-01-01T11:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
    activate(db, past, 'g2', '"e2"');
    addParticipant(db, past, who, NOW);

    const rows = getUpcomingForParticipant(db, -100, 1, '2026-06-20T00:00:00Z');
    expect(rows.map((r) => r.title)).toEqual(['Future']);
  });
});

describe('reminder_outbox: claimHour', () => {
  function seedEvent(db: ReturnType<typeof openDb>, key: string): number {
    return createPending(db, {
      idempotencyKey: key,
      chatId: -100,
      creatorTelegramId: 1,
      title: 'E',
      startUtc: '2999-01-01T10:00:00Z',
      endUtc: '2999-01-01T11:00:00Z',
      tz: 'Europe/Chisinau',
      nowIso: NOW,
    });
  }

  it('claims while unsent, blocks after sent, and respects the attempt cap', () => {
    const db = openDb(':memory:');
    const a = seedEvent(db, 'a');
    const b = seedEvent(db, 'b');

    // attempts cap is 5: five claims succeed, the sixth is blocked
    for (let i = 0; i < 5; i++) expect(claimHour(db, a)).toBe(true);
    expect(claimHour(db, a)).toBe(false);

    // a fresh event: claim, mark sent, then no further claims
    expect(claimHour(db, b)).toBe(true);
    markHourSent(db, b, NOW);
    expect(claimHour(db, b)).toBe(false);
  });
});

describe('digest_sent: one per (chat, date)', () => {
  it('claims once, blocks duplicates, and can be released for retry', () => {
    const db = openDb(':memory:');
    expect(claimMorningDigest(db, -100, '2026-06-20', NOW)).toBe(true);
    expect(claimMorningDigest(db, -100, '2026-06-20', NOW)).toBe(false);
    // a different date is independent
    expect(claimMorningDigest(db, -100, '2026-06-21', NOW)).toBe(true);
    // release lets a failed send retry
    releaseMorningDigest(db, -100, '2026-06-20');
    expect(claimMorningDigest(db, -100, '2026-06-20', NOW)).toBe(true);
  });
});
