import type { Page } from "@playwright/test";
import { api, clearFaults, injectFault, type Fault } from "../backend.ts";
import {
    card,
    cell,
    expectBoard,
    expectSavedBoard,
    expectShownBoard,
    featureLabel,
    featureNames,
    openProject,
    seedProject,
} from "../board.ts";
import { clickSlot, dragEvent, expectSaved, expectShown, openEvent, pickScope, saved, seedEvent } from "../calendar.ts";
import { dateTimeInput, TODAY, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";
import { expectNotice } from "../notices.ts";
import { check, expectGroup, expectPins, expectSavedTasks, row } from "../tasks.ts";

/**
 * Edits show on screen before they're saved. When the save fails, the screen goes back to
 * what's saved and a notice says what failed.
 */
const OUTAGES: { name: string; fault: Fault; detail: string }[] = [
    { name: "the backend fails", fault: { kind: "error" }, detail: "Internal server error" },
    // Reads fail as well, so refetching can't be what puts the screen right.
    {
        name: "the backend is unreachable",
        fault: { kind: "unreachable", reads: true },
        detail: "Can't reach the backend",
    },
];

/**
 * Starts the outage for requests on `tables`. Also stops the app's clock: a refetch on its
 * timer would fail too, and log errors of its own.
 */
async function startOutage(page: Page, fault: Fault, ...tables: NonNullable<Fault["table"]>[]) {
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    for (const table of tables) await injectFault({ ...fault, table });
}

const LUNCH = { title: "Lunch", day: 2, time: "12:00 PM – 1:00 PM" };
const REVIEW = { title: "Review", day: 2, time: "3:00 PM – 4:00 PM" };
const SAVED_EVENTS = [saved("Lunch", 2, "12:00", "13:00"), saved("Review", 2, "15:00", "16:00")];

async function seedEvents() {
    await seedEvent("Lunch", 2, "12:00", "13:00");
    await seedEvent("Review", 2, "15:00", "16:00");
}

const DUE = weekDay(TODAY, "15:00");
const PINS = ["Call mom", "Pay rent"].map((title) => ({ title, day: TODAY, time: "3:00 PM" }));
const SAVED_TASKS = ["Pay rent", "Call mom"].map((title) => ({ title, status: "todo", due: DUE }));

async function seedTasks() {
    for (const { title } of SAVED_TASKS) await api.createTask({ title, due_at: DUE.toISOString() });
}

const BOARD = { "General/todo": ["Book venue"], "Launch/todo": ["Write copy"] };

for (const { name, fault, detail } of OUTAGES) {
    test.describe(`when ${name}`, () => {
        test("changes to an event are undone", async ({ open, appErrors }) => {
            await seedEvents();
            const page = await open();
            await expectShown(page, [LUNCH, REVIEW]);
            await startOutage(page, fault, "events");

            await dragEvent(page, "Lunch", { days: 2, minutes: 60 });
            await expectNotice(page, appErrors, "Couldn't save event", detail);
            await expectShown(page, [LUNCH, REVIEW]);

            const form = await openEvent(page, "Lunch");
            await form.getByRole("button", { name: "Delete event" }).click();
            await page.getByRole("dialog", { name: "Delete event?" }).getByRole("button", { name: "Delete" }).click();
            await expectNotice(page, appErrors, "Couldn't delete event", detail);
            await expectShown(page, [LUNCH, REVIEW]);

            const newEvent = await clickSlot(page, 4, 10);
            await newEvent.getByLabel("Title").fill("Dentist");
            await newEvent.getByRole("button", { name: "Save" }).click();
            await expectNotice(page, appErrors, "Couldn't create event", detail);
            await expectShown(page, [LUNCH, REVIEW]);

            await clearFaults();
            await expectSaved(SAVED_EVENTS);
            await page.reload();
            await expectShown(page, [LUNCH, REVIEW]);
        });

        test("changes to a series are undone", async ({ open, appErrors }) => {
            const days = [1, 2, 3, 4, 5];
            const shown = days.map((day) => ({ title: "Standup", day, time: "10:00 AM – 11:00 AM" }));
            await seedEvent("Standup", 1, "10:00", "11:00", "FREQ=DAILY;COUNT=5");
            const page = await open();
            await expectShown(page, shown);
            await startOutage(page, fault, "events");

            for (const scope of ["This event", "This and following events"]) {
                await dragEvent(page, "Standup", { nth: 2, minutes: 180 });
                await pickScope(page, scope);
                await expectNotice(page, appErrors, "Couldn't save event", detail);
                await expectShown(page, shown);
            }

            await clearFaults();
            await expectSaved(days.map((day) => saved("Standup", day, "10:00", "11:00")));
            await page.reload();
            await expectShown(page, shown);
        });

        test("changes to a task are undone", async ({ open, appErrors }) => {
            await seedTasks();
            const page = await open();
            const payRent = row(page, "Pay rent");
            await expectPins(page, PINS);
            await startOutage(page, fault, "tasks");

            await check(payRent, "Mark complete").click();
            await expectNotice(page, appErrors, "Couldn't update task", detail);
            await expect(check(payRent, "Mark complete")).toBeVisible();

            await payRent.click();
            await payRent.getByRole("button", { name: "Edit" }).click();
            const form = page.locator(".task-row .task-form");
            await form.getByPlaceholder("Task title").fill("Pay rent and power");
            await form.getByLabel("Due").fill(dateTimeInput(weekDay(TODAY, "10:30")));
            await form.getByRole("button", { name: "Save" }).click();
            await expectNotice(page, appErrors, "Couldn't save task", detail);
            await expectGroup(page, "Today", ["Pay rent", "Call mom"]);
            await expectPins(page, PINS);

            await payRent.getByRole("button", { name: "Delete" }).click();
            await payRent.getByRole("button", { name: "Confirm delete?" }).click();
            await expectNotice(page, appErrors, "Couldn't delete task", detail);
            await expectPins(page, PINS);

            await clearFaults();
            await expectSavedTasks(SAVED_TASKS);
            await page.reload();
            await expectPins(page, PINS);
        });

        test("changes on the project board are undone", async ({ open, appErrors }) => {
            const { projectId, featureId } = await seedProject();
            const page = await open();
            await openProject(page);
            await expectShownBoard(page, BOARD);
            await startOutage(page, fault, "tasks", "features");

            await card(page, "Book venue").dragTo(cell(page, featureId, "active"));
            await expectNotice(page, appErrors, "Couldn't move task", detail);
            await expectShownBoard(page, BOARD);

            const launch = featureLabel(page, "Launch");
            await launch.hover();
            await launch.getByRole("button", { name: "Feature actions" }).click();
            await launch.getByRole("button", { name: "Edit" }).click();
            await page.locator(".kb-feature-edit-form input").fill("Liftoff");
            await page.getByRole("button", { name: "Save" }).click();
            await expectNotice(page, appErrors, "Couldn't rename feature", detail);
            await expectShownBoard(page, BOARD);

            await launch.hover();
            await launch.getByRole("button", { name: "Feature actions" }).click();
            await launch.getByRole("button", { name: "Delete" }).click();
            await page.getByRole("dialog", { name: "Delete feature?" }).getByRole("button", { name: "Delete" }).click();
            await expectNotice(page, appErrors, "Couldn't delete feature", detail);
            await expectShownBoard(page, BOARD);

            await clearFaults();
            await expectSavedBoard(projectId, BOARD);
            expect(await featureNames(projectId)).toEqual(["Launch"]);
            await page.reload();
            await expectShownBoard(page, BOARD);
        });
    });
}

/**
 * The app gives up on a save after 5 real seconds, so these start holding requests right
 * before the change and do little until `clearFaults`.
 *
 * It also refetches everything every 15 seconds of its own clock. During a slow save that
 * brings the rows as they were, along with what changed elsewhere.
 */
const REFETCH = 15_000;

test.describe("while the backend is slow, a change shows at once and stays", () => {
    const DENTIST = { title: "Dentist", day: 5, time: "10:00 AM – 11:00 AM" };
    const SAVED_DENTIST = saved("Dentist", 5, "10:00", "11:00");

    test("moving an event", async ({ open }) => {
        await seedEvents();
        const page = await open();
        await expectShown(page, [LUNCH, REVIEW]);

        await injectFault({ kind: "hold" });
        await dragEvent(page, "Lunch", { days: 2, minutes: 60 });
        const moved = { title: "Lunch", day: 4, time: "1:00 PM – 2:00 PM" };
        await expectShown(page, [REVIEW, moved]);
        await expectSaved(SAVED_EVENTS);
        await seedEvent("Dentist", 5, "10:00", "11:00");
        await page.clock.fastForward(REFETCH);
        await expectShown(page, [REVIEW, moved, DENTIST]);

        await clearFaults();
        await expectSaved([SAVED_EVENTS[1], saved("Lunch", 4, "13:00", "14:00"), SAVED_DENTIST]);
        await expectShown(page, [REVIEW, moved, DENTIST]);
    });

    test("deleting an event", async ({ open }) => {
        await seedEvents();
        const page = await open();
        const form = await openEvent(page, "Lunch");
        await form.getByRole("button", { name: "Delete event" }).click();

        await injectFault({ kind: "hold" });
        await page.getByRole("dialog", { name: "Delete event?" }).getByRole("button", { name: "Delete" }).click();
        await expectShown(page, [REVIEW]);
        await expectSaved(SAVED_EVENTS);
        await seedEvent("Dentist", 5, "10:00", "11:00");
        await page.clock.fastForward(REFETCH);
        await expectShown(page, [REVIEW, DENTIST]);

        await clearFaults();
        await expectSaved([SAVED_EVENTS[1], SAVED_DENTIST]);
        await expectShown(page, [REVIEW, DENTIST]);
    });

    test("completing and deleting tasks", async ({ open }) => {
        await seedTasks();
        const page = await open();
        const done = check(row(page, "Pay rent"), "Mark incomplete");
        await row(page, "Call mom").click();
        await row(page, "Call mom").getByRole("button", { name: "Delete" }).click();

        await injectFault({ kind: "hold" });
        await row(page, "Call mom").getByRole("button", { name: "Confirm delete?" }).click();
        await check(row(page, "Pay rent"), "Mark complete").click();
        await expect(done).toBeVisible();
        await expectGroup(page, "Today", ["Pay rent"]);
        await expectSavedTasks(SAVED_TASKS);
        await api.createTask({ title: "Buy milk", due_at: DUE.toISOString() });
        await page.clock.fastForward(REFETCH);
        await expectGroup(page, "Today", ["Pay rent", "Buy milk"]);
        await expect(done).toBeVisible();

        await clearFaults();
        await expectSavedTasks([
            { ...SAVED_TASKS[0], status: "complete" },
            { title: "Buy milk", status: "todo", due: DUE },
        ]);
        await expectGroup(page, "Today", ["Pay rent", "Buy milk"]);
        await expect(done).toBeVisible();
    });

    test("moving a card on the board", async ({ open }) => {
        const { projectId, featureId } = await seedProject();
        const page = await open();
        await openProject(page);

        await injectFault({ kind: "hold" });
        await card(page, "Book venue").dragTo(cell(page, featureId, "active"));
        const moved = { "Launch/todo": ["Write copy"], "Launch/active": ["Book venue"] };
        await expectShownBoard(page, moved);
        await expectSavedBoard(projectId, BOARD);

        await clearFaults();
        await expectBoard(page, projectId, moved);
    });
});
