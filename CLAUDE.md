# Nexus

  Personal life-system desktop app for Mark Fleckser. Unifies calendar, tasks,
  habits/goals, project planning, and AI coach UI. Built for personal use only.
  Non-technical planning/coaching lives in `~/Documents/Personal/LifeCoach/pursuits/nexus.md` —
  read that for motivations, roadmap, and feature spec context.

  ## Stack

  - Frontend: Electron + React + Vite + TypeScript
  - JS monorepo (npm workspaces, one root `node_modules` + lockfile): `frontend/`
    (desktop), `packages/shared` (`@nexus/shared`), `mobile/` (phone web app,
    React + Vite), `tools/ui-harness` (Playwright helpers), `tools/ui-suite` (UI tests).
    One React version across workspaces (keep the `react`/`react-dom` pins in `frontend/`
    and `mobile/` equal)
  - Backend: Python + Flask + Supabase client (PostgREST) — no ORM; schema lives in
    raw SQL migrations under `backend/supabase/migrations`, applied via the Supabase CLI
  - DB: Postgres on Supabase (separate project from Git Gains)
  - AI: Claude API (later phase)

  ## Core Principles

  - Everything interconnected. Tasks ↔ events ↔ habits ↔ projects ↔ goals via
    polymorphic `entity_links` (planned — table not built yet; direct FKs like
    `tasks.project_id` exist today).
  - Independent backend (not local-first). Mobile + multi-app integration are
    first-class motivations.
  - Built solo for personal use — no auth complexity, no multi-tenant, no premature
    abstractions. Customize features exactly how Mark wants.

  ## Roadmap

  1. MVP: Calendar + Tasks (goal: replace Google Calendar) — in progress
  2. Project Workshop — partly built (projects, features, kanban, notes) (pursuit-context + execution; rigid templates per type)
  3. Habits / Goals (with cross-feature triggers)
  4. AI coach UI (Claude API; deep integration w/ all features)
  5. Mobile companion — MVP built (agenda, task check-off, quick add, read-only offline)
  6. Integrations (Git Gains API first)

  ## MVP Scope — Calendar + Tasks

  - Event CRUD: recurring, all-day, multi-day — done
  - Day / week / month views — done
  - Task CRUD w/ due dates, optional time-block on calendar — done: CRUD, due dates,
    due-task pins on the week view, time-blocking ("Block time" on a task creates a
    linked event)
  - Tasks ↔ events linkable — done: `tasks.event_id` (one block per task; deleting
    the event clears it), linked tasks shown on event chips and the event popover
  - Search across both — open
  - No GCal sync. No notifications (defer to mobile phase).

  ## Open Questions

  - Initial project-type templates beyond `coding`
  - Habit trigger model flexibility
  - Plugin/integration API shape

  ## All-day Events

  - `all_day=true` rows span whole local days of their `timezone`: `start_at` = midnight
    of the first day, `end_at` = midnight after the last (exclusive). The backend 400s
    any write that leaves an all-day row off midnight (`_check_all_day`).
  - Frontend maps them to the viewer's days by their dates in the event's timezone
    (`lib/allDay.ts`: `daySpan`, `layoutDayBars`) and anchors edited dates back in that
    same zone (`zonedMidnight`); new events use the browser zone. Timed multi-day events
    stay in the time grid of day/week view; month view draws all-day and multi-day events
    as bars per week row (`lib/monthLayout.ts`, slots + "+N more" overflow).

  ## Recurring Events

  - RFC 5545 RRULE body in `events.rrule` marks a series master; expanded server-side
    (`backend/app/services/recurrence.py`, python-dateutil) in the event's `timezone`.
  - Single-occurrence edits are override rows (`recurring_event_id` + `original_start_at`);
    cancelled occurrences go in master `exdates`.
  - Frontend never mutates recurring rows via plain `/events/<id>` — always
    `/events/<master>/occurrences/<original_start>` with scope `this|following|all`.
    (A plain PUT on a master is an "all" edit of its first occurrence.)
  - Multi-row edits are atomic: the service computes every row change and sends them
    as ops to the `apply_event_writes` RPC (one transaction; mirrored in the fake).
    Its `relink_tasks` op moves time-blocked tasks to another event in the same edit.
  - Time-blocked tasks keep their link through edits: a "following" split moves tasks
    on the series to the half with its next occurrence from now (none left: the later
    half); tasks on an override stay on it as it is carried. An override the edit
    drops (kind switch, slot gone, rule cleared) hands its tasks to the series if it
    occurs on the day the edit moves that slot to (`_moved_day`, read in the new
    zone), else they're unlinked, as for a cancelled occurrence.
  - Moving a series (time, duration, timezone, rule) carries its exdates and overrides
    along by the same wall-clock shift; when a re-aimed monthly/yearly rule misses
    (2nd Tue → 2nd Wed), the same position in the same month/year (counted from a
    split); a monthly rule with several ordinals (2TU,4TU) pairs them by token
    (2TU → 2WE of the same month, `pair_by_token`). Every-n-weeks rules move WKST
    with the days (written only when MO would regroup them). Ones the new series no
    longer has are dropped. A "following" split makes two independent
    series; "all" edits only touch one. All-day overrides move by whole days.
  - Switching a series' kind (all-day ↔ timed) drops its overrides; each exdate keeps
    its local day (moved like a series move, `_slot_map`: 9 AM → that day's midnight),
    dropped if the new series has no occurrence there. All-day checks run before the RPC.
  - Event writes are serialized by a per-process lock (`_write_lock`), one more
    reason to keep gunicorn at one worker. Against other writers (Studio), each RPC
    op on a row the edit was computed from carries the `updated_at` it read
    (`expect_updated_at`); a changed row fails the call (PT409), the service redoes
    the edit once from a fresh read, then returns 409.

  ## Architecture

  - Request path: renderer `@nexus/shared` client (`lib/api.ts`, an IPC transport) →
    preload IPC (`window.api`) → main-process axios (`frontend/src/main/client.ts`) →
    Flask at `MAIN_VITE_NEXUS_API_URL` + `/api/v1` (`frontend/.env`, default
    `127.0.0.1:5001`). Renderer is sandboxed with no direct network or Node access.
  - Shared package `packages/shared` (TS source, no build step; bundled into the desktop
    app, so it's a devDependency there; must not import Electron): `schema.d.ts`
    generated from `backend/openapi.json` by openapi-typescript (`npm run generate -w
    @nexus/shared`; `schema.test.ts` fails when stale — never hand-edit), the typed
    client `createNexusClient(transport)` (paths/bodies/responses from the schema; the
    transport owns origin, token and `X-Nexus-Client`; `fetchTransport` for non-Electron
    clients), and UI logic every client needs: task due-date groups (`taskGroups.ts`),
    repeat rules (`rrule.ts`), day math (`dates.ts`), all-day day mapping
    (`allDay.ts`: `daySpan`, `zonedMidnight`). Desktop row types (`types.ts`) are
    the API's rows with Dates; the `*.api.ts` files parse/serialize at the boundary.
  - API contract: `backend/openapi.json` (OpenAPI 3.1) documents every route, body
    and error; it's the source for clients' generated types. Change it with the API:
    `tests/test_openapi.py` fails when routes or response shapes drift from it. Routes
    are served under `/api/v1` and, as an alias for older clients, `/api` (one parent
    blueprint registered twice in `create_app`). Ordinary edits are last-write-wins by
    design (no `updated_at` preconditions); only recurring edits can 409.
  - Hosting: always-on backend on a Raspberry Pi — gunicorn (`backend/serve`, 1 worker
    × 8 threads, binds 127.0.0.1) behind `tailscale serve` HTTPS on port 8443,
    tailnet-only (clients use `https://<pi>.<tailnet>.ts.net:8443`); systemd user unit in
    `backend/deploy/`. Steps in `README.md`. `backend/start` stays the dev server.
    Only the MCP connector is public: `tools/nexus-mcp/serve` (127.0.0.1:5002, unit
    `nexus-mcp.service`) behind Tailscale Funnel on port 443 of the same `.ts.net` name
    (Claude only connects to connectors on 443). README lists every client API URL.
  - Auth: static bearer token. Every route except `/api/v1/health` needs
    `Authorization: Bearer <NEXUS_API_TOKEN>` (`app/auth.py`); desktop sends
    `MAIN_VITE_NEXUS_API_TOKEN`. Supabase RLS is on with no policies; backend uses the
    secret key, clients only ever talk to the Flask API.
  - Frontend data: one React context provider per entity (`useEvents`, `useTasks`,
    `useProjects`) with optimistic updates that roll back on failure, `useNow` polling
    plus refetch on window focus (edits still being saved are re-applied to what a refetch
    brings). Failures surface via `useReportError()` toasts.
  - Mobile (`mobile/`, React + Vite, installed from Safari to the iPhone home screen):
    one agenda screen fed by `useAgendaData` (tasks, an 8-day event window,
    hidden-project ids) through `fetchTransport` with client `mobile`. It calls `/api` on
    its own origin (the backend sends no CORS headers): `tailscale serve` on port 8444
    serves `mobile/dist` and forwards `/api`, tailnet only; in dev Vite proxies to
    `VITE_NEXUS_API_URL`. `VITE_NEXUS_API_TOKEN` (`mobile/.env`) is compiled into the
    bundle. Each fetch is stored (localStorage) as the offline copy, and a service worker
    (`vite-plugin-pwa`) caches the app's files, never API calls; unreachable backend
    (or a 502–504 from the proxy) → read-only "Offline" banner, writes blocked, never
    queued. Plain CSS as in the desktop app; `mobile/src/theme.css` mirrors the desktop
    `theme.css` tokens.
  - Backend layout: `app/api` blueprints (thin) → `app/services` (logic, Supabase
    calls). Writes whitelist columns; input checks in `app/validation.py`, mirrored by
    DB NOT NULL / CHECK constraints (keep the two in step).
  - Client identity: clients send `X-Nexus-Client: desktop|mobile|agent` (desktop app,
    mobile, MCP server — Claude Code and the Claude connector alike); creates stamp it
    into `created_via` on tasks, events, projects, features (missing/unknown → NULL,
    never a 400). Rows a recurring edit inserts (overrides, split-off series) copy their
    master's.
  - Errors: every error is JSON `{"error": "<message>"}` (`app/errors.py`) — 400 bad
    input, 404 missing id, 409 row changed under a recurring edit (`Conflict`), 500
    otherwise. Success bodies are bare JSON.
  - Caching: Flask-Caching SimpleCache, keys + `get_or_load`/`invalidate` in
    `app/extensions/cache.py`. Standard for every entity: cached reads, and every write
    invalidates each key it can change, including FK on-delete side effects; reads
    keyed by arguments (event windows) use `family_key`. A read that overlapped a
    write is never cached (per-key write generations). Cache is
    per-process: keep gunicorn at one worker; 60s TTL bounds staleness from external
    writers (Studio).
  - Config: `backend/.env` (`SUPABASE_URL`, `SUPABASE_KEY`, `NEXUS_API_TOKEN`,
    optional `NEXUS_TRUSTED_HOSTS`, `NEXUS_PORT`; see `.env.example`). `NEXUS_DEBUG=1`
    enables debugger + reloader.
  - Agent tools: MCP server `tools/nexus-mcp/server.py` exposes projects / features /
    tasks / events as a normal API client (`NEXUS_API_URL`/`_TOKEN`, else
    `frontend/.env`). `NEXUS_MCP_TRANSPORT`: `stdio` (default; Claude Code via
    `.mcp.json`, no auth) or `http` (Claude connector on claude.ai / mobile / Duet:
    stateless streamable HTTP at `/mcp` + `/healthz`, Host/Origin checked against
    `NEXUS_MCP_PUBLIC_HOST`; on the Pi it calls the API at `http://127.0.0.1:5001`).
    http mode always runs OAuth (`oauth.py`, on the SDK's auth routes): one owner,
    passphrase consent page (argon2id hash, lockout), PKCE S256, hashed tokens in SQLite
    at `NEXUS_MCP_DB` outside the repo, audience `https://<host>/mcp`
    (`NEXUS_MCP_PUBLIC_PORT`, default 443, adds `:<port>` otherwise). Logs only tool
    name, client id and status; the API token and passphrase hash never leave the
    process. `NEXUS_MCP_ALLOW_UNAUTHENTICATED=1` is local dev only (`serve` clears it).
    Same tools in both modes, writes included. No delete tools; feature notes are the
    agents' decision/result log (`append_feature_notes`). `append_feature_notes`,
    `update_task` and `update_event` return short acks (read back with `get_feature` /
    `get_task` / `list_events`) to save agent tokens. `update_event` edits a recurring
    occurrence only via the occurrence endpoint, with the caller's explicit scope (no
    default). New endpoints agents need get a tool there.
  - Agent workflow (`.claude/skills/`): the backlog is the app's "Nexus" project.
    `/add-task` writes a task spec (settles product questions with Mark), `/conductor`
    triages tasks and runs `/implement` per task unattended, then opens one PR per
    group (stacked via `gh stack`). Independent PRs run in parallel lanes (max 3,
    worktrees `.claude/worktrees/conductor-<n>`, backend ports 5055–5057). A PR's
    failing GitHub checks go back through `/implement` until green (max 2 rounds).
    Only Mark merges.
  - Tests: backend `unittest` against an in-memory fake (`tests/fake_supabase.py`),
    whose schema (`tests/fake_schema.py`) `test_schema.py` compares with the migrations
    (parsed by pglast, `tests/migration_schema.py`): change both together. SQL the
    parser code doesn't know fails there; teach it. The `apply_event_writes` RPC is
    only covered by its mirror in the fake;
    `vitest` for pure helpers in `frontend/src/renderer/src/lib`, `mobile/src/lib` and
    `packages/shared/src`, and for the main process's API client (`frontend/src/main`);
    `node:test` for `tools/ui-harness` cleanup (root `npm test` runs all of them); MCP tools `unittest` against a fake API, and against the real Flask
    app on the backend's fake database (`test_contract.py`: every tool needs a
    `test_<tool>` passing all its arguments), plus a live `smoke.py` (stdio, or `--http`
    against a running server). Migrations on the base branch are final
    (`backend/scripts/check_migrations.py`, in CI). Setup and commands in `README.md`. CI
    (`.github/workflows/ci.yml`) runs everything but `smoke.py`, plus lint, typecheck,
    Prettier, desktop and mobile builds, server boot checks, a secret scan and a check for
    newly added vulnerable dependencies, on every push and PR. A new check belongs there
    too, in the `needs` of its `all-checks` job (which fails if one is missing): "All checks"
    is the one result to look at. Every npm workspace needs `typecheck`, `lint`,
    `format:check` and `test` scripts.
  - UI suite (`tools/ui-suite`, Playwright Test, `npm run test:ui`): drives the built app
    through the main flows against the real Flask app on that same fake
    (`backend/tests/ui_server.py`, started per run on a free port; no `.env`, dummy token),
    and checks both the screen and what was saved. `injectFault` makes the app's requests
    fail, drop or hang (rollback, notices, autosave). In CI it's the "UI tests" job. A new
    user-facing flow gets a test there; how to in its `README.md`. `tests/boundary.spec.ts`
    pins the renderer's security boundary: a deliberate preload or navigation change
    updates it too. The phone app has its own there (`mobile/`, `npm run test:ui:mobile`, CI
    job "Mobile UI tests"): the built app in phone-sized Chromium and WebKit, including
    offline and failed writes.
  - Python deps: edit `requirements.in`, never the generated `requirements.txt` (README).

  ## Conventions

  Visual design / CSS conventions live in `frontend/CLAUDE.md`.

  Automated UI testing: use `tools/ui-harness` (see its README). It launches the app with
  `NEXUS_HIDDEN=1`, so the window stays hidden and out of the Dock — no focus stealing.
  Rendering, clicks and screenshots still work.
