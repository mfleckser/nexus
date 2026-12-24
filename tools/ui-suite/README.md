# UI suite

Regression tests for the desktop app's main flows: events, recurring edits, tasks and
due-date pins, the projects kanban. They click through the real app in a hidden window and
check what it shows, what the backend saved, and what's still there after a reload.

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
  error on purpose takes the `appErrors` fixture, checks it and empties it.

## Security boundary

`tests/boundary.spec.ts` checks what the page can't do: reach Node, the network or anything
beyond the preload's `window.api`, leave the app's own document, or open a URL other than
http(s) and mailto. It replaces `shell.openExternal`, so no browser opens. Update its lists
when you change the preload API on purpose.

"the OS sandboxes the page's process" needs a machine that can run Chromium's sandbox. It
runs on macOS, and is skipped on Linux systems that deny user namespaces (Ubuntu 24.04 by
default). The window's own settings are checked everywhere.

## Settings

- `NEXUS_UI_PORT`: port for the suite's backend. Default: a free one.
- `NEXUS_UI_TODAY`: run as if on another day, e.g. `2027-03-13`, the day before a DST change.
- `NEXUS_UI_TZ`: time zone of the app and the tests. Default: `America/New_York`.
- `NEXUS_UI_BACKEND_URL`: use a running test backend instead of starting one. It must take the
  suite's token and serve `POST /__test__/reset`; any other backend is refused.
