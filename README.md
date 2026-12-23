# Nexus

Personal life-system desktop app: calendar, tasks, projects (habits, goals and an AI
coach later). Electron + React frontend, Flask backend, Postgres on Supabase.

The JS side is an npm workspaces monorepo: `frontend/` (desktop app), `packages/shared`
(`@nexus/shared`: API types, typed client, logic shared by clients) and `mobile/` (the
phone web app, see `mobile/README.md`). Install and run JS checks from the repo root.

## Setup

Backend (Python 3.12, see `backend/.python-version`):

```sh
cd backend
python -m venv venv
venv/bin/pip install -r requirements-dev.txt
cp .env.example .env   # fill in SUPABASE_URL / SUPABASE_KEY / NEXUS_API_TOKEN
```

Frontend (from the repo root; one `node_modules` for every workspace):

```sh
npm install
cp frontend/.env.example frontend/.env   # MAIN_VITE_NEXUS_API_TOKEN = backend's NEXUS_API_TOKEN
```

## Run

```sh
backend/start            # API on http://127.0.0.1:5001 (NEXUS_DEBUG=1 for reloader)
cd frontend && npm run dev
```

The frontend's main process calls the backend at `MAIN_VITE_NEXUS_API_URL` from
`frontend/.env` (default `http://127.0.0.1:5001`) with the bearer token
`MAIN_VITE_NEXUS_API_TOKEN`; both are baked in at build time, so rebuild after changing
them. Every route except `/api/v1/health` needs the token. The default port is 5001 because macOS
AirPlay Receiver holds 5000; set `NEXUS_PORT` (and the frontend URL) to move it.

The API contract is `backend/openapi.json` (OpenAPI 3.1): routes under `/api/v1` (`/api`
still serves them as an alias), bodies and error codes. `packages/shared/src/schema.d.ts`
is generated from it with openapi-typescript: after changing the spec, run
`npm run generate -w @nexus/shared` (a test fails while the two disagree).

## Deploy (Raspberry Pi + Tailscale)

The always-on backend runs under gunicorn (`backend/serve`: one worker, eight threads,
bound to `127.0.0.1`), and `tailscale serve` puts HTTPS in front of it on port 8443,
tailnet only. (Port 443 of the same name belongs to the public Claude connector, below.)
Needs Python 3.11+ and Tailscale on the Pi, with MagicDNS and HTTPS certificates
enabled in the Tailscale admin console (DNS page).

```sh
git clone <repo-url> ~/nexus && cd ~/nexus/backend
python3 -m venv venv
venv/bin/pip install -r requirements.txt
cp .env.example .env   # secret Supabase key, NEXUS_API_TOKEN,
                       # NEXUS_TRUSTED_HOSTS=<pi-name>.<tailnet>.ts.net
./serve                # quick check, then Ctrl-C

# Run at boot (systemd user unit; steps also in the unit file)
mkdir -p ~/.config/systemd/user
cp deploy/nexus-backend.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now nexus-backend
sudo loginctl enable-linger "$USER"

# HTTPS on the tailnet, port 8443 -> 127.0.0.1:5001 (persists across reboots)
sudo tailscale serve --bg --https=8443 5001
curl https://<pi-name>.<tailnet>.ts.net:8443/api/v1/health
```

Then point the clients at `https://<pi-name>.<tailnet>.ts.net:8443` (every place is
listed under [update these](#moving-the-api-to-8443--update-these)). Logs: `journalctl
--user -u nexus-backend -f`. Update: `git pull && venv/bin/pip install -r
requirements.txt && systemctl --user restart nexus-backend`.

The Claude connector (the MCP server over HTTP, behind Tailscale Funnel on port 443)
runs on the same Pi: see [Deploy on the Pi](#deploy-on-the-pi) under Agent tools.

### Moving the API to :8443

A Pi set up before the connector serves the API on port 443. Claude only connects to
connectors on 443, so the API moves to 8443 and Funnel takes 443. On the Pi, with
`nexus-mcp` already running ([Deploy on the Pi](#deploy-on-the-pi)):

```sh
sudo tailscale serve --https=443 off            # drop the old API serve
sudo tailscale serve --bg --https=8443 5001     # API, tailnet only
sudo tailscale funnel --bg --https=443 5002     # connector, public
tailscale serve status    # 8443 -> 127.0.0.1:5001, tailnet only
tailscale funnel status   # 443 (Funnel on) -> 127.0.0.1:5002; 8443 not on Funnel
curl https://<pi-name>.<tailnet>.ts.net:8443/api/v1/health
curl https://<pi-name>.<tailnet>.ts.net/healthz   # the connector
```

From then on a client still on the old URL reaches the connector instead of the API and
gets errors (the API's paths 404 there). Update every client in the same sitting.

#### Moving the API to :8443 — update these

Every place a client's API URL lives. New value:
`https://<pi-name>.<tailnet>.ts.net:8443` (origin only, no `/api`).

- [ ] **Desktop app**: `MAIN_VITE_NEXUS_API_URL` in `frontend/.env`, then rebuild
  (`cd frontend && npm run build`, or `build:mac` to repackage). electron-vite inlines
  `MAIN_VITE_*` into the main process at build time, so an app built earlier keeps the
  old URL until it's rebuilt and reinstalled; `npm run dev` picks it up on restart.
- **Mobile app**: no change. It calls `/api` on its own address (port 8444), which
  `tailscale serve` forwards to the backend; see `mobile/README.md`. Only its dev server
  uses a URL: `VITE_NEXUS_API_URL` in `mobile/.env`, if you set it.
- [ ] **Claude Code's MCP server** (stdio, on the Mac): `NEXUS_API_URL` if you set it,
  else it reads `MAIN_VITE_NEXUS_API_URL` from `frontend/.env`, so the desktop change
  covers it (the main checkout's `frontend/.env`: `.mcp.json` launches from there, and
  worktrees share it). Restart Claude Code or reconnect `nexus` in `/mcp`. The Pi's
  connector is unaffected: its `tools/nexus-mcp/.env` keeps
  `NEXUS_API_URL=http://127.0.0.1:5001`.
- [ ] **`smoke.py` / scripts** run from the Mac: same `NEXUS_API_URL` /
  `frontend/.env` lookup as above.
- [ ] **Anything else** that calls the API (bookmarks, `curl` aliases, other
  integrations): add `:8443`.
- No change: `NEXUS_TRUSTED_HOSTS` in `backend/.env` stays the bare
  `<pi-name>.<tailnet>.ts.net` (Flask's trusted-host check ignores the port);
  Supabase isn't involved (only the backend talks to it).

## Build

```sh
cd frontend
npm run build          # typecheck + electron-vite build into out/
npm run build:mac      # build + package the app with electron-builder into dist/
npm run build:unpack   # build + unpacked app only (quick local check)
```

`build:win` and `build:linux` package for those platforms.

## Test and lint

```sh
cd backend
venv/bin/python -m unittest discover -s tests
venv/bin/ruff check . && venv/bin/ruff format --check .

npm run typecheck && npm run lint && npm test   # repo root: every JS workspace
npm run format:check   # Prettier; `npm run format -w <workspace>` fixes it
```

Every JS workspace needs a `typecheck`, `lint`, `format:check` and `test` script, or these
commands fail. One without unit tests says so in its `test` script (see `tools/ui-suite`).

GitHub Actions (`.github/workflows/ci.yml`) runs all of this on every push and pull
request, plus the MCP tool tests and lint (below), the UI suite (below) and production
builds of the desktop and mobile apps. Python tests run on 3.11 (the Pi) and 3.12. Lint
warnings fail it too. It also:

- starts `backend/serve` and `tools/nexus-mcp/serve` on an arm64 machine with dummy
  settings and checks they answer (`tools/ci/boot_check.py`);
- scans the files and the history for secrets with gitleaks. Its rules, and any exception,
  are in `.gitleaks.toml`. If it finds a real one, replace that secret first: the repo is
  public, so deleting the line doesn't help;
- fails if the change brings in a dependency with a known high or critical vulnerability,
  looked up in [OSV](https://osv.dev) (`tools/ci/new_vulnerabilities.py`). Ones that `main`
  (or the PR's base) already has are only listed;
- runs `backend/scripts/check_migrations.py`: a migration that's already on the base branch
  can't be edited, renamed or deleted, since the live database won't run it again, and a
  new one must sort after it.

"All checks" is green only when every job is, and fails if a job in the workflow isn't in its
`needs` (`tools/ci/all_checks.py`). That's the pull request's run; a push's own
run reports as "All checks (push)".

### UI suite

```sh
npm run test:ui                      # repo root: every UI test
npm run test:ui -- -g "repeating"    # only tests whose name matches
npm run test:ui:mobile               # the phone app's
```

The UI suite (`tools/ui-suite`) builds the desktop app and runs its main flows in a hidden
window, against an in-memory backend it starts and stops itself: it needs `backend/venv`
and `npm ci`, but no `.env`, and never touches the live backend or database. The mobile suite
does the same with the phone app, in phone-sized Chromium and WebKit browsers that its first
run downloads. When CI's "UI tests" or "Mobile UI tests" job fails, its artifact has
screenshots and Playwright traces.

To drive the real desktop app from a script (hidden window, screenshots), use the helpers
in `tools/ui-harness`; see its `README.md`.

### Python dependencies

`requirements.txt` (backend and `tools/nexus-mcp`) pins every package, including indirect
ones, so an upstream release can't change what CI tests or the Pi installs (CI fails if one
is missing; `requirements-dev.txt` is written by hand, so pin its packages' own dependencies
there too). It's generated:
edit `requirements.in`, then run this in the same folder (`--upgrade` also moves the
existing pins to their latest versions):

```sh
uv pip compile --universal --python-version 3.11 requirements.in -o requirements.txt
```

## Agent tools (MCP)

`tools/nexus-mcp` is an MCP server with 14 tools for projects (list/get), features and
tasks (list/get/create/update, append to feature notes) and calendar events (list a
window, create, update; recurring occurrences need an explicit `this` / `following` /
`all` scope). No deletes. It calls the API like any client, using `NEXUS_API_URL` /
`NEXUS_API_TOKEN` if set, else the URL and token in `frontend/.env`, and stamps its
writes `X-Nexus-Client: agent`.

It runs one of two ways, picked by `NEXUS_MCP_TRANSPORT`:

- `stdio` (default): Claude Code starts it from `.mcp.json`. No auth: it's a local process.
- `http`: the always-on custom connector for Claude on claude.ai, mobile and Duet, served
  from the Pi through Tailscale Funnel with its own OAuth sign-in. See
  [Claude connector](#claude-connector-http) below.

```sh
cd tools/nexus-mcp
python3 -m venv venv && venv/bin/pip install -r requirements-dev.txt
venv/bin/python -m unittest discover -s tests   # tools (fake API and the real one, in process), http, OAuth
venv/bin/python smoke.py                        # live: writes + deletes "ZZ test" rows
```

`.mcp.json` registers it as `nexus`; approve it once when Claude Code asks (or via
`/mcp`). It launches from the main checkout, so it also works from subdirectories and
git worktrees.

### Claude connector (http)

In http mode the server listens on `127.0.0.1:5002` only: stateless streamable HTTP at
`/mcp` and an unauthenticated `GET /healthz`. Tailscale Funnel publishes it on port 443
of the Pi's name, `https://<pi-name>.<tailnet>.ts.net/mcp`, which is the URL you give
Claude (Claude only connects to connectors on 443). The Flask API stays tailnet-only on
`tailscale serve` port 8443, with the same token gate; the MCP server reaches it on
localhost (`http://127.0.0.1:5001`) with `NEXUS_API_TOKEN`.

Security model:

- Every `/mcp` request needs an OAuth access token; without one it gets `401` with a
  `WWW-Authenticate` pointing at the server's OAuth metadata. There is no unauthenticated
  path to the tools on the Pi.
- The server is its own single-owner OAuth authorization server (`oauth.py`, on the MCP
  SDK's auth routes): dynamic client registration limited to Claude's callback URL (and
  plain-http loopback URLs for MCP Inspector), then a consent page where you type the owner
  passphrase. It's checked against an argon2id hash; 5 wrong tries lock the page for 15
  minutes, per IP and globally.
- PKCE S256 is required, authorization codes last 60 seconds and work once, access tokens
  last 1 hour, refresh tokens 30 days and rotate on every use. Replaying a spent code, or
  a rotated refresh token after a one-time 60-second grace, revokes that whole sign-in.
  Tokens are bound to the `/mcp` URL (audience).
- Tokens and codes are stored only as SHA-256 hashes, in SQLite at `NEXUS_MCP_DB`
  (default `~/.local/share/nexus-mcp/auth.db`; the server refuses a path inside the repo).
- Host and Origin headers must name `NEXUS_MCP_PUBLIC_HOST` or localhost (DNS-rebinding
  check); requests without an Origin, as server-to-server clients send, are fine.
- Logs carry the tool name, OAuth client id and ok/error only. The API token, the
  passphrase, its hash and raw tokens never appear in responses or logs.
- All 14 tools, writes included, are on the connector. Connector writes are stamped
  `X-Nexus-Client: agent`, the same as Claude Code's.

#### Settings

`./serve` reads `tools/nexus-mcp/.env` (gitignored; copy `.env.example`). Variables
already set in the environment win over the file. `server.py` itself reads only the
environment.

| Variable | Default | What it does |
|---|---|---|
| `NEXUS_MCP_TRANSPORT` | `stdio` | `stdio` or `http`. `./serve` forces `http`. |
| `NEXUS_MCP_PORT` | `5002` | http port, bound to `127.0.0.1`. Funnel forwards to it, so change both together. |
| `NEXUS_MCP_PUBLIC_HOST` | none | The Funnel name, bare: `<pi-name>.<tailnet>.ts.net` (no scheme, port or path). Sets the OAuth issuer `https://<host>` and the token audience `https://<host>/mcp`, and is the only non-local Host/Origin accepted. Required in http mode unless `NEXUS_MCP_LOCAL_AUTH=1`. |
| `NEXUS_MCP_PUBLIC_PORT` | `443` | The port Funnel serves the connector on. Any other port goes into the issuer, audience and accepted Host/Origin (`https://<host>:<port>`). Leave it: Claude only connects to connectors on 443. |
| `NEXUS_MCP_OWNER_PASSPHRASE_HASH` | none | argon2id hash of the consent-page passphrase, from `server.py hash-passphrase`. Required in http mode. |
| `NEXUS_MCP_DB` | `~/.local/share/nexus-mcp/auth.db` | SQLite file for clients and hashed tokens. Must be outside the repo. `register-client` and `revoke-all` also read it from `.env`. |
| `NEXUS_MCP_LOCAL_AUTH` | off | `1`: OAuth for `http://localhost:<port>` with no public host, for testing with MCP Inspector. Can't be combined with `NEXUS_MCP_PUBLIC_HOST`. |
| `NEXUS_MCP_ALLOW_UNAUTHENTICATED` | off | `1`: `/mcp` with no OAuth at all. Local dev only: refused together with `NEXUS_MCP_PUBLIC_HOST`, and `./serve` always clears it. |
| `NEXUS_API_URL` / `NEXUS_API_TOKEN` | `frontend/.env`, then `http://127.0.0.1:5001` | The Nexus API the tools call. On the Pi: `http://127.0.0.1:5001` and `backend/.env`'s `NEXUS_API_TOKEN` (the Pi has no `frontend/.env`). |

The argon2 hash is full of `$`. Paste it into `.env` as-is (`./serve` reads the file
literally, never as shell), but single-quote it if you ever set it in a shell.

#### Deploy on the Pi

The deploy files, `tools/nexus-mcp/serve`, `tools/nexus-mcp/.env.example` and
`backend/deploy/nexus-mcp.service`, come from PR #32. With the backend already set up as
in [Deploy](#deploy-raspberry-pi--tailscale):

```sh
cd ~/nexus && git pull
cd tools/nexus-mcp
python3 -m venv venv              # if it isn't there yet
venv/bin/pip install -r requirements.txt   # mcp + argon2-cffi
venv/bin/python server.py hash-passphrase  # asks twice (12+ characters), prints the hash
cp .env.example .env              # fill in NEXUS_API_TOKEN (backend/.env's),
                                  # NEXUS_MCP_PUBLIC_HOST=<pi-name>.<tailnet>.ts.net and
                                  # NEXUS_MCP_OWNER_PASSPHRASE_HASH=<the hash>
chmod 600 .env
./serve                           # quick check (logs "OAuth on: issuer ..."), then Ctrl-C

# Run at boot (systemd user unit; linger is already on from the backend)
cp ~/nexus/backend/deploy/nexus-mcp.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now nexus-mcp
curl http://127.0.0.1:5002/healthz          # {"ok":true}

# Public HTTPS on the Pi's .ts.net name, port 443 -> 127.0.0.1:5002.
# The API must be on 8443 first: on a Pi still serving it on 443, follow
# "Moving the API to :8443" under Deploy instead (it includes this step).
sudo tailscale funnel --bg --https=443 5002
tailscale funnel status   # 443 (Funnel on) -> 127.0.0.1:5002; 8443 (the API) not on Funnel
curl https://<pi-name>.<tailnet>.ts.net/healthz
```

If Funnel isn't allowed for the Pi yet, the `tailscale funnel` command prints a link to
turn it on in the admin console. Never turn Funnel on for 8443: that would make the
Flask API public. `./serve` always clears `NEXUS_MCP_ALLOW_UNAUTHENTICATED`, and the
server won't start in http mode without the passphrase hash, so the public server always
runs OAuth.

Logs: `journalctl --user -u nexus-mcp -f`. Update: `git pull &&
tools/nexus-mcp/venv/bin/pip install -r tools/nexus-mcp/requirements.txt && systemctl
--user restart nexus-mcp`.

#### Add the connector in Claude

On claude.ai (steps from Anthropic's help center, "Get started with custom connectors
using remote MCP"):

1. Open Settings → Connectors (claude.ai/customize/connectors), click "+ Add", then
   "Add custom connector".
2. URL: `https://<pi-name>.<tailnet>.ts.net/mcp`, exactly (no port). Click "Continue".
3. Name it (e.g. Nexus). Under "Sign-in method" pick "OAuth", then "Automatic
   registration (DCR)". Click "Add".
4. Connect it. Claude opens the Nexus consent page: type the owner passphrase and click
   Allow. Claude keeps itself signed in with the refresh token.

Connectors belong to the Claude account, and Claude calls them from Anthropic's servers,
so once added it works on claude.ai, Desktop, the mobile apps and Duet. Turn it on per
chat from "+" → Connectors.

If automatic registration ever fails, register a client by hand on the Pi and pick "Your
own OAuth client" in step 3 instead:

```sh
cd ~/nexus/tools/nexus-mcp
venv/bin/python server.py register-client            # prints client_id + client_secret
venv/bin/python server.py register-client --auth-method none   # public client, no secret
```

`--auth-method` is `client_secret_post` (default), `client_secret_basic` or `none`;
`--redirect-uri` (repeatable) defaults to Claude's callback URLs; `--name` is what the
consent page shows (default `Claude`).

#### Passphrase and tokens

Run these on the Pi as the user the service runs as (they use its `NEXUS_MCP_DB`, read
from `tools/nexus-mcp/.env` when it's not in the environment).

- **Rotate the passphrase**: `venv/bin/python server.py hash-passphrase`, put the new hash
  in `.env`, `systemctl --user restart nexus-mcp`. Tokens already issued stay valid, so if
  the old passphrase may have leaked, run `revoke-all` too.
- **Sign everything out**: `venv/bin/python server.py revoke-all` deletes every access
  and refresh token (and pending code); no restart needed. Registered clients are kept,
  so Claude just asks you to sign in again. A client's own `/revoke` call ends only that
  one sign-in.

#### Test locally

With MCP Inspector, against your local backend:

```sh
cd tools/nexus-mcp
NEXUS_MCP_TRANSPORT=http NEXUS_MCP_LOCAL_AUTH=1 \
NEXUS_MCP_OWNER_PASSPHRASE_HASH='<hash from hash-passphrase>' \
NEXUS_MCP_DB=/tmp/nexus-mcp-test.db \
venv/bin/python server.py
npx @modelcontextprotocol/inspector   # Streamable HTTP, URL http://localhost:5002/mcp
```

Use `http://localhost:<port>/mcp` exactly: with `NEXUS_MCP_LOCAL_AUTH=1` the issuer is
`http://localhost:<port>`, and signing in through `127.0.0.1` fails with
`invalid_target` (the token audience is the localhost URL). A throwaway test DB keeps
test clients and tokens apart from other runs. For a quick check with no OAuth at all,
`NEXUS_MCP_TRANSPORT=http NEXUS_MCP_ALLOW_UNAUTHENTICATED=1 venv/bin/python server.py`
(never with `NEXUS_MCP_PUBLIC_HOST` set; the server refuses).

`smoke.py` drives every tool live, through stdio by default or a running http server:

```sh
venv/bin/python smoke.py                                          # stdio
NEXUS_MCP_ACCESS_TOKEN=<token> venv/bin/python smoke.py --http http://localhost:5002/mcp
venv/bin/python smoke.py --http http://localhost:5002/mcp --sign-in   # asks for the passphrase
venv/bin/python smoke.py --http https://<pi-name>.<tailnet>.ts.net/mcp --sign-in  # via Funnel (443), as Claude
```

In http mode it also checks `/healthz` and that `/mcp` refuses a missing or made-up token.
The token can come from `NEXUS_MCP_ACCESS_TOKEN` (e.g. copied from Inspector), or
`--sign-in` runs the OAuth flow and revokes its tokens at the end; tokens are never
printed. Setup and cleanup go straight to the API, so `NEXUS_API_URL` / `NEXUS_API_TOKEN`
(or `frontend/.env`) must point at the same backend the server uses. It writes and
deletes "ZZ test" rows in that backend's database.

#### Check after the first deploy

These couldn't be tested before the Pi was live:

- Funnel passes `Host: <pi-name>.<tailnet>.ts.net` (or `<host>:443`; both are
  accepted) and appends the caller to `X-Forwarded-For`. Without it every consent attempt
  looks like it comes from 127.0.0.1, and the per-IP lockout acts as the global one.
- Claude's requests carry no `Origin` header, or one naming the public host. Rejected
  Host/Origin headers show up as SDK warnings in `journalctl --user -u nexus-mcp`.

## Database

Schema lives in raw SQL migrations under `backend/supabase/migrations`. Apply with the
Supabase CLI from `backend/`:

```sh
supabase migration new <name>
supabase db push
```

A schema change also goes in `backend/tests/fake_schema.py`, the fake database's copy;
`tests/test_schema.py` fails until the two match.

See `CLAUDE.md` for architecture and conventions.
