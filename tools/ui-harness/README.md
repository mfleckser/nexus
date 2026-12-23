# UI harness

Helpers for driving the real desktop app with Playwright, in a hidden window, against any
backend. `npm ci` at the repo root installs it (`playwright-core` is pinned here). It runs
as plain TypeScript on Node 22.18+; no build step.

Keep scripts and screenshots outside the repo, and import the harness by absolute path:

```js
// check.mjs
const { buildApp, launchApp, screenshot, deleteTestRows } = await import("<repo>/tools/ui-harness/index.ts");

const backend = { url: "http://127.0.0.1:5055", token: process.env.NEXUS_API_TOKEN };
const PREFIX = "ZZ test my-branch"; // name every row you create "<PREFIX> ..."

const main = await buildApp(backend);
let run;
try {
  run = await launchApp(main);
  const { page } = run; // a Playwright Page
  // ... create rows (inside the `try`, so they always get cleaned up) and drive the app ...
  await screenshot(page, "<scratch>/tasks.png", page.getByText(`${PREFIX} task`));
} finally {
  await run?.close();
  await deleteTestRows(backend, PREFIX);
}
```

```sh
node --env-file=<repo>/backend/.env check.mjs   # NEXUS_API_TOKEN for a local backend
```

- `buildApp(backend)` builds the app with that URL and token baked in and returns the main
  script's path. Rebuild after frontend changes. Each backend gets
  its own folder in `frontend/out/ui-harness`; the normal build in `frontend/out` stays.
- `launchApp(main)` sets `NEXUS_HIDDEN=1` and starts with a fresh profile, in a window the
  size of the screen. Returns `page`, `app` (Playwright's `ElectronApplication`) and `close`.
- `screenshot(page, path, crop?)` saves a PNG. `crop` is a selector, a locator or a region
  `{ x, y, width, height }`; leave it out for the whole window.
- `deleteTestRows(backend, prefix, events?)` deletes the tasks, events, features and
  projects named with the prefix, one at a time. It logs and returns failures
  (`{ deleted, failed }`) instead of throwing: check `failed` and delete those by hand. It
  looks for events within a year of now; pass `{ start, end }` if yours are further out.

The harness never reads a `.env` file itself, so the backend is always the one you pass.
For the backend the desktop app normally uses, run with `--env-file=<repo>/frontend/.env`
and pass `MAIN_VITE_NEXUS_API_URL` / `MAIN_VITE_NEXUS_API_TOKEN` from `process.env`. That
one and a local `backend/start` both write to the live database.
