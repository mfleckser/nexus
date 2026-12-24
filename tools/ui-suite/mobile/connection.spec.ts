import { api, clearFaults, injectFault, type Fault } from "../backend.ts";
import { fromToday } from "../dates.ts";
import { expectSavedTasks } from "../tasks.ts";
import { banner, check, expectAgenda, pullDown, quickAdd, seedEvent, seedTask, toast } from "./agenda.ts";
import { expect, test } from "./fixtures.ts";

const PAY_RENT = { title: "Pay rent", due: fromToday(0, "15:00") };
const TODO = "[ ] Pay rent | Due 3:00 PM";
const DONE = "[x] Pay rent | Due 3:00 PM";
const LUNCH = "Lunch | 12:30 PM – 1:30 PM";

test.beforeEach(async () => {
    await seedEvent("Lunch", 0, "12:30", "13:30");
    await seedTask("Pay rent", 0, "15:00");
});

test.describe("offline", () => {
    test.use({ failedRequests: true });

    const OUTAGES: Fault["kind"][] = ["unreachable", "bad_gateway"];
    for (const kind of OUTAGES) {
        test(`${kind}: the last copy shows, read-only, until the backend is back`, async ({ page }) => {
            await page.goto("/");
            await expectAgenda(page, { Today: [LUNCH, TODO] });
            await expect(quickAdd(page)).toBeEnabled();
            await quickAdd(page).tap();
            const sheet = page.getByRole("dialog", { name: "Quick add" });
            await sheet.getByLabel("Task title").fill("Buy milk");

            await injectFault({ kind, reads: true });
            await seedTask("Added meanwhile", 0, "16:00");
            await page.clock.fastForward(60_000); // the next refresh
            await expect(banner(page)).toContainText("Updated 12:00 PM. Read-only until Nexus is back.");
            await expect(toast(page)).toBeHidden();
            await expectAgenda(page, { Today: [LUNCH, TODO] });

            // Nothing can be changed, in the open sheet either.
            await expect(sheet.getByText("Offline: adding is off")).toBeVisible();
            await expect(sheet.getByRole("button", { name: "Add" })).toBeDisabled();
            await sheet.getByRole("button", { name: "Cancel" }).tap();
            await expect(quickAdd(page)).toBeDisabled();
            await expect(check(page, "Complete Pay rent")).toBeDisabled();

            await clearFaults();
            await page.clock.fastForward(60_000);
            await expect(banner(page)).toBeHidden();
            await expectAgenda(page, { Today: [LUNCH, TODO, "[ ] Added meanwhile | Due 4:00 PM"] });
            await check(page, "Complete Pay rent").tap();
            await expectSavedTasks([
                { ...PAY_RENT, status: "complete" },
                { title: "Added meanwhile", status: "todo", due: fromToday(0, "16:00") },
            ]);
        });
    }

    test("the app opens with the last copy, a check-off included", async ({ page }) => {
        await page.goto("/");
        await check(page, "Complete Pay rent").tap();
        await expectSavedTasks([{ ...PAY_RENT, status: "complete" }]);
        await expectAgenda(page, { Today: [LUNCH, DONE] });
        // Until then the app's own files aren't on the phone.
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));

        await injectFault({ kind: "unreachable", reads: true }); // the app's files too
        await page.reload();
        await expect(banner(page)).toContainText("Read-only until Nexus is back.");
        await expectAgenda(page, { Today: [LUNCH, DONE] });
        await expect(check(page, "Reopen Pay rent")).toBeDisabled();

        await clearFaults();
        await banner(page).getByRole("button", { name: "Retry" }).tap();
        await expect(banner(page)).toBeHidden();
        await expect(check(page, "Reopen Pay rent")).toBeEnabled();
    });

    test("with nothing stored yet, the app says so and recovers", async ({ page }) => {
        await injectFault({ kind: "unreachable", table: "tasks", reads: true });
        await page.goto("/");
        await expect(banner(page)).toContainText("Nothing saved on this phone yet.");
        await expectAgenda(page, {});
        await expect(quickAdd(page)).toBeDisabled();

        await clearFaults();
        await banner(page).getByRole("button", { name: "Retry" }).tap();
        await expect(banner(page)).toBeHidden();
        await expectAgenda(page, { Today: [LUNCH, TODO] });
    });
});

test.describe("a failed save", () => {
    test.use({ failedRequests: true });

    const FAILURES: { fault: Fault; detail: string; offline: boolean }[] = [
        { fault: { kind: "error" }, detail: "Internal server error", offline: false },
        // Reads fail as well, so refetching can't be what puts the screen right.
        { fault: { kind: "unreachable", reads: true }, detail: "Can't reach the backend", offline: true },
    ];
    for (const { fault, detail, offline } of FAILURES) {
        test(`${fault.kind}: a check-off is undone and reported`, async ({ page }) => {
            await page.goto("/");
            await expectAgenda(page, { Today: [LUNCH, TODO] });
            await injectFault(fault);

            await check(page, "Complete Pay rent").tap();
            await expect(toast(page)).toContainText(`Couldn't complete task: ${detail}`);
            await expectAgenda(page, { Today: [LUNCH, TODO] });
            await expect(banner(page)).toBeVisible({ visible: offline });

            await clearFaults();
            await expectSavedTasks([{ ...PAY_RENT, status: "todo" }]);
            await page.reload();
            await expectAgenda(page, { Today: [LUNCH, TODO] });
        });
    }

    test("a quick add stays open to try again", async ({ page }) => {
        await page.goto("/");
        await injectFault({ kind: "error" });
        await quickAdd(page).tap();
        const sheet = page.getByRole("dialog", { name: "Quick add" });
        await sheet.getByLabel("Task title").fill("Buy milk");
        await sheet.getByRole("button", { name: "Add" }).tap();
        await expect(toast(page)).toContainText("Couldn't add task: Internal server error");
        await expect(sheet.getByLabel("Task title")).toHaveValue("Buy milk");
        await sheet.getByRole("tab", { name: "Event" }).tap();
        await sheet.getByRole("button", { name: "Add" }).tap();
        await expect(toast(page)).toContainText("Couldn't add event: Internal server error");
        await expectAgenda(page, { Today: [LUNCH, TODO] });

        await clearFaults();
        await sheet.getByRole("tab", { name: "Task" }).tap();
        await sheet.getByRole("button", { name: "Add" }).tap();
        await expect(sheet).toBeHidden();
        await expectAgenda(page, { Today: [LUNCH, TODO, "[ ] Buy milk | Due 11:30 PM"] });
        await expectSavedTasks([
            { ...PAY_RENT, status: "todo" },
            { title: "Buy milk", status: "todo", due: fromToday(0, "23:30") },
        ]);
    });

    test("a refresh that finishes right after doesn't hide the notice", async ({ page }) => {
        await page.goto("/");
        await expectAgenda(page, { Today: [LUNCH, TODO] });
        await injectFault({ kind: "error", table: "tasks" });
        await injectFault({ kind: "hold", table: "events", reads: true });
        await seedTask("Added meanwhile", 0, "16:00");
        await page.clock.fastForward(60_000);

        await check(page, "Complete Pay rent").tap();
        await expect(toast(page)).toContainText("Couldn't complete task");
        await clearFaults();
        await expectAgenda(page, { Today: [LUNCH, TODO, "[ ] Added meanwhile | Due 4:00 PM"] });
        await expect(toast(page)).toContainText("Couldn't complete task");
        await page.clock.fastForward(6_000);
        await expect(toast(page)).toBeHidden();
    });
});

test("a refresh during a slow check-off doesn't undo it on screen", async ({ page }) => {
    await page.goto("/");
    await expectAgenda(page, { Today: [LUNCH, TODO] });
    await injectFault({ kind: "hold", table: "tasks" });
    await check(page, "Complete Pay rent").tap();

    await seedTask("Added meanwhile", 0, "16:00");
    await pullDown(page);
    // Shown once the refresh is done, with the check-off still waiting.
    await expectAgenda(page, { Today: [LUNCH, DONE, "[ ] Added meanwhile | Due 4:00 PM"] });
    expect((await api.listTasks())[0].status).toBe("todo");

    await clearFaults();
    await expectSavedTasks([
        { ...PAY_RENT, status: "complete" },
        { title: "Added meanwhile", status: "todo", due: fromToday(0, "16:00") },
    ]);
    await expectAgenda(page, { Today: [LUNCH, DONE, "[ ] Added meanwhile | Due 4:00 PM"] });
});

test("two quick taps on a task are saved in order", async ({ page }) => {
    await page.goto("/");
    await expectAgenda(page, { Today: [LUNCH, TODO] });
    const saves: number[] = [];
    page.on("response", (res) => res.request().method() === "PUT" && saves.push(res.status()));
    await injectFault({ kind: "hold", table: "tasks", times: 1 }); // only the first is slow
    await check(page, "Complete Pay rent").tap();
    await check(page, "Reopen Pay rent").tap();
    await expectAgenda(page, { Today: [LUNCH, TODO] });

    await clearFaults();
    await expect.poll(() => saves).toEqual([200, 200]);
    await expectAgenda(page, { Today: [LUNCH, TODO] });
    await expectSavedTasks([{ ...PAY_RENT, status: "todo" }]);
});

test.describe("without the service worker", () => {
    test.use({ serviceWorkers: "block" }); // or page.route misses requests in WebKit

    test("a refresh that already has a new task doesn't show it twice", async ({ page }) => {
        await page.goto("/");
        await expectAgenda(page, { Today: [LUNCH, TODO] });
        const refreshed = Promise.withResolvers<void>();
        await page.route("**/api/v1/tasks", async (route) => {
            if (route.request().method() !== "POST") return route.fallback();
            const response = await route.fetch(); // saved, but the phone doesn't know yet
            await refreshed.promise;
            await route.fulfill({ response });
        });
        await quickAdd(page).tap();
        const sheet = page.getByRole("dialog", { name: "Quick add" });
        await sheet.getByLabel("Task title").fill("Buy milk");
        await sheet.getByRole("button", { name: "Add" }).tap();
        await expectSavedTasks([
            { ...PAY_RENT, status: "todo" },
            { title: "Buy milk", status: "todo", due: fromToday(0, "23:30") },
        ]);

        const agenda = { Today: [LUNCH, TODO, "[ ] Buy milk | Due 11:30 PM"] };
        await pullDown(page);
        await expectAgenda(page, agenda);
        await expect(sheet.getByRole("button", { name: "Adding…" })).toBeVisible(); // still waiting
        refreshed.resolve();
        await expect(sheet).toBeHidden();
        await expectAgenda(page, agenda);
    });
});
