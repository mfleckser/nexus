import type { Page } from "@playwright/test";
import { api } from "../backend.ts";
import { seedEvent } from "../calendar.ts";
import { NOON, TIMEZONE, TODAY, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

/** What the month view shows on each day that has something, top to bottom. */
type Month = Record<string, string[]>;

const dayKey = (column: number) => weekDay(column).toDateString(); // "Wed Dec 23 2026"

async function openMonth(page: Page) {
    await page.getByLabel("View", { exact: true }).selectOption("Month");
}

const shownMonth = (page: Page): Promise<Month> =>
    page.locator(".month-grid").evaluate((grid) => {
        const month: Month = {};
        for (const week of grid.querySelectorAll(".month-week")) {
            const days = [...week.querySelectorAll(".month-day-cell .date-num")].map((button) =>
                button.getAttribute("aria-label")!.replace("Open ", ""),
            );
            const { left, width } = week.getBoundingClientRect();
            const column = (x: number) => Math.round(((x - left) / width) * 7);
            const items = [...week.querySelectorAll<HTMLElement>(".all-day-chip, .month-item, .month-more")]
                .map((el) => ({ el, box: el.getBoundingClientRect() }))
                .sort((a, b) => a.box.top - b.box.top);
            for (const { el, box } of items) {
                const parts = [...el.querySelectorAll(".all-day-chip-time, .month-item-time, [class$=-title]")];
                const text = parts.map((part) => part.textContent).join(" ") || el.textContent!;
                // A bar is on every day it covers.
                for (const day of days.slice(column(box.left), column(box.right))) (month[day] ??= []).push(text);
            }
        }
        return month;
    });

async function expectMonth(page: Page, expected: Month) {
    await expect.poll(() => shownMonth(page), { message: "items in the month view" }).toEqual(expected);
}

test("all-day and multi-day events are bars across their days", async ({ open }) => {
    // Friday to Monday, into the next week. When this week is the month's last, from last week into this one.
    const nextWeekShown = weekDay(7).getMonth() === NOON.getMonth();
    const friday = nextWeekShown ? 5 : -2;
    await seedEvent("Trip", friday, "14:00", "15:00");
    const [trip] = await api.listEvents({
        start: weekDay(friday).toISOString(),
        end: weekDay(friday + 1).toISOString(),
    });
    await api.updateEvent(trip.id, { end_at: weekDay(friday + 3, "11:00").toISOString() });
    await api.createEvent({
        title: "Conference",
        start_at: weekDay(2).toISOString(),
        end_at: weekDay(5).toISOString(),
        all_day: true,
        timezone: TIMEZONE,
    });
    await seedEvent("Lunch", 3, "12:00", "13:00");
    await seedEvent("Standup", 3, "09:30", "10:00");
    await api.createTask({ title: "Pay rent", due_at: weekDay(3, "11:00").toISOString() });
    const page = await open();
    await openMonth(page);

    await expectMonth(page, {
        [dayKey(2)]: ["Conference"],
        [dayKey(3)]: ["Conference", "9:30 AM Standup", "11:00 AM Pay rent", "12:00 PM Lunch"],
        [dayKey(4)]: ["Conference"],
        [dayKey(friday)]: ["2:00 PM Trip"],
        [dayKey(friday + 1)]: ["2:00 PM Trip"],
        [dayKey(friday + 2)]: ["Trip"], // the bar goes on in the next row, without the time
        [dayKey(friday + 3)]: ["Trip"],
    });
});

test("a day with too many events shows the rest as +N more", async ({ open }) => {
    // More than fit a day's cell on any screen.
    const titles = Array.from({ length: 40 }, (_, i) => `Call ${i + 1}`);
    for (const [i, title] of titles.entries()) {
        const start = weekDay(TODAY, "09:00").getTime() + i * 10 * 60_000;
        await api.createEvent({
            title,
            start_at: new Date(start).toISOString(),
            end_at: new Date(start + 30 * 60_000).toISOString(),
            timezone: TIMEZONE,
        });
    }
    const page = await open();
    await openMonth(page);

    const more = page.getByRole("button", { name: /^\+\d+ more$/ });
    await expect(more).toBeVisible();
    const day = page.locator(".month-event .month-item-title");
    const count = await day.count();
    expect(count).toBeGreaterThan(0);
    await expect(day).toHaveText(titles.slice(0, count));
    await expect(more).toHaveText(`+${titles.length - count} more`);
    // It's the last thing in the cell, and inside it.
    const cell = (await page.locator(".today-cell").boundingBox())!;
    const { x, y, height } = (await more.boundingBox())!;
    expect(x).toBeGreaterThanOrEqual(cell.x);
    expect(y + height).toBeLessThanOrEqual(cell.y + cell.height);

    // It opens the day, with all of them.
    await more.click();
    await expect(page.locator(".day-header")).toHaveCount(1);
    await expect(page.locator(".event-chip-title-text")).toHaveText(titles);
});
