import { api } from "../backend.ts";
import { clickSlot, expectSaved, expectShown, openEvent, saved, seedEvent } from "../calendar.ts";
import { dateInput, TIMEZONE, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

test("create an event from the time grid", async ({ open }) => {
    const page = await open();
    const form = await clickSlot(page, 3, 10);
    await form.getByLabel("Title").fill("Dentist");
    await form.getByLabel("Description").fill("Bring the forms");
    await form.getByRole("button", { name: "work" }).click();
    await form.getByRole("button", { name: "1h30" }).click();
    await form.getByRole("button", { name: "Save" }).click();

    const shown = [{ title: "Dentist", day: 3, time: "10:00 AM – 11:30 AM" }];
    await expectShown(page, shown);
    await expectSaved([saved("Dentist", 3, "10:00", "11:30")]);
    const [row] = await api.listEvents({ start: weekDay(3).toISOString(), end: weekDay(4).toISOString() });
    expect(row).toMatchObject({
        description: "Bring the forms",
        category: "work",
        timezone: TIMEZONE,
        rrule: null,
        created_via: "desktop",
    });

    await page.reload();
    await expectShown(page, shown);
});

test("create an all-day event over several days", async ({ open }) => {
    const page = await open();
    await page.locator(".all-day-cell").nth(2).click();
    const form = page.getByRole("dialog", { name: "New event" });
    await form.getByLabel("Title").fill("Conference");
    await form.getByLabel("End", { exact: true }).fill(dateInput(weekDay(4)));
    await form.getByRole("button", { name: "Save" }).click();

    const shown = [{ title: "Conference", day: 2, time: 3 }];
    await expectShown(page, shown);
    // Midnight to midnight, the end exclusive.
    await expectSaved([{ title: "Conference", start: weekDay(2).toISOString(), end: weekDay(5).toISOString() }]);

    await page.reload();
    await expectShown(page, shown);
});

test("edit an event's title, day and time", async ({ open }) => {
    await seedEvent("Lunch", 2, "12:00", "13:00");
    await seedEvent("Review", 2, "15:00", "16:00");
    const page = await open();

    const form = await openEvent(page, "Lunch");
    await form.getByLabel("Title").fill("Late lunch");
    await form.getByLabel("Start", { exact: true }).fill(dateInput(weekDay(4)));
    await form.getByLabel("Start time").fill("13:30");
    await form.getByRole("button", { name: "Save" }).click();

    const shown = [
        { title: "Review", day: 2, time: "3:00 PM – 4:00 PM" },
        { title: "Late lunch", day: 4, time: "1:30 PM – 2:30 PM" }, // keeps its length
    ];
    await expectShown(page, shown);
    await expectSaved([saved("Review", 2, "15:00", "16:00"), saved("Late lunch", 4, "13:30", "14:30")]);

    await page.reload();
    await expectShown(page, shown);
});

test("delete an event", async ({ open }) => {
    await seedEvent("Lunch", 2, "12:00", "13:00");
    await seedEvent("Review", 2, "15:00", "16:00");
    const page = await open();

    const form = await openEvent(page, "Lunch");
    await form.getByRole("button", { name: "Delete event" }).click();
    await page.getByRole("dialog", { name: "Delete event?" }).getByRole("button", { name: "Delete" }).click();

    const shown = [{ title: "Review", day: 2, time: "3:00 PM – 4:00 PM" }];
    await expectShown(page, shown);
    await expectSaved([saved("Review", 2, "15:00", "16:00")]);

    await page.reload();
    await expectShown(page, shown);
});
