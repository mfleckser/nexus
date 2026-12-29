import type { Locator, Page } from "@playwright/test";
import { api } from "../backend.ts";
import { dateTimeInput, TODAY, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

const DUE = weekDay(TODAY, "15:00");
const PIN = { day: TODAY, time: "3:00 PM" }; // DUE on the calendar

const row = (page: Page, title: string) => page.locator(".task-row").filter({ hasText: title });
const pin = (page: Page, title: string) => page.locator(".task-pin").filter({ hasText: title });

/** The round check button of a list row or pin. */
const check = (item: Locator, name: "Mark complete" | "Mark incomplete") =>
    item.getByRole("button", { name, exact: true });

/** Waits until a section of the task list, open on screen, has exactly these tasks. */
async function expectGroup(page: Page, name: string, titles: string[]) {
    const group = page.locator(".task-group").filter({ has: page.getByRole("button", { name }) });
    await expect(group.locator(".task-label")).toHaveText(titles);
}

/** Waits until the week view shows exactly these due-date pins. */
async function expectPins(page: Page, expected: { title: string; day: number; time: string }[]) {
    const pins = () =>
        page.locator(".events-overlay").evaluate((overlay) => {
            const grid = overlay.getBoundingClientRect();
            return [...overlay.querySelectorAll(".task-pin")].map((el) => ({
                title: el.querySelector(".task-pin-title")!.textContent!,
                day: Math.floor(((el.getBoundingClientRect().left - grid.left) / grid.width) * 7),
                time: el.querySelector(".task-pin-time")!.textContent!,
            }));
        });
    await expect.poll(pins, { message: "task pins on the calendar" }).toEqual(expected);
}

/** Waits until the backend has exactly these tasks, oldest first. */
async function expectSavedTasks(expected: { title: string; status: string; due: Date | null }[]) {
    const tasks = async () =>
        (await api.listTasks()).map((t) => ({ title: t.title, status: t.status, due: t.due_at && new Date(t.due_at) }));
    await expect.poll(tasks, { message: "tasks in the backend" }).toEqual(expected);
}

test("create a task with a due date", async ({ open }) => {
    const page = await open();
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByPlaceholder("Task title").fill("Pay rent");
    await page.getByPlaceholder("Description").fill("Before the bank closes");
    await page.getByLabel("Due").fill(dateTimeInput(DUE));
    await page.getByRole("button", { name: "Add", exact: true }).click();

    await expectGroup(page, "Today", ["Pay rent"]);
    await expectPins(page, [{ title: "Pay rent", ...PIN }]);
    await expectSavedTasks([{ title: "Pay rent", status: "todo", due: DUE }]);
    const [task] = await api.listTasks();
    expect(task).toMatchObject({ description: "Before the bank closes", created_via: "desktop" });

    await page.reload();
    await expectGroup(page, "Today", ["Pay rent"]);
    await expectPins(page, [{ title: "Pay rent", ...PIN }]);
});

test("edit a task and move its due date", async ({ open }) => {
    await api.createTask({ title: "Pay rent", due_at: DUE.toISOString() });
    await api.createTask({ title: "Call mom", due_at: DUE.toISOString() });
    const page = await open();
    const otherDay = TODAY < 6 ? TODAY + 1 : TODAY - 1; // still in the shown week

    // From the list
    await row(page, "Pay rent").click();
    await row(page, "Pay rent").getByRole("button", { name: "Edit" }).click();
    const listForm = page.locator(".task-row .task-form");
    await listForm.getByPlaceholder("Task title").fill("Pay rent and power");
    await listForm.getByLabel("Due").fill(dateTimeInput(weekDay(otherDay, "10:30")));
    await listForm.getByRole("button", { name: "Save" }).click();

    const callMom = { title: "Call mom", ...PIN };
    const moved = { title: "Pay rent and power", day: otherDay, time: "10:30 AM" };
    await expectGroup(page, "Today", ["Call mom"]);
    await expectPins(page, otherDay > TODAY ? [callMom, moved] : [moved, callMom]);
    await expectSavedTasks([
        { title: "Pay rent and power", status: "todo", due: weekDay(otherDay, "10:30") },
        { title: "Call mom", status: "todo", due: DUE },
    ]);

    // From its pin
    await pin(page, "Pay rent and power").click();
    const popover = page.getByRole("dialog", { name: "Pay rent and power" });
    await popover.getByRole("button", { name: "Edit" }).click();
    await popover.getByLabel("Due").fill("");
    await popover.getByRole("button", { name: "Save" }).click();

    await expectGroup(page, "No Due Date", ["Pay rent and power"]);
    await expectPins(page, [callMom]);
    await expectSavedTasks([
        { title: "Pay rent and power", status: "todo", due: null },
        { title: "Call mom", status: "todo", due: DUE },
    ]);

    await page.reload();
    await expectGroup(page, "No Due Date", ["Pay rent and power"]);
    await expectPins(page, [callMom]);
});

test("complete a task and undo it", async ({ open }) => {
    await api.createTask({ title: "Pay rent", due_at: DUE.toISOString() });
    await api.createTask({ title: "Call mom", due_at: DUE.toISOString() });
    const page = await open();

    // From its pin
    await check(pin(page, "Pay rent"), "Mark complete").click();
    await expect(check(row(page, "Pay rent"), "Mark incomplete")).toBeVisible();
    await expect(check(row(page, "Call mom"), "Mark complete")).toBeVisible();
    await expectSavedTasks([
        { title: "Pay rent", status: "complete", due: DUE },
        { title: "Call mom", status: "todo", due: DUE },
    ]);
    expect((await api.listTasks())[0].completed_at).not.toBeNull();

    await page.reload();
    await expect(check(pin(page, "Pay rent"), "Mark incomplete")).toBeVisible();

    // From the list
    await check(row(page, "Pay rent"), "Mark incomplete").click();
    await expect(check(pin(page, "Pay rent"), "Mark complete")).toBeVisible();
    await expectSavedTasks([
        { title: "Pay rent", status: "todo", due: DUE },
        { title: "Call mom", status: "todo", due: DUE },
    ]);
    expect((await api.listTasks())[0].completed_at).toBeNull();
});

test("delete a task", async ({ open }) => {
    await api.createTask({ title: "Pay rent", due_at: DUE.toISOString() });
    await api.createTask({ title: "Call mom", due_at: DUE.toISOString() });
    const page = await open();

    await row(page, "Pay rent").click();
    await row(page, "Pay rent").getByRole("button", { name: "Delete" }).click();
    await row(page, "Pay rent").getByRole("button", { name: "Confirm delete?" }).click();

    await expectGroup(page, "Today", ["Call mom"]);
    await expectPins(page, [{ title: "Call mom", ...PIN }]);
    await expectSavedTasks([{ title: "Call mom", status: "todo", due: DUE }]);

    await page.reload();
    await expectGroup(page, "Today", ["Call mom"]);
});
