# UI suite

Regression tests for the desktop app, and for the phone app ([below](#mobile-suite)). The
desktop app's cover its main flows: events, recurring edits, dragging, the month view, tasks
and due-date pins, time blocks, the projects kanban, feature notes, and what happens when
saving fails. They click through the real app in a hidden window and check what it shows,
what the backend saved, and what's still there after a reload.

```sh
npm run test:ui                            # from the repo root
npm run test:ui -- tests/tasks.spec.ts     # one file; -g "drag" for matching names
npm run test:ui -- --repeat-each 5         # look for flakiness
npx playwright show-trace tools/ui-suite/test-results/<test>/trace.zip   # after a failure
```

A run starts its own backend on a free port, `backend/tests/ui_server.py`: the real Flask app
on the in-memory database the backend's unit tests use. It then builds the app against it
(with `tools/ui-harness`) and runs the tests one at a time. No `.env` value
reaches the app or the backend, and the token is a fixed dummy the live backend refuses, so
the suite can't touch live data.

## Writing a test

```ts
import { api } from "../backend.ts";
import { weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

test("rename a task", async ({ open }) => {
  await api.createTask({ title: "Pay rent", due_at: weekDay(3, "15:00").toISOString() }); // seed first
  const page = await open(); // launches the app
  // ... act, then check the screen, the backend (`api`) and page.reload()
});
```

- Every test starts with an empty database and a new app profile.
- **Dates** come from `dates.ts` and are relative to today. The app's clock starts at noon
  today, in New York time. Put events on a day of the shown week, between 9:00 and 17:00.
- **Waiting**: use `expect(locator)` and `expect.poll`, never a fixed sleep. The app updates
  the screen before the save finishes, so poll the backend too, before reloading.
- **Whole state**: compare the full list (`expectShown`, `expectSaved`, `expectBoard`), so a
  change to something the test didn't touch fails it as well.
- An error the app logs, which every error notice does, fails the test. One that causes an
  error on purpose takes the `appErrors` fixture and calls `expectNotice` (`notices.ts`),
  which checks it and empties it.
- **Failures**: `injectFault` (`backend.ts`) makes the app's requests go wrong until
  `clearFaults` or the next test. `error`: the database fails the write, the API answers 500.
  `unreachable`: the connection drops. `bad_gateway`: a 502. `hold`: the request waits for
  `clearFaults`, to see the app mid-save. Narrow it with `table` and `times`; add `reads` to
  break reads too. The test's own `api` calls always work.
- **Rollback**: check the notice before the screen. Until it shows, the edit may not have
  been undone yet, or even made.
- `page.clock.fastForward` moves the app's timers on, such as its refetch every 15 seconds.

## Security boundary

`tests/boundary.spec.ts` checks what the page can't do: reach Node, the network or anything
beyond the preload's `window.api`, leave the app's own document, or open a URL other than
http(s) and mailto. It replaces `shell.openExternal`, so no browser opens. Update its lists
when you change the preload API on purpose.

"the OS sandboxes the page's process" needs a machine that can run Chromium's sandbox. It
runs on macOS and in CI, which allows user namespaces for it, and is skipped on other Linux
systems that deny them (Ubuntu 24.04 by default). The window's own settings are checked
everywhere.

## Mobile suite

`mobile/` tests the phone app: the agenda, checking tasks off, quick add, and what happens
when the backend can't be reached or a save fails.

```sh
npm run test:ui:mobile                         # from the repo root; same options as test:ui
npm run test:ui:mobile -- --project=webkit     # one browser
```

It runs the production build in two browsers the size of a phone: Chromium, and WebKit,
Safari's engine. The first run downloads them. The same test backend serves the app and its
API on one address, as `tailscale serve` does on the Pi, so the `unreachable` fault with
`reads` takes the app's own files away too.

Tests use Playwright's `page` (`mobile/fixtures.ts`): seed, then `page.goto("/")`. Compare the
whole agenda with `expectAgenda` (`mobile/agenda.ts`). Failed requests make the browser log
errors, so tests that cause them set `test.use({ failedRequests: true })`. The phone gives up
on a request after 8 seconds of the app's clock: don't `fastForward` past that while one is
held.

## Settings

- `NEXUS_UI_PORT`: port for the suite's backend. Default: a free one.
- `NEXUS_UI_TODAY`: run as if on another day, e.g. `2027-03-13`, the day before a DST change.
- `NEXUS_UI_TZ`: time zone of the app and the tests. Default: `America/New_York`.
- `NEXUS_UI_BACKEND_URL`: use a running test backend instead of starting one. It must take the
  suite's token and serve `POST /__test__/reset`; any other backend is refused. Desktop suite
  only.
