import { expect, type Locator, type Page } from "@playwright/test";
import { api } from "./backend.ts";

/** A task in the list beside the calendar. */
export const row = (page: Page, title: string) => page.locator(".task-row").filter({ hasText: title });
/** A task's due-date pin on the calendar. */
export const pin = (page: Page, title: string) => page.locator(".task-pin").filter({ hasText: title });

/** The round check button of a list row or pin. */
export const check = (item: Locator, name: "Mark complete" | "Mark incomplete") =>
    item.getByRole("button", { name, exact: true });

/** Waits until a section of the task list, open on screen, has exactly these tasks. */
export async function expectGroup(page: Page, name: string, titles: string[]) {
    const group = page.locator(".task-group").filter({ has: page.getByRole("button", { name }) });
    await expect(group.locator(".task-label")).toHaveText(titles);
}

/** Waits until the week view shows exactly these due-date pins. */
export async function expectPins(page: Page, expected: { title: string; day: number; time: string }[]) {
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
export async function expectSavedTasks(expected: { title: string; status: string; due: Date | null }[]) {
    const tasks = async () =>
        (await api.listTasks()).map((t) => ({ title: t.title, status: t.status, due: t.due_at && new Date(t.due_at) }));
    await expect.poll(tasks, { message: "tasks in the backend" }).toEqual(expected);
}
