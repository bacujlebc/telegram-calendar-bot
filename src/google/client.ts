import { google, type calendar_v3 } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { getConfig } from '../config.js';
import { log } from '../logger.js';

/**
 * The OAuth2 client is the single trust root: one refresh token, owned by one
 * personal Google account, authorises every Calendar write. This module wraps it
 * with bounded retry/backoff (429/5xx) and an `invalid_grant` circuit breaker so
 * an expired/revoked token degrades loudly (alert + health flag) instead of
 * spamming errors.
 */

export class InvalidGrantError extends Error {
  constructor() {
    super('Google OAuth refresh token is invalid (invalid_grant). Re-authorize required.');
    this.name = 'InvalidGrantError';
  }
}

export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly reason: string | undefined,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

// ── Circuit-breaker state (process-local; single instance by design) ───────────
let circuitOpen = false;
let lastInvalidGrantAt: string | null = null;
let alertHook: ((message: string) => void | Promise<void>) | null = null;

/** Register a callback (e.g. DM the admin) invoked when the circuit trips. */
export function onCircuitOpen(hook: (message: string) => void | Promise<void>): void {
  alertHook = hook;
}

export function getHealth(): { calendarCircuitOpen: boolean; lastInvalidGrantAt: string | null } {
  return { calendarCircuitOpen: circuitOpen, lastInvalidGrantAt };
}

/** Test-only reset. */
export function __resetCircuitForTests(): void {
  circuitOpen = false;
  lastInvalidGrantAt = null;
  alertHook = null;
  cachedClient = null;
  cachedCalendar = null;
}

// ── Client construction ────────────────────────────────────────────────────────
let cachedClient: OAuth2Client | null = null;
let cachedCalendar: calendar_v3.Calendar | null = null;

export function getOAuthClient(): OAuth2Client {
  if (cachedClient) return cachedClient;
  const cfg = getConfig();
  const client = new google.auth.OAuth2(
    cfg.GOOGLE_CLIENT_ID,
    cfg.GOOGLE_CLIENT_SECRET,
    cfg.GOOGLE_REDIRECT_URI,
  );
  client.setCredentials({ refresh_token: cfg.GOOGLE_REFRESH_TOKEN });
  cachedClient = client;
  return client;
}

export function getCalendar(): calendar_v3.Calendar {
  if (cachedCalendar) return cachedCalendar;
  cachedCalendar = google.calendar({ version: 'v3', auth: getOAuthClient() });
  return cachedCalendar;
}

// ── Error classification ───────────────────────────────────────────────────────
type GaxiosLike = {
  code?: string | number;
  message?: string;
  response?: { status?: number; data?: { error?: string; error_description?: string } };
};

function isInvalidGrant(err: GaxiosLike): boolean {
  const data = err.response?.data;
  return (
    data?.error === 'invalid_grant' ||
    /invalid_grant/i.test(err.message ?? '')
  );
}

function statusOf(err: GaxiosLike): number | undefined {
  return err.response?.status;
}

function isRetryable(err: GaxiosLike): boolean {
  const s = statusOf(err);
  if (s === 429 || (s !== undefined && s >= 500 && s <= 504)) return true;
  const code = String(err.code ?? '');
  return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND'].includes(code);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CircuitOpenError extends Error {
  constructor() {
    super('Calendar circuit is open (invalid_grant). Re-authorize and restart.');
    this.name = 'CircuitOpenError';
  }
}

/**
 * Run a Calendar API call with retry/backoff. Trips the circuit (and alerts) on
 * `invalid_grant`; that error is permanent until re-auth, so we never retry it.
 * `idempotent` callers (insert with an idempotency key, patch/delete) are safe to
 * retry on 429/5xx.
 */
export async function withGoogleRetry<T>(
  label: string,
  fn: () => Promise<T>,
  maxAttempts = 4,
): Promise<T> {
  if (circuitOpen) throw new CircuitOpenError();

  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (raw) {
      const err = raw as GaxiosLike;

      if (isInvalidGrant(err)) {
        if (!circuitOpen) {
          circuitOpen = true;
          lastInvalidGrantAt = new Date().toISOString();
          log.error('google.invalid_grant — circuit opened', { label });
          if (alertHook) {
            try {
              await alertHook(
                '⚠️ Google authorization failed (invalid_grant). Calendar actions are disabled. ' +
                  'Re-run `yarn google-auth`, update GOOGLE_REFRESH_TOKEN, and restart the bot.',
              );
            } catch (hookErr) {
              log.error('alertHook failed', { err: String(hookErr) });
            }
          }
        }
        throw new InvalidGrantError();
      }

      attempt += 1;
      if (!isRetryable(err) || attempt >= maxAttempts) {
        const status = statusOf(err);
        const reason = err.response?.data?.error ?? err.message;
        log.error('google.call_failed', { label, status, reason, attempt });
        throw new GoogleApiError(`Google call "${label}" failed: ${reason ?? 'unknown'}`, status, reason);
      }

      const backoff = Math.min(8000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      log.warn('google.retry', { label, attempt, backoff, status: statusOf(err) });
      await sleep(backoff);
    }
  }
}

/**
 * HTTP status of a Google error, for callers that special-case 404/410/412.
 * Handles both raw gaxios errors and the `GoogleApiError` that `withGoogleRetry`
 * throws after wrapping a non-retryable failure.
 */
export function googleStatus(err: unknown): number | undefined {
  if (err instanceof GoogleApiError) return err.status;
  return statusOf(err as GaxiosLike);
}
