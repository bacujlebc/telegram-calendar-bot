import '../src/loadEnv.js';
import { google } from 'googleapis';

/**
 * ONE-TIME: create the dedicated "Padel" secondary calendar and print its id to
 * persist as PADEL_CALENDAR_ID. Idempotent: if PADEL_CALENDAR_ID is already set
 * and still exists, it verifies and exits without creating a duplicate.
 *
 * Calendar CREATION requires the `calendar` or `calendar.app.created` scope (the
 * `calendar.events` fallback cannot create calendars).
 *
 *   yarn setup-calendar
 */

function need(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`✗ Missing ${key} in your environment / .env`);
    process.exit(1);
  }
  return v;
}

const clientId = need('GOOGLE_CLIENT_ID');
const clientSecret = need('GOOGLE_CLIENT_SECRET');
const redirectUri = need('GOOGLE_REDIRECT_URI');
const refreshToken = need('GOOGLE_REFRESH_TOKEN');
const timeZone = process.env.TEAM_TIMEZONE ?? 'Europe/Chisinau';
const summary = process.env.PADEL_CALENDAR_NAME ?? 'Padel';

const oauth2 = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
oauth2.setCredentials({ refresh_token: refreshToken });
const calendar = google.calendar({ version: 'v3', auth: oauth2 });

async function main(): Promise<void> {
  const existingId = process.env.PADEL_CALENDAR_ID;
  if (existingId) {
    try {
      const res = await calendar.calendars.get({ calendarId: existingId });
      console.log(`✓ PADEL_CALENDAR_ID already set and valid: ${res.data.id} ("${res.data.summary}")`);
      console.log('Nothing to do.');
      return;
    } catch {
      console.log('PADEL_CALENDAR_ID is set but not reachable — creating a fresh calendar.');
    }
  }

  const res = await calendar.calendars.insert({ requestBody: { summary, timeZone } });
  if (!res.data.id) {
    console.error('✗ calendars.insert returned no id.');
    process.exit(1);
  }
  console.log('\n──────────────────────────────────────────────');
  console.log(`Created calendar "${summary}" (${timeZone}).`);
  console.log('Add this to your .env:\n');
  console.log(`PADEL_CALENDAR_ID=${res.data.id}`);
  console.log('──────────────────────────────────────────────\n');
}

main().catch((err) => {
  console.error('✗ Failed to create the calendar:', err?.message ?? err);
  process.exit(1);
});
