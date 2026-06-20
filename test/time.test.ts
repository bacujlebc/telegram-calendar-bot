import { describe, it, expect } from 'vitest';
import {
  wallClockToUtc,
  utcToWallClock,
  dayBoundsUtc,
  localHour,
  localDate,
  addMinutesIso,
  toUtcIso,
  InvalidLocalTimeError,
} from '../src/time.js';

const TZ = 'Europe/Chisinau'; // EET (UTC+2) / EEST (UTC+3)

describe('wallClockToUtc', () => {
  it('converts summer (EEST, +3) wall-clock to UTC', () => {
    expect(wallClockToUtc('2026-06-20T18:00', TZ)).toBe('2026-06-20T15:00:00Z');
  });

  it('converts winter (EET, +2) wall-clock to UTC', () => {
    expect(wallClockToUtc('2026-01-15T18:00', TZ)).toBe('2026-01-15T16:00:00Z');
  });

  it('rejects a non-existent local time in the spring-forward gap', () => {
    // 2026-03-29: Chisinau clocks jump 03:00 → 04:00, so 03:30 does not exist.
    expect(() => wallClockToUtc('2026-03-29T03:30', TZ)).toThrow(InvalidLocalTimeError);
  });

  it('rejects unparseable input', () => {
    expect(() => wallClockToUtc('not-a-date', TZ)).toThrow(InvalidLocalTimeError);
  });
});

describe('utcToWallClock', () => {
  it('round-trips back to the entered wall-clock', () => {
    expect(utcToWallClock('2026-06-20T15:00:00Z', TZ)).toBe('2026-06-20T18:00');
  });
});

describe('toUtcIso', () => {
  it('normalises to Z with no milliseconds', () => {
    expect(toUtcIso('2026-06-20T15:00:00.500Z')).toBe('2026-06-20T15:00:00Z');
    expect(toUtcIso('2026-06-20T18:00:00+03:00')).toBe('2026-06-20T15:00:00Z');
  });
});

describe('dayBoundsUtc', () => {
  it('computes local-day UTC bounds (summer)', () => {
    const { startUtc, endUtc } = dayBoundsUtc('2026-06-20T10:00:00Z', TZ);
    // Local day 2026-06-20 in +3: 00:00 → previous day 21:00Z, next 00:00 → 21:00Z
    expect(startUtc).toBe('2026-06-19T21:00:00Z');
    expect(endUtc).toBe('2026-06-20T21:00:00Z');
  });
});

describe('localHour / localDate', () => {
  it('returns the local hour', () => {
    expect(localHour('2026-06-20T15:00:00Z', TZ)).toBe(18);
  });
  it('rolls the date forward across midnight in +3', () => {
    expect(localDate('2026-06-20T22:30:00Z', TZ)).toBe('2026-06-21');
  });
});

describe('addMinutesIso', () => {
  it('adds minutes preserving the Z form', () => {
    expect(addMinutesIso('2026-06-20T15:00:00Z', 60)).toBe('2026-06-20T16:00:00Z');
    expect(addMinutesIso('2026-06-20T15:00:00Z', -120)).toBe('2026-06-20T13:00:00Z');
  });
});
