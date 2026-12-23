import type { Page } from "@playwright/test";
import { api } from "../backend.ts";
import { clickSlot, expectSaved, expectShown, openEvent, saved, seedEvent } from "../calendar.ts";
import { weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

// Each edit starts from the same series: 10:00 every day for ten days from this week's
// Monday, so into next week. It's made from Wednesday's occurrence.
const DAYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const WEDNESDAY = 3;
const seedSeries = () => seedEvent("Standup", DAYS[0], "10:00", "11:00", "FREQ=DAILY;COUNT=10");

const SCOPES = [
    { scope: "This event", affected: (day: number) => day === WEDNESDAY },
    { scope: "This and following events", affected: (day: number) => day >= WEDNESDAY },
    { scope: "All events in this series", affected: () => true },
];

async function openWednesday(page: Page) {
    await expectShown(page, shownSeries(DAYS));
    return openEvent(page, "Standup", DAYS.indexOf(WEDNESDAY));
}

const shownSeries = (days: number[], changed: (day: number) => boolean = () => false) =>
    days
        .filter((day) => day <= 6)
        .map((day) =>
            changed(day)
                ? { title: "Planning", day, time: "2:00 PM – 3:00 PM" }
                : { title: "Standup", day, time: "10:00 AM – 11:00 AM" },
        );

const savedSeries = (days: number[], changed: (day: number) => boolean = () => false) =>
    days.map((day) =>
        changed(day) ? saved("Planning", day, "14:00", "15:00") : saved("Standup", day, "10:00", "11:00"),
    );

test("create a repeating event", async ({ open }) => {
    const page = await open();
    const form = await clickSlot(page, 1, 9);
    await form.getByLabel("Title").fill("Gym");
    await form.getByLabel("Repeat", { exact: true }).selectOption("custom");
    await form.getByRole("button", { name: "We", exact: true }).click(); // Monday is on already
    await form.getByRole("button", { name: "After" }).click();
    await form.getByLabel("Occurrence count").fill("5");
    await form.getByRole("button", { name: "Save" }).click();

    const shown = [1, 3].map((day) => ({ title: "Gym", day, time: "9:00 AM – 10:00 AM" }));
    await expectShown(page, shown);
    await expectSaved([1, 3, 8, 10, 15].map((day) => saved("Gym", day, "9:00", "10:00")));
    const rows = await api.listEvents({ start: weekDay(0).toISOString(), end: weekDay(7).toISOString() });
    expect(new Set(rows.map((row) => row.recurring_event_id)).size).toBe(1); // one series, not five events

    await page.reload();
    await expectShown(page, shown);
});

for (const { scope, affected } of SCOPES) {
    test(`edit a repeating event: ${scope}`, async ({ open }) => {
        await seedSeries();
        const page = await open();
        const form = await openWednesday(page);
        await form.getByLabel("Title").fill("Planning");
        await form.getByLabel("Start time").fill("14:00");
        await form.getByRole("button", { name: "Save" }).click();
        const prompt = page.getByRole("dialog", { name: "Edit recurring event" });
        await prompt.getByLabel(scope, { exact: true }).check();
        await prompt.getByRole("button", { name: "OK" }).click();

        await expectShown(page, shownSeries(DAYS, affected));
        await expectSaved(savedSeries(DAYS, affected));

        await page.reload();
        await expectShown(page, shownSeries(DAYS, affected));
    });

    test(`delete a repeating event: ${scope}`, async ({ open }) => {
        await seedSeries();
        const page = await open();
        const form = await openWednesday(page);
        await form.getByRole("button", { name: "Delete event" }).click();
        const prompt = page.getByRole("dialog", { name: "Delete recurring event" });
        await prompt.getByLabel(scope, { exact: true }).check();
        await prompt.getByRole("button", { name: "Delete" }).click();

        const left = DAYS.filter((day) => !affected(day));
        await expectShown(page, shownSeries(left));
        await expectSaved(savedSeries(left));

        await page.reload();
        await expectShown(page, shownSeries(left));
    });
}
