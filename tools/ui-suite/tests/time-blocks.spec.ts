import { api, injectFault } from "../backend.ts";
import { expectSaved, expectShown, openEvent, saved } from "../calendar.ts";
import { TODAY, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";
import { expectNotice } from "../notices.ts";
import { row } from "../tasks.ts";

// The app opens at noon, so that's when a new block starts.
const BLOCK = { title: "Write report", day: TODAY, time: "12:00 PM – 1:00 PM" };
const SAVED_BLOCK = saved("Write report", TODAY, "12:00", "13:00");

test("block time for a task, then delete the event", async ({ open }) => {
    await api.createTask({ title: "Write report" });
    const page = await open();
    const task = row(page, "Write report");
    const blockTime = task.getByRole("button", { name: "+ Block time" });

    await task.click();
    await blockTime.click();
    await page.getByRole("dialog", { name: "New event" }).getByRole("button", { name: "Save" }).click();
    await expectShown(page, [BLOCK]);
    await expectSaved([SAVED_BLOCK]);
    await expect(task).toContainText("12:00 PM – 1:00 PM");
    await expect(blockTime).toHaveCount(0);
    await expect.poll(linkedEvents).toEqual(["Write report"]);

    // The event lists its task, also after a reload.
    await page.reload();
    await expectShown(page, [BLOCK]);
    const form = await openEvent(page, "Write report");
    await expect(form.getByRole("button", { name: "Mark Write report complete" })).toBeVisible();

    await form.getByRole("button", { name: "Delete event" }).click();
    await page.getByRole("dialog", { name: "Delete event?" }).getByRole("button", { name: "Delete" }).click();
    await expectShown(page, []);
    await expectSaved([]);
    expect(await linkedEvents()).toEqual([null]);
    await task.click();
    await expect(blockTime).toBeVisible();
});

test("a time block that can't be linked stays as a plain event", async ({ open, appErrors }) => {
    await api.createTask({ title: "Write report" });
    const page = await open();
    const task = row(page, "Write report");

    await injectFault({ kind: "error", table: "tasks" });
    await task.click();
    await task.getByRole("button", { name: "+ Block time" }).click();
    await page.getByRole("dialog", { name: "New event" }).getByRole("button", { name: "Save" }).click();

    await expectNotice(page, appErrors, "Couldn't link the time block to the task", "Internal server error");
    await expectShown(page, [BLOCK]);
    await expectSaved([SAVED_BLOCK]);
    await expect(task.getByRole("button", { name: "+ Block time" })).toBeVisible();
    expect(await linkedEvents()).toEqual([null]);
});

/** Per task, the title of the event it's linked to. */
async function linkedEvents(): Promise<(string | null)[]> {
    const events = await api.listEvents({ start: weekDay(0).toISOString(), end: weekDay(7).toISOString() });
    const titles = new Map(events.map((e) => [e.id, e.title]));
    return (await api.listTasks()).map((t) => t.event_id && (titles.get(t.event_id) ?? "an event that isn't there"));
}
