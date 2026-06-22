import { z } from 'zod';
import { IANAZone } from 'luxon';

/**
 * zod-validated environment loader. Fails fast at boot with a readable error
 * if anything required is missing or malformed. Import `config` everywhere
 * instead of touching `process.env` directly.
 */

const trimmed = z.string().transform((s) => s.trim());
const nonEmpty = trimmed.pipe(z.string().min(1));

const ianaTimezone = nonEmpty.refine((tz) => IANAZone.isValidZone(tz), {
  message: 'must be a valid IANA timezone (e.g. Europe/Chisinau)',
});

const intFromString = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? String(def) : v.trim()))
    .pipe(z.coerce.number().int());

// Optional positive int → null when unset/empty.
const optionalPositiveInt = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : null))
  .pipe(z.union([z.null(), z.coerce.number().int().positive()]));

const EnvSchema = z.object({
  // Telegram
  BOT_TOKEN: nonEmpty,
  BOT_USERNAME: nonEmpty.transform((s) => s.replace(/^@/, '')),
  WEBAPP_SHORT_NAME: nonEmpty,

  // Google
  GOOGLE_CLIENT_ID: nonEmpty,
  GOOGLE_CLIENT_SECRET: nonEmpty,
  GOOGLE_REDIRECT_URI: nonEmpty.pipe(z.string().url()),
  GOOGLE_REFRESH_TOKEN: nonEmpty,
  GOOGLE_SCOPE: nonEmpty,
  PADEL_CALENDAR_ID: nonEmpty,

  // App
  TEAM_TIMEZONE: ianaTimezone,
  // Optional: force ALL padel messages into one forum topic (overrides the topic
  // captured from /create). Unset → messages follow the event's own topic.
  PADEL_TOPIC_ID: optionalPositiveInt,
  WEBAPP_URL: nonEmpty.pipe(z.string().url()),
  INITDATA_MAX_AGE_SECONDS: intFromString(3600).pipe(z.number().int().positive()),
  MORNING_REMINDER_HOUR: intFromString(7).pipe(z.number().int().min(0).max(23)),
  REMINDER_LEAD_MINUTES: intFromString(60).pipe(z.number().int().positive()),
  REMINDER_POLL_SECONDS: intFromString(60).pipe(z.number().int().positive()),
  // Minimum players before "Создать игру" appears and the game can hit the calendar.
  MIN_PLAYERS: intFromString(4).pipe(z.number().int().min(2)),
  ADMIN_TELEGRAM_ID: intFromString(0).pipe(z.number().int()),
  PORT: intFromString(3000).pipe(z.number().int().positive()),
  DB_PATH: trimmed
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : './data/bot.sqlite')),
});

export type AppConfig = z.infer<typeof EnvSchema>;

/**
 * Parse a record of env vars into a validated config. Exposed for tests so the
 * scripts can validate a partial subset without booting the whole app.
 */
export function parseConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

/**
 * Lazily-validated singleton. The first access validates `process.env`.
 * Lazy so that importing a module for unit testing does not require a full env.
 */
let cached: AppConfig | null = null;
export function getConfig(): AppConfig {
  if (cached === null) cached = parseConfig();
  return cached;
}

/** Test-only: reset the memoised config. */
export function __resetConfigForTests(): void {
  cached = null;
}
