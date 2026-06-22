# Telegram Padel Calendar Bot

A Telegram bot for your padel team. Members join and leave a game roster directly in the chat using inline buttons; when enough players have gathered, the creator promotes the game to a dedicated Google Calendar. Registered players receive a Google Calendar invitation by email; unregistered players appear by name in the event description. The bot also sends a 1-hour-before reminder per match. All bot messages are in **Russian**. (A 07:00 morning digest is implemented but currently disabled — see `DIGEST_ENABLED` in `src/reminders/scheduler.ts`.)

## Documentation

- **[docs/RUNBOOK.md](docs/RUNBOOK.md)** — how to bring the bot back up locally after a reboot or tunnel restart (update `WEBAPP_URL` + BotFather, then `yarn start`).
- **[docs/PLAN.md](docs/PLAN.md)** — the full implementation plan: architecture, key design decisions, DB schema, and the ADR.
- **[docs/DESIGN_BRIEF.md](docs/DESIGN_BRIEF.md)** — the user-facing behavior: Mini App form, every bot message, and the end-to-end flows (in Russian).

## Architecture

The bot runs as a single always-on Node.js process combining:

- **grammY** (long-polling) — handles slash commands (`/create`, `/myevents`, `/allevents`, `/register`, `/help`) and inline-button callbacks (join, leave, create game)
- **Express** — serves the Mini App web form (static HTML/JS) and JSON API endpoints
- **googleapis** — creates/patches/deletes events on a dedicated "Padel" secondary Google Calendar; invites registered attendees by email; unregistered participants appear by name in the event description
- **better-sqlite3** — local SQLite database: members, events, participants, attendee snapshots, and reminder outbox
- **Scheduler** — a lightweight `setInterval` poller (every `REMINDER_POLL_SECONDS`) driving the 1-hour-before nudge per event (the 07:00 morning digest is implemented but currently disabled via `DIGEST_ENABLED`)

All datetimes are stored UTC and rendered in `TEAM_TIMEZONE`. OAuth uses a single personal Gmail account with a stored refresh token; the bot reads/writes only the dedicated Padel calendar, never the owner's personal calendar.

## Prerequisites

- **Node.js** ≥ 24 (LTS)
- **yarn** package manager
- A personal Gmail account (Google Cloud OAuth setup)
- A public HTTPS URL for the Mini App:
  - **Dev:** `cloudflared` or `ngrok` tunnel
  - **Prod:** Railway, Render, Fly.io, or a VPS+Caddy with a **persistent volume** for SQLite

## One-Time Setup

Follow these steps once to authorize the bot and configure your environment.

### 1. Create the Telegram Bot & Register the Mini App

1. Message [@BotFather](https://t.me/botfather) and `/newbot` to create your bot → copy `BOT_TOKEN`
2. Run `/newapp` to register a Mini App:
   - **App short name:** note this (e.g., `padel_create`)
   - **App URL:** your `WEBAPP_URL` (the public HTTPS URL where the bot serves the Mini App)
   - Copy the short name → `WEBAPP_SHORT_NAME`
3. **CRITICAL:** Add the bot to your team group and **promote it to ADMIN**
   - The bot must be an administrator to read other members' membership (`getChatMember`) and authorize actions
   - If the bot is not admin, `/create` will reply with a setup instruction instead of opening the Mini App

### 2. Set Up Google Cloud OAuth

1. [Create a new project](https://console.cloud.google.com) in Google Cloud
2. Enable the **Google Calendar API**
3. Create an **OAuth 2.0 Client** (Application type: Web application):
   - **Authorized redirect URIs:** `http://localhost:3000/oauth2callback` (used only by the auth script)
   - Copy `Client ID` → `GOOGLE_CLIENT_ID` and `Client Secret` → `GOOGLE_CLIENT_SECRET`
4. **CRITICAL:** [Configure the OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent):
   - Publish to **Production** (accept the unverified-app warning)
   - Scopes in Testing status issue refresh tokens that **expire after 7 days**; Production issues long-lived tokens

### 3. Install Dependencies

```bash
yarn install
```

### 4. Set Environment Variables

```bash
cp .env.example .env
```

Fill in the variables in `.env`:

- `BOT_TOKEN` — from BotFather
- `BOT_USERNAME` — your bot username (no `@`)
- `WEBAPP_SHORT_NAME` — from BotFather `/newapp`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — from Google Cloud
- `GOOGLE_REDIRECT_URI` — `http://localhost:3000/oauth2callback`
- `TEAM_TIMEZONE` — IANA tz (e.g., `Europe/Chisinau`)
- `WEBAPP_URL` — public HTTPS URL (dev: your tunnel URL; prod: your domain)
- `ADMIN_TELEGRAM_ID` — your user ID (get it via `/start` or bot commands)
- Other variables (leave defaults unless you have a reason to change)

**Secrets:** `GOOGLE_REFRESH_TOKEN` is sensitive — never commit `.env` to version control.

### 5. Authorize Google Calendar Access

Run the one-time OAuth authorization:

```bash
yarn google-auth
```

This opens your browser to consent, then prints `GOOGLE_REFRESH_TOKEN` to the console. Paste it into `.env`.

### 6. Create the Dedicated Padel Calendar

Run:

```bash
yarn setup-calendar
```

This creates a secondary "Padel" calendar in your Google account (run only once; safe to re-run). The script prints `PADEL_CALENDAR_ID` — paste it into `.env`.

## Running

Start the bot:

```bash
yarn start
```

For development with file watch:

```bash
yarn dev
```

> 🔁 **Running locally behind a tunnel?** See **[docs/RUNBOOK.md](docs/RUNBOOK.md)** for the
> exact steps to bring the bot back up after closing your laptop or restarting the tunnel —
> including updating `WEBAPP_URL` + the BotFather URL (the free `trycloudflare` address
> changes on every restart).

The bot runs as a **single instance**. For production, ensure:

- The process stays running (use a process manager like systemd, PM2, or your host's native supervisor)
- HTTPS is configured and the `WEBAPP_URL` is reachable
- The SQLite database file is on a **persistent volume** (default: `./data/bot.sqlite`)

## Commands

| Command | Description |
|---|---|
| `/start` / `/help` | Explains the bot and how to use it. Warns if the bot isn't a group admin. |
| `/register <email>` | Save your Google email (optional — you can join games without it). With an email you get a Google Calendar invitation when the game is created. Also stores your Telegram display name for participant lists. |
| `/create` | Opens the Mini App to set date and time, then posts a live roster card in the chat. The event title is fixed ("Падел 🎾"). |
| `/myevents` | Lists upcoming games where you are a participant (no registration required). Each event has a single ⚙️ Управление button. |
| `/allevents` | Lists all upcoming games in the group. Each event has a single ⚙️ Управление button. |

> In **forum** groups, run `/create` inside the topic you want the game posted in — the roster card and all subsequent messages (reminders, deletion notice) appear in that same topic.

## Environment Variables

| Variable | Description |
|---|---|
| `BOT_TOKEN` | Telegram bot token from @BotFather |
| `BOT_USERNAME` | Bot username (no `@`), used to build Mini App URLs |
| `WEBAPP_SHORT_NAME` | Mini App short name from BotFather `/newapp` |
| `GOOGLE_CLIENT_ID` | Google Cloud OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client secret (store as a secret) |
| `GOOGLE_REDIRECT_URI` | OAuth redirect URI (dev: `http://localhost:3000/oauth2callback`) |
| `GOOGLE_REFRESH_TOKEN` | Long-lived refresh token from `yarn google-auth` (store as a secret) |
| `GOOGLE_SCOPE` | Calendar scope (default: `calendar.app.created`; fallback: `calendar`) |
| `PADEL_CALENDAR_ID` | Google Calendar ID for the dedicated "Padel" calendar (persisted by `setup-calendar`) |
| `TEAM_TIMEZONE` | IANA timezone for the team (e.g., `Europe/Chisinau`) |
| `PADEL_TOPIC_ID` | Optional forum topic id. When set, **all** padel messages (roster, reminders, deletion notice, digest) go to that one topic, overriding the topic of `/create`. Empty → each event uses the topic it was created in. |
| `WEBAPP_URL` | Public HTTPS URL where the Mini App is served |
| `INITDATA_MAX_AGE_SECONDS` | Max age of Telegram `initData` (default: 3600 = 1 hour) |
| `MORNING_REMINDER_HOUR` | Local hour (in `TEAM_TIMEZONE`) for the 07:00 morning digest (default: 7) |
| `REMINDER_LEAD_MINUTES` | Minutes before an event to send the nudge reminder (default: 60) |
| `REMINDER_POLL_SECONDS` | Scheduler tick interval (default: 60) |
| `MIN_PLAYERS` | Players needed before the «▶️ Создать игру» button appears and the game hits the calendar (default: 4, integer ≥ 2) |
| `ADMIN_TELEGRAM_ID` | Your Telegram user ID; receives health alerts and re-auth notifications |
| `PORT` | HTTP port (default: 3000) |
| `DB_PATH` | SQLite database file path (default: `./data/bot.sqlite`) |

## How It Works

1. **Register (optional):** Run `/register your-email@gmail.com` once per group to save your Google email. Without a registered email you can still join games — you just won't receive a Google Calendar invitation (your name will appear in the event description instead).
2. **Create:** Any member runs `/create` → taps **➕ Создать игру** → the Mini App opens:
   - The title is fixed ("Падел 🎾") — there is no title field
   - Pick the **date** in the custom calendar (vertical month scroll; past dates are disabled)
   - Pick **start** time; **end** auto-fills to start +1h (editable)
   - Tap **Создать**
   - The bot posts a live **roster card** in the chat (the creator is automatically added as the first participant)
3. **Gathering:** Anyone in the group taps **✅ Записаться** on the roster card to join. Each join or leave silently deletes the old card and reposts a fresh one so the current roster always floats to the bottom. The roster shows filled slots and empty placeholders up to `MIN_PLAYERS` (default 4):
   ```
   🎾 Падел 🎾
   📅 <русская дата>
   👥 Состав: 2/4+

   1. ✅ Имя ✉️ (кликабельно)
   2. ✅ Имя
   3. ⏳ Свободно
   4. ⏳ Свободно

   ⏳ Нужно ещё 2
   ✉️ — получит инвайт в календарь
   ```
   The `✉️` marker flags players who registered an email (`/register`) and will therefore receive a Google Calendar invite. It and the legend line only appear once at least one player is registered.
4. **Promote to calendar:** Once `MIN_PLAYERS` players have joined, the **▶️ Создать игру** button appears. Only the creator can press it. On press:
   - Players who have run `/register` (have a saved email) become Google Calendar **attendees** — they receive an invitation by email
   - Unregistered players are listed by name in the event **description** so the full roster is visible in the calendar
   - The roster card is reposted with a notification ping; its status line updates to `✅ Игра создана в календаре`
   - The ▶️ button disappears; join/leave continue to work and silently patch Google's attendee list
5. **Manage:** Every roster card (and each `/myevents`/`/allevents` entry) has a single **⚙️ Управление** button. It opens the Mini App management screen (creator only — the server enforces this with HTTP 403 for anyone else). The management screen lets the creator edit the date/time or delete the event:
   - **Edit** (Сохранить) — patches Google with the new schedule; sends update emails to registered attendees
   - **Delete** (🗑 Удалить событие, with confirm) — removes the event from Google, deletes the roster card, and posts `❌ Игра удалена: **Падел 🎾**` to the chat
6. **Empty gathering auto-delete:** If the last player leaves a `gathering` event (one not yet promoted to the calendar), the event and its roster card are silently removed.
7. **Stale gathering cleanup:** A `gathering` whose start time passes without being promoted is tombstoned: the roster card is edited to `❌ Падел 🎾 — игра не состоялась (не набралось игроков).` and the local row is dropped.
8. **Reminders:**
   - **1-hour nudge:** a reminder `REMINDER_LEAD_MINUTES` minutes before each active event, mentioning all participants by name, posted into the event's topic
   - **07:00 digest:** implemented but **currently disabled** (toggle `DIGEST_ENABLED` in `src/reminders/scheduler.ts` to re-enable)

## Testing

Run the test suite:

```bash
yarn test
```

Watch mode (re-run on changes):

```bash
yarn test:watch
```

Type-check the codebase:

```bash
yarn typecheck
```

## Troubleshooting

**Bot not admin**
- The bot must be promoted to admin in the group. If it isn't, `/create` will reply with setup instructions instead of opening the Mini App.
- Add the bot to the group, then open group Settings → Administrators and promote it.

**`invalid_grant` error**
- Your refresh token has expired or been revoked. Re-run `yarn google-auth` to re-authorize, then paste the new token into `.env`.
- The bot will DM the `ADMIN_TELEGRAM_ID` when this happens.
- Note: OAuth tokens in Testing status expire after 7 days; ensure your Google Cloud project's OAuth consent screen is published to **Production**.

**Invitations not appearing in attendees' calendars**
- Google sends the invitation, but attendees see it in their email/notification first. Whether it auto-adds to their calendar depends on their Google settings.
- Attendees may need to open the invite and click "Add to calendar" or RSVP for it to appear in their own calendars.
- This is expected behavior and not a bug.

**Reminders not sending**
- Ensure the bot is running as a single instance (not multiple processes).
- Check that `TEAM_TIMEZONE` is a valid IANA timezone.
- The 1-hour nudge is the only reminder currently active. The 07:00 morning digest is disabled (`DIGEST_ENABLED = false` in `src/reminders/scheduler.ts`); `MORNING_REMINDER_HOUR` has no effect until it's re-enabled.

## Privacy

The bot only ever reads and writes the dedicated `PADEL_CALENDAR_ID` calendar. Your personal Google Calendar and private events are never touched or exposed, regardless of the OAuth scope.

## Scripts

Available npm scripts (via `yarn`):

- `yarn start` — Run the bot (production)
- `yarn dev` — Run with file watch (development)
- `yarn typecheck` — Run TypeScript type checker
- `yarn test` — Run the test suite (vitest)
- `yarn test:watch` — Run tests in watch mode
- `yarn google-auth` — One-time OAuth authorization (produces `GOOGLE_REFRESH_TOKEN`)
- `yarn setup-calendar` — One-time: create the Padel calendar (produces `PADEL_CALENDAR_ID`)
