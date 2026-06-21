# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

A Telegram bot for a padel team: members create events through a Telegram Mini App, the bot mirrors them onto a dedicated Google Calendar (inviting attendees by email), and sends a 07:00 morning digest plus a 1-hour-before nudge per match.

## Commands

```bash
yarn dev            # run with file watch (tsx watch) — primary dev loop
yarn start          # run once (tsx) — production entry
yarn typecheck      # tsc --noEmit (no build step; tsx runs .ts directly)
yarn test           # vitest run (single pass)
yarn test:watch     # vitest watch

# one-time setup scripts (see README for the full flow)
yarn google-auth        # OAuth consent → prints GOOGLE_REFRESH_TOKEN
yarn setup-calendar     # creates the secondary "Padel" calendar → prints PADEL_CALENDAR_ID
```

Run a single test file or test name (pass args through `yarn test`):

```bash
yarn test test/service.test.ts
yarn test -t "resolveAttendeeEmails"
```

There is no compiled output — `tsx` executes TypeScript directly. `yarn typecheck` is the only thing that surfaces type errors; run it before claiming a change compiles.

## Module system gotcha

This is native ESM (`"type": "module"`, `moduleResolution: "Bundler"`). **Relative imports must use `.js` extensions even though the files are `.ts`** — e.g. `import { getConfig } from './config.js'` resolves `config.ts`. Copying an import without the `.js` suffix will fail at runtime.

## Architecture

A **single always-on process** (`src/index.ts`) wires four long-lived subsystems against one shared SQLite DB and one grammY `bot.api`:

1. **grammY long-polling** (`src/bot/`) — slash commands and inline-button callbacks.
2. **Express** (`src/server/`) — serves the static Mini App (`webapp/`) and the authenticated `/api` JSON endpoints.
3. **Reminder scheduler** (`src/reminders/scheduler.ts`) — a `setInterval` poller.
4. **Reconciliation** (`src/sync/reconcile.ts`) — boot self-heal + periodic Google→DB drift repair.

**This must run as exactly ONE instance.** The poller, scheduler, and the in-memory circuit breaker are process-local singletons; a second instance would double-send reminders and split state.

### Source of truth: Google, with a local snapshot

Google Calendar is authoritative. SQLite (`src/db/`) holds a **snapshot** (events + attendee rows + `etag` + `status`) purely for fast `/myevents`, mentions, and reminders. Two reconcilers keep them aligned (`src/sync/reconcile.ts`):

- `reconcilePending` — boot-time heal of rows stuck in `status='pending'` (a crash between the Google write and the DB write), resolved by looking the event up via its idempotency key.
- `reconcileActive` — periodic pull of upcoming events to repair edits/deletes made directly in Google's UI (prunes locally on 404/410/`cancelled`).

### No-orphans create flow

`events/service.ts::createEvent` writes a `pending` row **with an idempotency key (a UUID) before** calling `calendar.createEvent`, then flips it to `active`. The key is stored in the Google event's `extendedProperties.private`, so `findByIdempotencyKey` can recover an event that reached Google even if the process died before the local activate. Edits use `events.patch` with the stored `etag` as an `If-Match` precondition (never `events.update` — that wipes attendees/metadata); a 412 triggers one reload-and-retry.

### Authorization model (no sessions)

There is no session table — **every `/api` request is authorized from scratch** (`src/server/auth.ts`):

1. Verify the `Authorization: tma <initData>` HMAC + strict `auth_date` max age → trusted `user_id`.
2. Read the resource ref from the *signed* `start_param`: `c_<chatId>` (create) or `e_<surrogateId>` (edit).
3. Authorize against **live** Telegram membership via `getChatMember` — member for create/list, **creator or chat admin** for edit/cancel.

A forged `start_param` cannot grant access because the user must actually be a member of the referenced chat. **The bot must be a group admin** for `getChatMember` to return other members — the whole model depends on it.

### Mini App entry (groups)

In groups, Mini Apps are opened via **Direct Link URL buttons** (`https://t.me/<bot>/<app>?startapp=<ref>`), not `web_app` keyboard buttons (those only work in private chats). Chat context therefore travels in `start_param`, authorized server-side as above.

### Google client resilience

`src/google/client.ts` wraps the OAuth2 client with bounded exponential backoff (429/5xx) and an **`invalid_grant` circuit breaker**: an expired/revoked refresh token trips the circuit, DMs `ADMIN_TELEGRAM_ID` (via `onCircuitOpen`), exposes the state on `/health`, and fails calendar calls with a clear 503 until the process is re-authorized and restarted. `calendar.ts` only ever touches `PADEL_CALENDAR_ID` — privacy is code-enforced regardless of OAuth scope.

### Time handling

**All datetimes are stored as UTC ISO-8601 strings ending in `Z`** so lexicographic order equals chronological order. The Mini App sends naive wall-clock (`datetime-local`); `src/time.ts` (luxon) combines it with `TEAM_TIMEZONE` to a UTC instant and **rejects DST-nonexistent local times** (`InvalidLocalTimeError`). Never use raw `Date` for timezone math.

### Reminders

`scheduler.ts` polls every `REMINDER_POLL_SECONDS` and uses **claim-then-send** against `reminder_outbox` / `digest_sent` so overlapping ticks never double-send and failed sends are retried (not dropped). It uses range checks, not exact-tick matching, so reminders still fire after a restart.

## Mini App frontend (`webapp/`)

The Mini App is **vanilla JS served as static files with NO build step** (`src/server/app.ts` `express.static`). It uses **native browser ES modules** — there is no bundler, so the same rules as the backend apply: relative imports are browser-resolved and **must carry an explicit `.js` extension** (`import { apiFetch } from '../api/client.js'`). A missing/wrong path fails silently as a 404 + blank screen, not a build error.

Layout — shared modules at `js/` root, features in folders (mirrors `src/`):

```
webapp/
├── index.html            # static shell only; loads css/* then <script type="module" src="js/main.js">
├── css/                  # theme.css (vars+reset, FIRST), layout, form, members, calendar — wired as separate <link>s
└── js/
    ├── main.js           # ENTRY: init() + the ONLY place features are wired together
    ├── telegram.js       # SDK bootstrap: tg, initData, startParam, currentUserId
    ├── config.js         # EVENT_TITLE + Russian locale
    ├── datetime.js       # wall-clock date/time helpers (no DOM, no state)
    ├── api/client.js     # apiFetch — auth header + error mapping
    ├── state/formState.js# shared mutable state via getters/setters (NOT exported `let`)
    ├── ui/{dom,feedback}.js
    └── features/{members,calendar,form}.js
```

Rules to preserve:

- **No build step / no bundler / no new deps** — keep it native ESM with explicit `.js` imports.
- **Layering is acyclic** (`config/datetime/telegram/ui-dom` → `state/api/feedback` → `members/calendar` → `form` → `main`). **Feature modules never import each other** for cross-feature edges — `main.js` wires them (e.g. the calendar's `openCalendar(onSave)` callback is supplied by `main.js`, so `calendar.js` doesn't depend on `form.js`).
- **Shared mutable state lives only in `state/formState.js`** behind getter/setter functions — `export let x` then reassigning it elsewhere is an ESM SyntaxError.
- **`index.html` stays a static shell**; the only JS-built DOM is the calendar (in `features/calendar.js`).
- Filenames: camelCase/lowercase like the backend (no kebab-case).
- **No frontend tests or typecheck cover `webapp/`** — `yarn typecheck`/`yarn test` prove nothing here. Verify changes by running the app behind the tunnel (`docs/RUNBOOK.md`) and watching DevTools Network for module 404s.

## Config

`src/config.ts` validates `process.env` with zod and **fails fast at boot** on missing/malformed vars. Access config via `getConfig()` (a lazily-validated singleton) — never read `process.env` directly. See README for the full variable table; `.env.example` is the template.

## Database

`src/db/index.ts` opens SQLite (WAL, `foreign_keys=ON`) and runs **stepped migrations driven by `PRAGMA user_version`**. To change the schema, append a function to the `MIGRATIONS` array — do not edit existing migration steps. `:memory:` is supported for tests.

## Testing conventions

Vitest, Node environment. `test/setup.ts` runs `applyTestEnv()` in a global `beforeEach`, injecting a complete fake env and resetting the config singleton; override a key by passing it to `applyTestEnv({ ... })`. Tests use a `:memory:` DB and a mocked calendar module — the service/reconcile logic is designed to be unit-testable this way (DB and calendar are injected). Circuit-breaker and config singletons have `__reset*ForTests` helpers; call them when a test mutates that state.

## Further reading

- `docs/PLAN.md` — full design rationale and the numbered "Key design decisions & gotchas" (referenced in code comments as "Decision N").
- `docs/RUNBOOK.md` — bringing the bot back up locally behind a tunnel (the free `trycloudflare` URL changes on every restart, so `WEBAPP_URL` + the BotFather app URL must be updated each time).
- `docs/DESIGN_BRIEF.md` — the user-facing behavior of record: the Mini App form, every bot message (with exact Russian copy), and the end-to-end flows.

## Keeping docs in sync (CRITICAL)

These docs describe **observable behavior**, so they must be updated **in the same change** that alters that behavior — not "later". Treat it as part of the definition of done, alongside `yarn typecheck` / `yarn test`.

Update when a change touches any of:

- **User-facing copy** (any bot message, button label, Mini App text) → `docs/DESIGN_BRIEF.md` §3 (messages) and the relevant copy; `README.md` "How It Works" if a flow message changes.
- **A command or its behavior** (`/create`, `/register`, …) → `README.md` "Commands" + "How It Works".
- **Mini App form** (fields, pickers, validation, buttons) → `docs/DESIGN_BRIEF.md` §2.
- **A flow** (create / edit / cancel / reminders / forum-topic routing) → `docs/DESIGN_BRIEF.md` §3 & §5 and `README.md` "How It Works".
- **A feature toggled on/off** (e.g. `DIGEST_ENABLED`) → note the current state in `README.md` + `docs/DESIGN_BRIEF.md`.
- **Env vars / setup / scripts** → `README.md` "Environment Variables" / "One-Time Setup" / "Scripts" and `.env.example`.

When you finish a feature, do a quick grep for the old copy/behavior in `README.md` and `docs/` and fix every stale mention. If a doc section would go out of date and you deliberately leave it, say so explicitly in the PR description.

## Code conventions

These apply on top of the architecture above. They are backend-only — no React/frontend rules apply to this repo.

### Communication & language

- Talk to the user in **Russian**.
- Commits, PR descriptions, documentation, and code comments — in **English**.

### Git safety (CRITICAL)

- **NEVER commit without an explicit user command** — no exceptions.
- **NEVER** discard work with `git checkout -- <file>`, `git restore`, `git checkout .`. To revert your own changes: `git diff` → revert manually via Edit.

### Commits & PRs

- Conventional Commit style: `<type>(<scope>): <description>` (e.g. `feat(reminders): claim-then-send outbox`). Keep the subject ≤ ~72 chars; wrap body lines.
- No `Co-Authored-By` trailers.
- A PR must be **self-sufficient**: a reviewer understands it without opening external trackers or asking the author. Include:
  - **Description** — what it does, what problem it solves, the high-level approach.
  - **What changed** — one row/bullet per logical change group; be specific ("replaced X with Y to achieve Z", not "refactored code").
  - **Why** — trigger, root cause/motivation, non-obvious decisions and alternatives.
  - **What is NOT changed** — preserved behavior, untouched areas, no API/schema changes (when applicable).
  - **Test plan** — an actionable, step-by-step checklist the reviewer can follow (scenarios to run, what to look for), plus feature-specific verification and edge cases.
- Never leave template placeholders — fill every section or remove it.

### TypeScript (strict)

- **No `as` type assertions.** Ladder to try before giving up: prove via inference/generic → type predicate `(v): v is T` → runtime narrowing (`typeof`, `Array.isArray`, `instanceof`, `isRecord`) → typed declaration `const x: T = {...}` → generic function → widen the target contract → boundary parser `parseX(raw: unknown): X | null` at the ingress of external/persisted data. **Last resort only:** keep `as` inside that boundary parser with an `AS-KEEP` rationale comment + per-line `eslint-disable`. Forbidden everywhere: `as any`, `as unknown as T`, file-level disables, bare `eslint-disable` without rationale.
- **No `any`** — use proper typing and generics.
- `.filter((x): x is T => Boolean(x))` — never `.filter(Boolean) as T[]`.
- Use `null` for empty values, not `undefined`. `undefined` is never a default.
- **Never coalesce to `undefined`/`NaN` to fake an optional arg** (`getX() ?? undefined`, `?? NaN`, `cond ? x : undefined` are banned). A helper that can be empty returns `T | null` — pass it straight through and type the param `T | null` (or `?: T | null`). A real fallback *value* (`?? ''`, `?? defaultX`) is fine.
- **Coerce to truthy, don't compare to nullish** — `!value` / `value && ...`, not `=== null` / `!== undefined`. Only exception: when a falsy value (`0`, `''`, `false`) is semantically valid at that spot — then keep the explicit check and add a one-line comment why.
- **Let TypeScript infer return types.** Annotate a return type only where it documents a real contract (module/API boundary, a hook's tuple/object shape) or where inference is genuinely ambiguous. No blanket return-type annotations.

### Function parameters

- ≤ 2 args → flat: `fn(id)`, `fn(set, key)`.
- 3+ args → object: `fn({ id, name, age }: FnParams)`.
- Exceptions: callbacks in `.map`/`.filter`/`.reduce`, and Express middleware `(req, res, next)`.

### Lint / TS suppression (CRITICAL)

- Suppress only when there is NO other solution — last resort.
- Every suppression MUST carry a comment explaining **why**. Bare suppression is forbidden.

### Code style

- No magic strings/numbers — extract to named constants.
- `is` prefix for booleans (`isPending`, `isAdmin`).
- Arrow functions, early returns, destructuring.
- No dead code, no leftover `console.log`, no commented-out code, no `TODO` without a tracking reference.
- `SCREAMING_SNAKE_CASE` for enum members and module-level constants.
- Conventions: KISS, SOLID, GRASP, DRY, YAGNI, AirBnB style.

### Readability — blank lines & arg layout

- Blank line between logical steps inside a function: after a guard with `return`, before the next branch, around the next non-trivial block.
- A single-line `if (...) return X;` is fine but separated from neighbours by a blank line above and below.
- Multi-line layout when an arg list / destructure / matching type has more than 2 named fields: each field on its own line, trailing comma.
- Don't cram unrelated steps onto consecutive lines — structure should be visible at a glance.
- Comments sit above the block they explain, separated from preceding code by a blank line.

### Naming

- Utilities: `camelCase` (`resolveAttendeeEmails.ts`).
- Constants: `SCREAMING_SNAKE_CASE`.
- Types: `PascalCase` (`ReminderOutboxRow`).

### Before claiming done

- Run `yarn typecheck` and `yarn test` — both must pass before you say a change is complete (there is no build step; `typecheck` is the only thing that surfaces type errors).
- Remove dead code, `console.log`s, and debug leftovers.
- If the change altered observable behavior (a message, command, form, flow, toggle, or setup), update the docs in the same change — see **"Keeping docs in sync"** above.

### Subagents

- Use subagents only for large exploration or parallel tasks; do simple reads/edits directly.

### Deep research (rare — ask first, never auto-trigger)

- Trigger only for a big/new feature **and** when genuinely unsure of the approach (multiple architectural options, unfamiliar domain/library, no clear pattern). Not for big-but-obvious features, bugfixes, or refactors.
- Never start deep research unprompted — ask first, naming the specific uncertainty, and at most once per session.
