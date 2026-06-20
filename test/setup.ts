import { beforeEach } from 'vitest';
import { __resetConfigForTests } from '../src/config.js';

/**
 * A complete, valid fake environment so `getConfig()` succeeds in any test that
 * touches config (calendar, auth, scheduler). Individual tests can override a key
 * then call `resetConfig()` if they need a different value.
 */
export const TEST_BOT_TOKEN = '123456:TEST_BOT_TOKEN_ABCDEF';
export const TEST_CALENDAR_ID = 'padel-test@group.calendar.google.com';

export function applyTestEnv(overrides: Record<string, string> = {}): void {
  Object.assign(process.env, {
    BOT_TOKEN: TEST_BOT_TOKEN,
    BOT_USERNAME: 'padel_test_bot',
    WEBAPP_SHORT_NAME: 'padel',
    GOOGLE_CLIENT_ID: 'client-id',
    GOOGLE_CLIENT_SECRET: 'client-secret',
    GOOGLE_REDIRECT_URI: 'http://localhost:3000/oauth2callback',
    GOOGLE_REFRESH_TOKEN: 'refresh-token',
    GOOGLE_SCOPE: 'https://www.googleapis.com/auth/calendar.app.created',
    PADEL_CALENDAR_ID: TEST_CALENDAR_ID,
    TEAM_TIMEZONE: 'Europe/Chisinau',
    WEBAPP_URL: 'https://example.com',
    INITDATA_MAX_AGE_SECONDS: '3600',
    MORNING_REMINDER_HOUR: '7',
    REMINDER_LEAD_MINUTES: '60',
    REMINDER_POLL_SECONDS: '60',
    ADMIN_TELEGRAM_ID: '999',
    PORT: '3000',
    DB_PATH: ':memory:',
    ...overrides,
  });
  __resetConfigForTests();
}

beforeEach(() => {
  applyTestEnv();
});
