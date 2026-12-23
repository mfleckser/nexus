import { expect, type Page } from "@playwright/test";
import { api } from "../backend.ts";
import { fromToday, TIMEZONE } from "../dates.ts";

/** Seeds a task due on the day `days` after today. */
export const seedTask = (title: string, days: number, time: string) =>
    api.createTask({ title, due_at: fromToday(days, time).toISOString() });

/** Seeds an event on the day `days` after today. */
export const seedEvent = (title: string, days: number, start: string, end: string) =>
    api.createEvent({
        title,
        start_at: fromToday(days, start).toISOString(),
        end_at: fromToday(days, end).toISOString(),
        timezone: TIMEZONE,
    });

/** A task's round check button. Its name says what a tap does: "Complete …" or "Reopen …". */
export const check = (page: Page, title: string) => page.getByRole("checkbox", { name: title });
export const quickAdd = (page: Page) => page.getByRole("button", { name: "Quick add" });
export const banner = (page: Page) => page.getByRole("alert").filter({ hasText: "Offline" });
export const toast = (page: Page) => page.locator(".agenda-toast");

/**
 * Waits until the agenda shows exactly these sections and rows, top to bottom. Rows read
 * "[ ] Pay rent | Due 3:00 PM" (a task, "[x]" when checked off) or "Lunch | All day" (an event).
 */
export async function expectAgenda(page: Page, expected: Record<string, string[]>) {
    const shown = () =>
        page.locator(".agenda-screen section").evaluateAll((sections) => {
            const text = (el: Element, selector: string) => el.querySelector(selector)?.textContent;
            return sections.map((section) => [
                [text(section, ".agenda-section-title"), text(section, ".agenda-section-count")]
                    .filter(Boolean)
                    .join(" "),
                [...section.querySelectorAll(".agenda-row")].map((row) => {
                    const box = row.querySelector("[role=checkbox]");
                    const mark = box ? (box.getAttribute("aria-checked") === "true" ? "[x] " : "[ ] ") : "";
                    return (
                        mark +
                        [text(row, ".agenda-row-title"), text(row, ".agenda-row-meta")].filter(Boolean).join(" | ")
                    );
                }),
            ]);
        });
    await expect.poll(shown, { message: "agenda on the phone" }).toEqual(Object.entries(expected));
}

/** Drags the agenda down from its top, far enough to refresh. */
export async function pullDown(page: Page) {
    const agenda = page.locator(".pull-scroller");
    const touch = (clientY: number) => ({ touches: [{ identifier: 0, clientX: 200, clientY }] });
    await agenda.dispatchEvent("touchstart", touch(150));
    await agenda.dispatchEvent("touchmove", touch(300));
    await agenda.dispatchEvent("touchend", { touches: [] });
}
