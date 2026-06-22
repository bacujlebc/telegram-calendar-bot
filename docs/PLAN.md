# Telegram Padel Calendar Bot — Implementation Plan

## Context

> **Note:** This section, the Architecture diagram, Decisions 7/14/16/17, the Files-to-create list, the Mini App flow description, and the Verification section below were written for the original v1 design. **Decision 23** documents the current gather-in-chat lifecycle that supersedes them. The historical text is preserved for ADR context.

We are building a Telegram bot for a team group that syncs events to Google Calendar. Any group member can run a **Create** action, which opens a **Telegram Mini App popup** (web form) to enter event **name, start/end time, and participants**. The bot creates the event on a **dedicated Google Calendar** owned by one personal Gmail account, adds the chosen participants as **attendees by email** (the creator can include themselves via an **"include me" checkbox, default on**), and Google sends them invitations so the event can appear in each participant's own Google Calendar. Two list commands round it out: `/myevents` (events I'm an attendee of) and `/allevents` (all team events), each event offering **Edit / Cancel** actions. The bot also sends two **reminders** per match (a 07:00 morning digest + a 1‑hour‑before nudge). Events have **no participant cap** — any number of players is allowed (the team has played 7+).

**Why these choices (decided with the user):**
- **Personal Gmail account** → a Google *service account* cannot invite attendees on personal Gmail (requires Workspace domain‑wide delegation). So we use **single‑owner OAuth**: the operator authorizes once, we store a refresh token, and all events are created as that user.
- **Privacy isolation** → the operator's personal calendar holds birthdays, trips, etc. that the team must not see. Isolation comes from a **separate secondary calendar** ("Padel"): the bot only ever reads/writes that one calendar **by id** and never references the primary calendar in code — so personal events are never exposed *regardless of scope*. The narrow **`calendar.app.created`** scope is **defense‑in‑depth** on top of that, with the broader `calendar` scope as a documented fallback (see Decision 9).
- **Mini App popup** → closest match to the requested "popup". Because the bot must work **in a group**, it is launched as a **direct‑link Mini App** (see Decision 1), plus Telegram `initData` validation on the backend.

> This is a **greenfield** repo (currently only `PLAN.md`). Stack below is a fresh choice aligned with the available local tooling (Node 24, yarn).
>
> **v2 note:** this revision folds in a Codex+Gemini cross-check (`/ccg`). Key changes vs v1: dropped the `create_sessions` table (redundant — authorize per request), `events.patch` instead of `events.update`, **bot must be a group admin**, UTC datetime storage, an attendee snapshot + etag for `/myevents`/reconciliation, reminder outbox + per-chat digest claim, persist (not name-lookup) the calendar id, and a Production hardening section.

## Stack

- **Runtime:** Node.js 24 + TypeScript, yarn.
- **Bot framework:** [grammY](https://grammy.dev) (TS‑first). Long‑polling for commands (no public webhook needed for the bot).
- **Web/API server:** Express — serves the Mini App static files and the JSON API the Mini App calls.
- **Google:** `googleapis` (OAuth2 + Calendar v3).
- **Storage:** `better-sqlite3` — user↔email map, event/attendee snapshot, reminder outbox.
- **Telegram Mini App auth:** `@telegram-apps/init-data-node` — verifies initData HMAC + `auth_date` freshness.
- **Reminder scheduler:** `node-cron` (or a 60s `setInterval` poller).
- **Dates/timezones:** `luxon` — DST-safe conversion; **all DB datetimes stored UTC**, rendered in `TEAM_TIMEZONE` for display.
- **Config validation:** `zod` over `process.env`.

## Architecture overview

```
Telegram group (bot is an ADMIN)
  │  /create  →  bot replies with a URL button → https://t.me/<bot>/<app>?startapp=c_<chat_id>
  │  /myevents,/allevents → list with per-event ✏️ Edit (URL button ?startapp=e_<surrogate_id>) + 🗑 Cancel (callback)
  ▼
Mini App (direct link, HTTPS web form)
  │  reads start_param (c_<chat_id> | e_<surrogate_id>) + initData (signed)
  │  GET  /api/members            (Authorization: tma <initData>)   → registered users for that chat
  │  POST /api/events             (Authorization: tma <initData>)   → create
  │  GET/PATCH /api/events/:sid   (Authorization: tma <initData>)   → prefill / edit
  ▼
Express API  — on EVERY request: verify initData HMAC + auth_date age → derive trusted user_id;
  parse start_param for chat/event ref; AUTHORIZE via getChatMember (and creator/admin for edit/cancel).
  ▼
googleapis OAuth2 (single refresh token)
  events.insert / events.patch / events.delete on the dedicated PADEL calendar, sendUpdates:'all'
  ▼
► Google emails invitations ► event appears in attendees' calendars per their settings
```

The bot (grammY long‑polling) and the Express server run in **one always‑on Node process** (single instance — see Decision 22).

## Key design decisions & gotchas (must respect)

1. **Mini Apps in groups must use a Direct Link, not an inline/keyboard `web_app` button.** `InlineKeyboardButton.web_app` / `KeyboardButton.web_app` only work in **private** chats (verified). For a group, register a Mini App in BotFather (short name) and open `https://t.me/<bot>/<app>?startapp=<ref>` from a **URL inline button**. `startapp` arrives as `WebApp.initDataUnsafe.start_param`. Direct‑link Mini Apps carry `chat_type`/`chat_instance` but **no real `chat_id`** — so chat context travels in `start_param`, authorized server‑side.
2. **No session table — authorize every request.** `start_param` encodes a resource ref only: `c_<chat_id>` (create) or `e_<surrogate_id>` (edit). It is **not trusted** as authorization. On **every** API call the backend: (a) verifies the `initData` HMAC and a strict `auth_date` max age (`INITDATA_MAX_AGE_SECONDS`) → trusted `user_id`; (b) resolves the ref (for edit, `surrogate_id → (chat_id, google_event_id)`); (c) **authorizes** via `getChatMember(chat_id, user_id)` (member for create/list; **creator or admin** for edit/cancel). A forged `start_param` fails authorization because the user must actually be a member/creator. This removes the v1 token table, TTL, and single‑use logic (reuse is harmless — creating events is the allowed action). `start_param` is part of the signed initData, so it can't be tampered mid‑session.
3. **The bot MUST be a group admin.** `getChatMember` is only guaranteed to return *other* users' membership when the bot is an administrator in that chat (verified, Bot API). Our entire authorization model depends on it, as do deleting the `/create` prompt message and reading updates. Document "promote the bot to admin" in setup; if the bot is not admin, `/create` replies with an instruction instead of failing silently.
4. **Group privacy mode is fine for commands.** A bot in a group receives `/commands`. All entry points are slash commands. Do **not** rely on free‑text capture in the group.
5. **Service account is dead on personal Gmail** — single‑owner OAuth; a one‑time script produces the refresh token.
6. **OAuth app MUST be published to "Production".** Testing status issues refresh tokens that **expire after 7 days** for non‑basic scopes (verified). Publish to Production (owner accepts the unverified‑app warning). Handle `invalid_grant` operationally — see Decision 21.
7. **Participants & invites.** To add a Google attendee we need an email. Team members `/register their-google-email@x.com` once; the picker lists registered members. (Inviting **unregistered raw emails** is a product decision — see "Open product decisions".) Always `sendUpdates:'all'` on insert/patch/delete so Google emails invitations/updates/cancellations.
8. **Invitation appearance is not guaranteed automatic.** Google sends the invite, but auto‑adding to a calendar depends on the invitee's settings and may require RSVP/Add. Acceptance criteria say "invite sent & received," not "always auto‑visible."
9. **Privacy from the dedicated calendar; scope is defense‑in‑depth.** The bot reads/writes only `PADEL_CALENDAR_ID`, never the primary calendar, so personal events are never exposed *regardless of scope*. **Verified:** `events.insert`/`patch`/`delete` with `attendees` + `sendUpdates` are supported under `calendar.app.created`; **but `CalendarList.list` is NOT** — so we **persist `PADEL_CALENDAR_ID`** after creation and never "find by name". The **fallback** `calendar.events` scope **cannot create** a secondary calendar — so calendar *creation* must run under `calendar` (or `calendar.app.created`); the spike picks the runtime scope. Privacy under any fallback remains code‑enforced (only the Padel id is touched); only API‑level isolation weakens.
10. **initData stays out of query strings.** Send `Authorization: tma <initData>` as a header on every API call; the `start_param` ref is read from initData, not from URL query params our code logs.
11. **`startapp` ref must be URL‑safe.** `startapp` allows ≤512 chars, charset `[A-Za-z0-9_-]` (verified). `c_<chat_id>` / `e_<surrogate_id>` are integers (chat_id may be negative → keep the `-`, which is allowed). No base64 padding chars.
12. **Don't hand‑roll initData validation.** Use `@telegram-apps/init-data-node`; enforce HMAC **and** a concrete `auth_date` max age.
13. **Timezone & DST.** The form's `datetime-local` is naive wall‑clock. Combine with the user's IANA tz, convert to a **UTC instant** via luxon for storage, and send Google `start: { dateTime, timeZone }`. **Reject DST‑nonexistent local times** and disambiguate fall‑back duplicates rather than guessing. Never use raw `Date` for tz math.
14. **Edit / Cancel.** `/myevents` & `/allevents` render each event with **✏️ Edit** (a **URL button** → `?startapp=e_<surrogate_id>`, opens the Mini App in edit mode) and **🗑 Cancel** (a **callback button**, `callback_data="cxl:<surrogate_id>"` — small int, well under Telegram's 64‑byte cap; Google event ids are too long to use directly). Buttons are visible to all members; **authorization is enforced server‑side on every step** (creator or chat admin), so unauthorized taps get a polite "not allowed." Surrogate ids are always resolved as `(chat_id, surrogate_id)` to prevent cross‑chat reference. **Edit uses `events.patch` with the stored `etag` as an `If-Match` precondition** (NOT `events.update`, which is a full replace that wipes attendees/metadata); a stale etag → reload & retry. **Cancel** → inline Yes/No (callbacks) → `events.delete` (`sendUpdates:'all'`) → prune local rows → post "match cancelled" to the chat.
15. **Reminders — two per event, `TEAM_TIMEZONE`, outbox‑backed.** A scheduler (~60s) drives a `reminder_outbox` keyed `(event_id, type)` where `type ∈ {morning, hour}`:
    - **Morning digest at 07:00** (`MORNING_REMINDER_HOUR`): once local ≥ 07:00, for each active chat with events **later today** (today computed in `TEAM_TIMEZONE` → UTC bounds), **claim the whole chat's digest for that date in one transaction** (per‑`(chat_id,date)` key) so overlapping ticks can't send a split/partial digest; send one message; record sent.
    - **1‑hour‑before nudge:** for events in `[start-60m, start)` not yet sent, claim the outbox row, send, record `sent_at`.
    The outbox tracks `attempts`/`sent_at`: claim → send → mark sent; **on send failure, leave unsent for bounded retry** (avoids the v1 "claim‑then‑drop" hole) while a unique `(event_id,type)` prevents duplicates. Range checks (not exact ticks) so reminders still fire after a restart. Mentions use `tg://user?id=` text‑mentions (resolved from the attendee snapshot).
16. **"Include me" checkbox** (default **on**): adds the submitter's registered email to attendees (deduped). If checked but unregistered, offer to register inline (or a clear "run /register first").
17. **No participant cap** — unlimited players, no waitlist; multi‑select picker, nothing to enforce.
18. **DB↔Google drift & reconciliation.** Google is the source of truth, but we keep a local **snapshot** (event + attendees + `etag` + `status`) for fast `/myevents` and mentions. A periodic **sync** (and lazy handling: on **404/410** during any op, prune the local row; on conflict, refresh from Google) keeps them aligned despite manual edits/deletes in Google's own UI.
19. **Create reliability (no orphans).** Generate a client‑side **idempotency key** stored in the Google event's `extendedProperties.private`; write a **pending** local row before `events.insert`, flip to active after, and reconcile pending rows on boot (look up by idempotency key) so a crash between Google‑write and DB‑write self‑heals.
20. **Bot removal / membership.** Handle `my_chat_member` updates to track add/remove; **catch 403 on every Telegram call** and mark the chat inactive (stop reminders); reactivate on re‑add. Upsert `telegram_username` on any interaction (usernames go stale).
21. **OAuth `invalid_grant` is operational, not a log line.** Circuit‑break Calendar writes, alert the admin (DM), and expose a health status; surface a clear re‑authorize runbook. Store the refresh token as a **secret** (secret manager / encrypted env, never logged); document rotation/re‑auth.
22. **Retries & single instance.** Bounded exponential backoff for Google/Telegram **429/5xx** (with idempotency keys). Run **exactly one** process (the long‑poller + scheduler must be a singleton); if ever scaled, add a leader lock.
23. **Gather-in-chat lifecycle (supersedes Decisions 7, 14, 16, 17; removes `GET /api/members`).** The original model (participant picker in the Mini App + immediate Google write + per-event ✏️/🗑 inline buttons + cxl confirmation flow) has been replaced by a two-phase roster-first model:
    - **Phase 1 — `gathering`:** `POST /api/events` creates a local-only row with status `gathering` and auto-adds the creator as the first participant. The bot immediately posts a **live roster card** with `✅ Записаться` / `🚪 Выписаться` / `▶️ Создать игру` / `⚙️ Управление` inline buttons. On every join/leave the bot deletes the old message and reposts a fresh one (floats to bottom); join/leave reposts are silent (`disable_notification`), create/promote reposts ping the group.
    - **Phase 2 — promote to `active`:** Once `MIN_PLAYERS` (default 4, env var, int ≥ 2) participants have joined, the creator taps `▶️ Создать игру` (callback `mkgame:<sid>`). `promoteToGame()` runs the existing no-orphans idempotency-key flow to create the Google Calendar event. Registered participants (those with a saved email) become Google attendees (`sendUpdates:'all'`); unregistered participants appear by name in the event **description**, so the full roster is always visible. After promotion, join/leave silently patch Google's attendee list (`syncGameRoster`, `sendUpdates:'none'`).
    - **Management is creator-only via Mini App.** The `⚙️ Управление` URL button opens the Mini App in manage mode (`e_<sid>`). The form shows only date/time (no participant picker) and a `🗑 Удалить событие` delete button (with `tg.showConfirm`). `DELETE /api/events/:sid` removes from Google, deletes the roster message, and posts `❌ Игра удалена: <b>Падел 🎾</b>` to the chat. Non-creators get HTTP 403 (`Управлять игрой может только её создатель.`).
    - **`/register` is now optional.** Any chat member can join a game without having run `/register`. An email is only needed to receive a Google Calendar invitation.
    - **Empty gathering auto-delete.** When the last participant leaves a `gathering`, the event and its roster message are deleted silently.
    - **Stale gathering reaper (`reconcileStaleGathering`).** A periodic pass tombstones `gathering` events whose start time has passed: edits the roster message to `❌ <s>Падел 🎾</s> — игра не состоялась (не набралось игроков).` and deletes the local row.
    - **`/myevents` now queries participants, not attendees.** It returns events where the caller is in `event_participants` (no registration required). `/allevents` is unchanged.
    - **`GET /api/members` is removed.** The Mini App no longer fetches or renders a member list.

## First implementation spike (do this before building the rest)

Run a minimal OAuth spike to pick the runtime scope and confirm invites: authorize, create the "Padel" secondary calendar, `events.insert` one event with `attendees:[{email}]` + `sendUpdates:'all'`, and **confirm a real attendee receives the invitation** (Codex/docs say insert+sendUpdates are supported under `calendar.app.created`; verify delivery end‑to‑end). Persist the returned `PADEL_CALENDAR_ID`. Decide scope: **`calendar.app.created`** if invites deliver; else **`calendar`** (privacy still code‑enforced). Note: the fallback `calendar.events` cannot create the calendar, so do creation under `calendar`/`calendar.app.created`. The Google Calendar MCP tools here can't settle this (own auth/scope) — use a real OAuth spike.

## Files to create

```
src/
  index.ts                 # boot: grammY (polling) + Express + scheduler; reconcile pending rows
  config.ts                # zod-validated env loader
  bot/
    bot.ts                 # grammY Bot instance; require-admin check; my_chat_member handler
    commands.ts            # /start /help /register /create /myevents /allevents
    callbacks.ts           # 🗑 Cancel: cxl:<sid> → confirm → delete
    keyboards.ts           # URL button (create) + per-event Edit(URL)/Cancel(callback) buttons
  server/
    app.ts                 # Express: static webapp + /api routes
    auth.ts                # initData verify (HMAC + auth_date max age) + start_param parse + authorize()
    routes/
      events.ts            # POST /api/events; GET/PATCH /api/events/:sid (sid = surrogate, scoped by chat)
      members.ts           # GET /api/members
  google/
    client.ts              # OAuth2 client; invalid_grant circuit-breaker; retry/backoff wrapper
    calendar.ts            # ensurePadelCalendar(persist id), createEvent(idempotencyKey), patchEvent(etag), deleteEvent, getEvent
  reminders/
    scheduler.ts           # poller: morning per-(chat,date) claim + 1h outbox; retry on failure
  sync/
    reconcile.ts           # periodic Google→DB sync; prune on 404/410; refresh etag/attendees
  db/
    index.ts               # better-sqlite3 + stepped migrations via PRAGMA user_version; indexes
    members.ts             # upsertMember (+ username refresh), getMembersByChat, getMember
    events.ts              # createPending, activate(idemKey), getByChat, getBySurrogate(chat_id,sid), updateFromGoogle, delete
    attendees.ts           # snapshot upsert/list; for /myevents (by email) + mentions
    outbox.ts              # claimMorningDigest(chat_id,date), claimHour(event_id), markSent, dueRetries
    chats.ts               # upsert, setActive(false on 403)/true (on re-add), isActive
webapp/
  index.html               # form (title, start, end, participants, "include me") — create & edit; FOUC-safe theme
  app.js                   # reads initData + start_param; create vs edit; prefill; POST/PATCH; close
  style.css                # Telegram theme-aware styling
scripts/
  google-auth.ts           # ONE-TIME: consent → refresh token (scope per spike)
  setup-calendar.ts        # ONE-TIME: create Padel calendar, PRINT+persist PADEL_CALENDAR_ID (no name-lookup)
.env.example
package.json
tsconfig.json
README.md                  # BotFather (+ Mini App short name, promote bot to ADMIN), Google OAuth, hosting
```

### Database schema (SQLite — all datetimes UTC ISO-8601 `…Z`)
```sql
CREATE TABLE members (
  chat_id INTEGER NOT NULL,
  telegram_user_id INTEGER NOT NULL,
  telegram_username TEXT,                      -- refreshed on each interaction (goes stale)
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, telegram_user_id)
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,        -- short surrogate for callback_data / startapp (Google ids >64B)
  google_event_id TEXT UNIQUE,                 -- NULL while pending
  idempotency_key TEXT NOT NULL UNIQUE,        -- mirrored to Google extendedProperties.private
  etag TEXT,                                   -- for events.patch If-Match (optimistic concurrency)
  status TEXT NOT NULL DEFAULT 'pending',      -- 'pending' | 'active' | 'cancelled'
  chat_id INTEGER NOT NULL,
  creator_telegram_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  start_utc TEXT NOT NULL,                     -- UTC instant; lexicographic compare is valid
  end_utc TEXT NOT NULL,
  tz TEXT NOT NULL,                            -- original IANA zone (for display/edit)
  created_at TEXT NOT NULL
);
CREATE INDEX ix_events_chat_start ON events(chat_id, start_utc);
CREATE INDEX ix_events_start_status ON events(start_utc, status);

CREATE TABLE event_attendees (                 -- snapshot for /myevents + mentions (reconciled from Google)
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  telegram_user_id INTEGER,                    -- resolved when the email is a registered member
  response_status TEXT,                        -- needsAction/accepted/declined (from Google, optional)
  PRIMARY KEY (event_id, email)
);
CREATE INDEX ix_attendees_email ON event_attendees(email);

CREATE TABLE reminder_outbox (                  -- crash-safe, dedup, retryable
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                           -- 'hour'
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  PRIMARY KEY (event_id, type)
);
CREATE TABLE digest_sent (                       -- one morning digest per chat per local date
  chat_id INTEGER NOT NULL,
  local_date TEXT NOT NULL,                      -- YYYY-MM-DD in TEAM_TIMEZONE
  sent_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, local_date)
);
CREATE TABLE chats (
  chat_id INTEGER PRIMARY KEY,
  is_active INTEGER NOT NULL DEFAULT 1,          -- 0 on 403 / removal; 1 on re-add
  updated_at TEXT NOT NULL
);
```

## Commands

| Command | Behavior |
|---|---|
| `/start`, `/help` | Explain the bot; instruct `/register email`; warn if the bot isn't an admin. |
| `/register <email>` | Upsert `members` for (chat, user); refresh username. |
| `/create` | Reply with a URL button → Mini App (`?startapp=c_<chat_id>`). |
| `/myevents` | Upcoming events where the caller's email is in the attendee snapshot. Per-event ✏️/🗑. `TEAM_TIMEZONE`. |
| `/allevents` | All upcoming events for this chat. Per-event ✏️/🗑. |

## Mini App flow (the "popup")

1. `/create` → bot replies with a URL button → opens `…?startapp=c_<chat_id>`.
2. `app.js` → `WebApp.ready()`, reads `initData` + `start_param`; `GET /api/members` (`Authorization: tma <initData>`) → participant checklist. Backend authorizes (member of `chat_id`).
3. User fills title/start/end, picks participants, leaves **"include me"** on/off, taps Create.
4. `POST /api/events` (`Authorization: tma <initData>`, body `{ title, start, end, tz, attendeeUserIds, includeMe }`).
5. Backend: verify initData (+auth_date age) → authorize member → resolve emails (+submitter if includeMe) → write **pending** row w/ idempotency key → `events.insert` (`sendUpdates:'all'`, idemKey in extendedProperties) → activate row + snapshot attendees + etag → confirm to chat (and delete/disable the `/create` prompt message).
6. `WebApp.close()`.

**Edit:** ✏️ URL button → `…?startapp=e_<surrogate_id>` → edit mode; `GET /api/events/:sid` prefilled (authz: creator/admin of the resolved chat); submit `PATCH /api/events/:sid` → `events.patch` with `If-Match: etag` (`sendUpdates:'all'`); stale etag → reload+retry. **Cancel:** 🗑 callback → Yes/No → `events.delete` → prune → "cancelled" message.

## Configuration (`.env`)

```
BOT_TOKEN=                 # from @BotFather
BOT_USERNAME=              # for the direct-link Mini App URL
WEBAPP_SHORT_NAME=         # Mini App short name (/newapp)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=       # used only by scripts/google-auth.ts
GOOGLE_REFRESH_TOKEN=      # from scripts/google-auth.ts (app in Production) — store as a SECRET
GOOGLE_SCOPE=https://www.googleapis.com/auth/calendar.app.created   # runtime scope chosen by the spike; fallback .../auth/calendar
PADEL_CALENDAR_ID=         # persisted by setup-calendar.ts (never name-looked-up)
TEAM_TIMEZONE=Europe/Chisinau   # Bucharest/Chisinau, EET — display, "today", 07:00 digest
WEBAPP_URL=                # public HTTPS URL serving /webapp (also set as the Mini App URL in BotFather)
INITDATA_MAX_AGE_SECONDS=3600   # reject stale initData
MORNING_REMINDER_HOUR=7
REMINDER_LEAD_MINUTES=60
REMINDER_POLL_SECONDS=60
ADMIN_TELEGRAM_ID=         # who gets invalid_grant / health alerts
PORT=3000
```

## One-time setup (README)

1. **BotFather:** create bot → `BOT_TOKEN`; `/newapp` → Mini App URL = `WEBAPP_URL`, note short name. **Promote the bot to ADMIN in the group** (required for `getChatMember` on other users + deleting prompts).
2. **Google Cloud:** OAuth client; request the chosen scope; **publish to "Production"** (accept unverified‑app warning).
3. `yarn ts-node scripts/google-auth.ts` → authorize → `GOOGLE_REFRESH_TOKEN`.
4. `yarn ts-node scripts/setup-calendar.ts` → creates the Padel calendar **once**, persists `PADEL_CALENDAR_ID` (id‑based, no name lookup; safe to re‑run).
5. **Hosting (HTTPS):** dev → `cloudflared`/`ngrok`; prod → Railway/Render/Fly.io (HTTPS + a **persistent volume** for SQLite) or VPS+Caddy. Run a **single instance**. Set `WEBAPP_URL` + BotFather URL.

## Verification

**Unit:** initData verify (HMAC + auth_date age, header not query); `start_param` parse `c_/e_`; surrogate resolves scoped by `(chat_id,sid)`; attendee resolution + `includeMe` dedupe + unregistered error; UTC conversion + **DST‑gap rejection**; reminder windows tz‑aware (UTC bounds), exclude past/already‑sent, survive restart.

**Integration (mock googleapis/Telegram):** `createEvent` → `events.insert` on `PADEL_CALENDAR_ID`, `attendees`, `sendUpdates:'all'`, idemKey in extendedProperties; **edit uses `events.patch` + If‑Match etag** (and does not wipe attendees); delete uses `sendUpdates:'all'`. **Authorization:** non‑member rejected; **bot‑not‑admin path handled**; edit/cancel reject non‑creator/non‑admin and cross‑chat surrogate. **Reliability:** Google‑created/DB‑failed → reconciled by idemKey; 404/410 → local prune; stale etag → retry. **Reminders:** outbox sends once under concurrent ticks; send‑failure retries (not dropped); morning digest is one message per (chat,date) under overlap; 403 → `setActive(false)` and chat skipped. Migrations upgrade an older `user_version`. `/register` idempotent + chat‑scoped; `invalid_grant` circuit‑breaks + alerts.

**Manual E2E:** bot added **as admin** + tunnel; `/register`; `/create` → Mini App → submit → event on **Padel only** (not primary), attendees get invites; `/myevents`/`/allevents` correct (incl. creator with "include me"); ✏️ edit propagates via patch (attendees intact); 🗑 cancel removes + notifies; **07:00 digest once** + **1h nudge once**, both survive restart; manual Google deletion → next sync prunes locally; remove the bot → reminders stop; forged/cross‑chat `start_param` → rejected.

## Open product decisions (from the cross-check — your call)
- **Onboarding vs. abuse (conflict):** Gemini wants to let organizers invite **raw emails** (and self‑register in the form) to kill onboarding friction; Codex warns unverified invites enable abuse. For a private, trusted padel group, allowing raw‑email invites is reasonable — recommend **enabling raw‑email invites + inline self‑register**, optionally gated by a simple team allowlist. *(Default if undecided: registered‑members‑only, as today.)*
- **Bot copy language:** RU / RO / EN for a Chișinău team? (Unspecified.)

## Out of scope (v1)
Recurring events, RSVP echo into Telegram (we may snapshot response status but won't surface it), multi‑calendar categories beyond "Padel", per‑creator OAuth, venue/location field, participant caps/waitlists (intentionally unlimited).

## ADR summary
- **Decision:** Single‑owner OAuth (Production) on a dedicated app‑created calendar; **direct‑link Mini App authorized per‑request via signed initData + getChatMember (no session table)**; SQLite snapshot (events + participants + attendees + etag) with reconciliation; reminder outbox; one always‑on Node process (grammY polling + Express + scheduler); gather-in-chat two-phase lifecycle (Decision 23).
- **Drivers:** personal Gmail (no service account), privacy isolation, "popup" fidelity, must work in a group, small team; lower onboarding friction (registration optional).
- **Alternatives considered:** service account (impossible on personal Gmail); per‑user OAuth (heavier); inline `web_app` button (private‑only); chat‑from‑initData (direct links carry no real chat_id); **session‑token table (redundant once every request is authorized)**; `events.update` (full replace — wipes attendees); name‑lookup of the calendar (unsupported under `calendar.app.created`); Testing‑status OAuth (7‑day token); immediate Google write on create (replaced by gathering phase to avoid dead events with no players).
- **Consequences:** requires HTTPS hosting, the **bot being a group admin**, a BotFather Mini App, an always‑on singleton; refresh token is a single trust root (secret); invitation auto‑appearance depends on invitee settings; Google is source of truth with local snapshot kept in sync; unregistered players visible in event description but not as Google attendees.
- **v2 scope:** gather-in-chat roster + two-phase lifecycle + `MIN_PLAYERS` gate + creator-only Mini App management + optional registration. Replaces v1 participant picker, cxl flow, and per-event ✏️/🗑 buttons.
- **Follow‑ups:** recurrence, RSVP echo, venue/location, Workspace migration (would unlock a service account + auto‑add).
