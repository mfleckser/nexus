import { api } from "../backend.ts";
import { fromToday, TIMEZONE } from "../dates.ts";
import { expectSavedTasks } from "../tasks.ts";
import { check, expectAgenda, pullDown, quickAdd, seedEvent, seedTask } from "./agenda.ts";
import { expect, test } from "./fixtures.ts";

/** Waits until the backend has exactly these events in the days around today. */
async function expectSavedEvents(expected: { title: string; start: Date; end: Date; all_day: boolean }[]) {
    const window = { start: fromToday(-7).toISOString(), end: fromToday(14).toISOString() };
    const events = async () =>
        (await api.listEvents(window)).map(({ title, start_at, end_at, all_day }) => ({
            title,
            start: new Date(start_at),
            end: new Date(end_at),
            all_day,
        }));
    await expect.poll(events, { message: "events in the backend" }).toEqual(expected);
}

test("the agenda shows events and tasks by day", async ({ page }) => {
    await seedEvent("Standup", 0, "10:00", "10:30");
    await seedEvent("Dentist", 2, "14:00", "15:00");
    await seedEvent("Last week", -7, "14:00", "15:00");
    const midnight = (days: number) => fromToday(days).toISOString();
    const holiday = { title: "Holiday", all_day: true, timezone: TIMEZONE };
    await api.createEvent({ ...holiday, start_at: midnight(0), end_at: midnight(1) });
    await seedTask("File taxes", -3, "15:00");
    await seedTask("Pay rent", 0, "15:00");
    await seedTask("Call mom", 0, "09:00");
    await seedTask("Water plants", 1, "09:00");
    await seedTask("Renew passport", 30, "09:00");
    await api.createTask({ title: "Read a book" });
    const blocked = await seedTask("Fix the sink", 0, "16:00");
    await api.updateTask(blocked.id, { status: "blocked" });
    const cancelled = await seedTask("Cancelled", 0, "16:00");
    await api.updateTask(cancelled.id, { status: "cancelled" });
    const project = await api.createProject({ title: "Side project", type: "coding" });
    await api.updateProject(project.id, { show_tasks_in_main_view: false });
    await api.createTask({ title: "Hidden", due_at: midnight(0), project_id: project.id });

    await page.goto("/");
    const day = (days: number) =>
        fromToday(days).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    await expect(page.locator(".agenda-date")).toHaveText(day(0));
    const agenda = {
        "Overdue 1": [`[ ] File taxes | Due ${day(-3)}, 3:00 PM`],
        Today: [
            "Holiday | All day",
            "[ ] Call mom | Due 9:00 AM",
            "Standup | 10:00 AM – 10:30 AM",
            "[ ] Pay rent | Due 3:00 PM",
            "[ ] Fix the sink | Due 4:00 PMBlocked",
        ],
        Tomorrow: ["[ ] Water plants | Due 9:00 AM"],
        [fromToday(2).toLocaleDateString("en-US", { weekday: "long" })]: ["Dentist | 2:00 PM – 3:00 PM"],
    };
    await expectAgenda(page, { ...agenda, "▸ Later 1": [], "▸ No due date 1": [] });

    await page.getByRole("button", { name: "Later, 1 tasks" }).tap();
    await page.getByRole("button", { name: "No due date, 1 tasks" }).tap();
    await expectAgenda(page, {
        ...agenda,
        "▾ Later 1": [`[ ] Renew passport | Due ${day(30)}, 9:00 AM`],
        "▾ No due date 1": ["[ ] Read a book"],
    });
});

test("check a task off and reopen it", async ({ page }) => {
    await seedTask("Pay rent", 0, "15:00");
    await seedTask("Call mom", 0, "16:00");
    await page.goto("/");
    const due = fromToday(0, "15:00");
    const callMom = { title: "Call mom", status: "todo", due: fromToday(0, "16:00") };

    await check(page, "Complete Pay rent").tap();
    const done = { Today: ["[x] Pay rent | Due 3:00 PM", "[ ] Call mom | Due 4:00 PM"] };
    await expectAgenda(page, done);
    await expectSavedTasks([{ title: "Pay rent", status: "complete", due }, callMom]);
    await page.reload();
    await expectAgenda(page, done);

    await check(page, "Reopen Pay rent").tap();
    const open = { Today: ["[ ] Pay rent | Due 3:00 PM", "[ ] Call mom | Due 4:00 PM"] };
    await expectAgenda(page, open);
    await expectSavedTasks([{ title: "Pay rent", status: "todo", due }, callMom]);
    await page.reload();
    await expectAgenda(page, open);
});

test("quick add a task", async ({ page }) => {
    await page.goto("/");
    await expectAgenda(page, { Today: [] });

    await quickAdd(page).tap();
    const sheet = page.getByRole("dialog", { name: "Quick add" });
    await expect(sheet.getByRole("button", { name: "Add" })).toBeDisabled(); // no title yet
    await sheet.getByLabel("Task title").fill("Pay rent");
    await sheet.getByRole("button", { name: "Later" }).first().tap(); // tomorrow
    await sheet.getByRole("button", { name: "Later" }).last().tap(); // 15 minutes after 11:30 PM
    await sheet.getByRole("button", { name: "Add" }).tap();

    await expect(sheet).toBeHidden();
    const agenda = { Today: [], Tomorrow: ["[ ] Pay rent | Due 11:45 PM"] };
    await expectAgenda(page, agenda);
    await expectSavedTasks([{ title: "Pay rent", status: "todo", due: fromToday(1, "23:45") }]);
    expect((await api.listTasks()).map((task) => task.created_via)).toEqual(["mobile"]);
    await page.reload();
    await expectAgenda(page, agenda);
});

test("quick add events", async ({ page }) => {
    await page.goto("/");
    const sheet = page.getByRole("dialog", { name: "Quick add" });

    await quickAdd(page).tap();
    await sheet.getByRole("tab", { name: "Event" }).tap();
    await sheet.getByLabel("Event title").fill("Lunch");
    await sheet.getByRole("radio", { name: "1.5h" }).tap();
    await sheet.getByRole("button", { name: "Add" }).tap();
    await expect(sheet).toBeHidden();

    await quickAdd(page).tap();
    await sheet.getByRole("tab", { name: "Event" }).tap();
    await sheet.getByLabel("Event title").fill("Holiday");
    await sheet.getByRole("switch", { name: "All day" }).tap();
    await sheet.getByRole("button", { name: "Add" }).tap();
    await expect(sheet).toBeHidden();

    const agenda = { Today: ["Holiday | All day", "Lunch | 1:00 PM – 2:30 PM"] };
    await expectAgenda(page, agenda);
    await expectSavedEvents([
        { title: "Holiday", start: fromToday(0), end: fromToday(1), all_day: true },
        { title: "Lunch", start: fromToday(0, "13:00"), end: fromToday(0, "14:30"), all_day: false },
    ]);
    await page.reload();
    await expectAgenda(page, agenda);
});

test("pull the agenda down to refresh it", async ({ page }) => {
    await page.goto("/");
    await expectAgenda(page, { Today: [] });
    await seedTask("Pay rent", 0, "15:00");
    await pullDown(page);
    await expectAgenda(page, { Today: ["[ ] Pay rent | Due 3:00 PM"] });
});
