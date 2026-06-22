import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { createGathering, activate } from '../src/db/events.js';
import { addParticipant } from '../src/db/participants.js';
import { upsertMember } from '../src/db/members.js';
import { renderRoster } from '../src/format.js';
import type { EventRow } from '../src/types.js';

const NOW = '2026-06-01T00:00:00Z';
const CHAT = -100;

function gathering(db: ReturnType<typeof openDb>, players: number): EventRow {
  const sid = createGathering(db, {
    idempotencyKey: 'k',
    chatId: CHAT,
    creatorTelegramId: 1,
    title: 'Падел 🎾',
    startUtc: '2026-06-20T15:00:00Z',
    endUtc: '2026-06-20T16:00:00Z',
    tz: 'Europe/Chisinau',
    nowIso: NOW,
  });
  for (let i = 1; i <= players; i++) {
    addParticipant(db, sid, { id: i, username: `u${i}`, firstName: `Player${i}`, lastName: null }, NOW);
  }
  return db.prepare(`SELECT * FROM events WHERE id = ?`).get(sid) as EventRow;
}

describe('renderRoster', () => {
  it('shows filled players + empty slots up to MIN and a "need more" line while short', () => {
    const db = openDb(':memory:');
    const event = gathering(db, 2); // MIN_PLAYERS defaults to 4

    const text = renderRoster(db, event);
    expect(text).toContain('Player1');
    expect(text).toContain('Player2');
    expect(text).toContain('⏳ Свободно'); // empty slots present
    expect(text).toContain('Состав: 2/4+');
    expect(text).toContain('Нужно ещё 2');
  });

  it('switches the status line to "ready" once MIN is reached', () => {
    const db = openDb(':memory:');
    const event = gathering(db, 4);
    const text = renderRoster(db, event);
    expect(text).toContain('Можно создавать игру');
    expect(text).not.toContain('⏳ Свободно');
  });

  it('shows the calendar status once the game is active', () => {
    const db = openDb(':memory:');
    const event = gathering(db, 4);
    activate(db, event.id, 'g1', '"e1"');
    const active = db.prepare(`SELECT * FROM events WHERE id = ?`).get(event.id) as EventRow;
    expect(renderRoster(db, active)).toContain('Игра создана в календаре');
  });

  it('marks registered players with ✉️ and shows the invite legend', () => {
    const db = openDb(':memory:');
    const event = gathering(db, 2); // players 1 and 2; only 1 registers an email

    upsertMember(db, { chatId: CHAT, telegramUserId: 1, username: 'u1', email: 'a@b.com', nowIso: NOW });

    const text = renderRoster(db, event);
    expect(text).toContain('>Player1</a> ✉️'); // registered → marked (after the mention link)
    expect(text).toContain('>Player2</a>'); // unregistered → present
    expect(text).not.toContain('>Player2</a> ✉️'); // …but not marked
    expect(text).toContain('получит инвайт'); // legend present
  });

  it('shows no ✉️ marker or legend when nobody registered', () => {
    const db = openDb(':memory:');
    const event = gathering(db, 2);

    const text = renderRoster(db, event);
    expect(text).not.toContain('✉️');
    expect(text).not.toContain('получит инвайт');
  });
});
