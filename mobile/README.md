# Nexus mobile

The phone client: a React web app (Vite) installed on the iPhone home screen from Safari.
One screen: an agenda of today and the
next 7 days (events plus due tasks, overdue tasks on top, later and undated tasks
folded at the bottom), checking tasks off, and a quick-add sheet for a task or a
one-off event. No calendar grid, projects or notifications yet.

It talks to the backend through `@nexus/shared`: `createNexusClient` over
`fetchTransport` against `/api/v1`, sending `X-Nexus-Client: mobile` (rows it
creates get `created_via = mobile`). The agenda uses the shared due-date task groups
and all-day day mapping, so it matches the desktop app.

## Setup

From the repo root (one `node_modules` for every workspace):

```sh
npm install
cp mobile/.env.example mobile/.env   # token, see below
```

`mobile/.env`:

- `VITE_NEXUS_API_TOKEN`: the backend's `NEXUS_API_TOKEN`. It's compiled into the JS
  bundle, so anyone who can open the app can read it: serve it on the tailnet only,
  never through Funnel.
- `VITE_NEXUS_API_URL`: backend that the dev and preview servers forward `/api` to.
  Defaults to `http://127.0.0.1:5055` (`NEXUS_PORT=5055 backend/start`). The built app
  ignores it.

The app always calls `/api` on the origin that serves it, because the backend sends no
CORS headers. Whatever serves the app has to forward `/api` to the backend too.

## Run

```sh
cd mobile
npm run dev       # dev server with hot reload
npm run build     # typecheck + production build into dist/
npm run preview   # serve dist/ locally
```

## Put it on the phone

On the Pi, `tailscale serve` hosts the build and the API together on their own port,
tailnet only (the service worker needs its HTTPS):

```sh
cd ~/nexus && npm install        # needs Node 20.19+ (or build elsewhere and copy dist/)
npm run build -w @nexus/mobile
sudo tailscale serve --bg --https=8444 "$HOME/nexus/mobile/dist"
sudo tailscale serve --bg --https=8444 --set-path=/api http://127.0.0.1:5001/api
```

On the iPhone, connected to the tailnet, open `https://<pi-name>.<tailnet>.ts.net:8444`
in Safari, then Share > Add to Home Screen. To update, pull and build again: the app
downloads the new version when it's opened and shows it the next time it launches.

## Offline

Every successful fetch is saved on the phone (localStorage), and a service worker keeps
the app's own files there, so it opens without a connection. When the backend can't be
reached (or `tailscale serve` answers 502 for it), the app shows that last copy under an "Offline" banner with its time and a Retry
button. While offline nothing can be changed: checkboxes and quick add are off, and writes
are never queued. It refetches on pull-to-refresh, when the app comes to the foreground
and every minute.

## Checks

`npm run typecheck && npm run lint && npm test` from the repo root covers this
workspace too. `vitest` tests the pure helpers in `src/lib` (agenda building, labels,
quick-add bodies, the stored snapshot). `npm run test:ui:mobile` runs the built app in
phone-sized browsers against an in-memory backend: the agenda, quick add, offline and failed
saves (`tools/ui-suite`).
