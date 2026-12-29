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

/** Opens an event's edit form: the `nth` (from 0) shown with this title, for a series. */
export async function openEvent(page: Page, title: string, nth = 0): Promise<Locator> {
    await page.locator(".event-chip, .all-day-chip").filter({ hasText: title }).nth(nth).click();
    return page.getByRole("dialog", { name: "Edit event" });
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
