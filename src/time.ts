import { DateTime } from 'luxon';

/**
 * All datetime math goes through luxon — never raw `Date`. DB stores UTC
 * instants (`…Z`); the form speaks naive wall-clock (`YYYY-MM-DDTHH:mm`) in an
 * IANA zone. These helpers convert between the two DST-safely.
 */

export class InvalidLocalTimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLocalTimeError';
  }
}

const WALL_CLOCK_FORMAT = "yyyy-MM-dd'T'HH:mm";

/** Current instant as UTC ISO-8601 with `Z` suffix and no milliseconds. */
export function nowIso(): string {
  return DateTime.utc().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true })!;
}

/** Normalise an arbitrary UTC ISO string to the canonical `…Z` (no millis) form. */
export function toUtcIso(iso: string): string {
  const dt = DateTime.fromISO(iso, { zone: 'utc' });
  if (!dt.isValid) throw new InvalidLocalTimeError(`Invalid ISO datetime: ${iso}`);
  return dt.set({ millisecond: 0 }).toISO({ suppressMilliseconds: true })!;
}

/**
 * Convert a naive wall-clock string entered in `tz` to a UTC instant.
 *
 * Rejects DST-nonexistent local times (the spring-forward gap): luxon silently
 * shifts such inputs forward, so if the round-tripped wall clock differs from
 * the input we throw rather than guess. Fall-back ambiguous times resolve to the
 * earlier offset deterministically.
 */
export function wallClockToUtc(local: string, tz: string): string {
  const dt = DateTime.fromFormat(local, WALL_CLOCK_FORMAT, { zone: tz });
  if (!dt.isValid) {
    throw new InvalidLocalTimeError(
      `Invalid local time "${local}" in zone "${tz}": ${dt.invalidReason ?? 'unparseable'}`,
    );
  }
  // DST gap detection: re-render in the same zone and compare to the input.
  const roundTrip = dt.toFormat(WALL_CLOCK_FORMAT);
  if (roundTrip !== local) {
    throw new InvalidLocalTimeError(
      `Local time "${local}" does not exist in "${tz}" (daylight-saving gap).`,
    );
  }
  return dt.toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true })!;
}

/** Convert a UTC instant back to a naive wall-clock string in `tz` (for prefill). */
export function utcToWallClock(utc: string, tz: string): string {
  const dt = DateTime.fromISO(utc, { zone: 'utc' }).setZone(tz);
  if (!dt.isValid) throw new InvalidLocalTimeError(`Invalid UTC datetime: ${utc}`);
  return dt.toFormat(WALL_CLOCK_FORMAT);
}

/** Human-friendly rendering of a UTC instant in `tz`, e.g. "Mon, 23 Jun, 18:30". */
export function formatForDisplay(utc: string, tz: string): string {
  return DateTime.fromISO(utc, { zone: 'utc' })
    .setZone(tz)
    .toFormat('ccc, dd LLL, HH:mm');
}

/** Local calendar date (YYYY-MM-DD) of a UTC instant, in `tz`. */
export function localDate(utc: string, tz: string): string {
  return DateTime.fromISO(utc, { zone: 'utc' }).setZone(tz).toFormat('yyyy-MM-dd');
}

/**
 * UTC bounds [startUtc, endUtc) covering the local calendar day that contains
 * `referenceUtc` in `tz`. Used to compute "events later today" for the digest.
 */
export function dayBoundsUtc(
  referenceUtc: string,
  tz: string,
): { startUtc: string; endUtc: string } {
  const local = DateTime.fromISO(referenceUtc, { zone: 'utc' }).setZone(tz);
  const startOfDay = local.startOf('day');
  const endOfDay = startOfDay.plus({ days: 1 });
  return {
    startUtc: startOfDay.toUTC().toISO({ suppressMilliseconds: true })!,
    endUtc: endOfDay.toUTC().toISO({ suppressMilliseconds: true })!,
  };
}

/** The local hour (0–23) of a UTC instant in `tz`. */
export function localHour(utc: string, tz: string): number {
  return DateTime.fromISO(utc, { zone: 'utc' }).setZone(tz).hour;
}

/** Add minutes to a UTC ISO instant, returning canonical UTC ISO. */
export function addMinutesIso(utc: string, minutes: number): string {
  return DateTime.fromISO(utc, { zone: 'utc' })
    .plus({ minutes })
    .set({ millisecond: 0 })
    .toISO({ suppressMilliseconds: true })!;
}

/** True when `aUtc` is strictly before `bUtc`. */
export function isBefore(aUtc: string, bUtc: string): boolean {
  return aUtc < bUtc; // valid for canonical `…Z` ISO strings
}
