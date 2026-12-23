import { expect, type Locator, type Page } from "@playwright/test";
import { api } from "./backend.ts";
import { TIMEZONE, weekDay } from "./dates.ts";

/** An event as the week view should show it. */
export interface Shown {
    title: string;
    /** Column of its (first) day, 0 (Sunday) to 6. */
    day: number;
    /** "10:00 AM – 11:00 AM", or the number of days of an all-day event. */
    time: string | number;
}

/** Waits until the week view shows exactly these events, by day and then time. */
export async function expectShown(page: Page, expected: Shown[]) {
    await expect.poll(() => shownEvents(page), { message: "events on the calendar" }).toEqual(expected);
}

function shownEvents(page: Page): Promise<Shown[]> {
    return page.locator("#week-container").evaluate((week) => {
        // Chips carry no date, so take the day from where they are, as the eye does.
        const read = (rowSelector: string, chip: string, title: string) => {
            const row = week.querySelector(rowSelector)!.getBoundingClientRect();
            return [...week.querySelectorAll<HTMLElement>(`${rowSelector} ${chip}`)].map((el) => {
                const { left, top, width } = el.getBoundingClientRect();
                const columns = ((left - row.left) / row.width) * 7;
                return {
                    title: el.querySelector(title)!.textContent!,
                    day: Math.floor(columns + 0.01),
                    top,
                    days: Math.round((width / row.width) * 7),
                    time: el.querySelector(".event-chip-time")?.textContent,
                };
            });
        };
        const chips = [
            ...read(".all-day-bars", ".all-day-chip:not(.all-day-chip-draft)", ".all-day-chip-title"),
            ...read(".events-overlay", ".event-chip:not(.event-chip-draft)", ".event-chip-title-text"),
        ];
        return chips
            .sort((a, b) => a.day - b.day || a.top - b.top)
            .map(({ title, day, days, time }) => ({ title, day, time: time ?? days }));
    });
}

/** Creates an event in the backend; with `rrule`, a series starting there. */
export async function seedEvent(title: string, day: number, start: string, end: string, rrule?: string) {
    return api.createEvent({
        title,
        start_at: weekDay(day, start).toISOString(),
        end_at: weekDay(day, end).toISOString(),
        timezone: TIMEZONE,
        rrule,
    });
}

/** Clicks the time grid at `hour` (0 to 23) and returns the new-event form. */
export async function clickSlot(page: Page, day: number, hour: number): Promise<Locator> {
    await page
        .locator(".hour-block")
        .nth(hour * 7 + day)
        .click({ position: { x: 20, y: 5 } });
    return page.getByRole("dialog", { name: "New event" });
}

/** An event on the calendar: the `nth` (from 0) shown with this title, for a series. */
const chip = (page: Page, title: string, nth = 0) =>
    page.locator(".event-chip, .all-day-chip").filter({ hasText: title }).nth(nth);

/** Opens an event's edit form; see `chip` for `nth`. */
export async function openEvent(page: Page, title: string, nth = 0): Promise<Locator> {
    await chip(page, title, nth).click();
    return page.getByRole("dialog", { name: "Edit event" });
}

interface Drag {
    /** Which of the events with this title, see `chip`. */
    nth?: number;
    /** Columns to the right. */
    days?: number;
    /** Down the time grid. */
    minutes?: number;
}

/** Drags an event with the mouse, by its middle. */
export async function dragEvent(page: Page, title: string, { nth, ...by }: Drag) {
    await dragBy(page, chip(page, title, nth), by);
}

/** Drags the bottom edge of an event on the time grid. */
export async function resizeEvent(page: Page, title: string, { nth, minutes }: Omit<Drag, "days">) {
    await dragBy(page, chip(page, title, nth).locator(".event-chip-duration-adjuster"), { minutes });
}

async function dragBy(page: Page, handle: Locator, { days = 0, minutes = 0 }: Omit<Drag, "nth">) {
    const grid = (await page.locator(".events-overlay").boundingBox())!;
    await handle.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await handle.boundingBox())!;
    const from = { x: x + width / 2, y: y + height / 2 };
    const to = { x: from.x + (days * grid.width) / 7, y: from.y + (minutes * grid.height) / (24 * 60) };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
}

/** Answers the question which events of a series to change. */
export async function pickScope(page: Page, scope: string) {
    const prompt = page.getByRole("dialog", { name: "Edit recurring event" });
    await prompt.getByLabel(scope, { exact: true }).check();
    await prompt.getByRole("button", { name: "OK" }).click();
}

/** An event as saved, with times as ISO strings. */
export interface Saved {
    title: string;
    start: string;
    end: string;
}

/** What `savedEvents` returns for an event on `day` from `start` to `end` ("10:00"). */
export const saved = (title: string, day: number, start: string, end: string): Saved => ({
    title,
    start: weekDay(day, start).toISOString(),
    end: weekDay(day, end).toISOString(),
});

/** Every event the backend has from two weeks before the shown week to four after. */
export async function savedEvents(): Promise<Saved[]> {
    const rows = await api.listEvents({ start: weekDay(-14).toISOString(), end: weekDay(35).toISOString() });
    return rows
        .map(({ title, start_at, end_at }) => ({
            title,
            start: new Date(start_at).toISOString(),
            end: new Date(end_at).toISOString(),
        }))
        .sort((a, b) => a.start.localeCompare(b.start));
}

/** Waits until the backend has exactly these events, by start. */
export async function expectSaved(expected: Saved[]) {
    await expect.poll(savedEvents, { message: "events in the backend" }).toEqual(expected);
}
