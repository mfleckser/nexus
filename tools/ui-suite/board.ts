import { expect, type Page } from "@playwright/test";
import { api } from "./backend.ts";

/** Cards by "<feature>/<status>" cell, top to bottom; empty cells are left out. */
type Board = Record<string, string[]>;

/** Waits until the board has exactly these cards, on screen and in the backend. */
export async function expectBoard(page: Page, projectId: string, expected: Board) {
    await expectShownBoard(page, expected);
    await expectSavedBoard(projectId, expected);
}

export async function expectShownBoard(page: Page, expected: Board) {
    await expect.poll(() => shownBoard(page), { message: "cards on the board" }).toEqual(expected);
}

export async function expectSavedBoard(projectId: string, expected: Board) {
    await expect.poll(() => savedBoard(projectId), { message: "the project's tasks in the backend" }).toEqual(expected);
}

const shownBoard = (page: Page): Promise<Board> =>
    page.locator(".kb-grid").evaluate((grid) => {
        const board: Board = {};
        for (const label of grid.querySelectorAll<HTMLElement>(".kb-feature-label")) {
            const name = label.querySelector(".kb-feature-name")?.textContent;
            for (const cell of grid.querySelectorAll<HTMLElement>(`.kb-cell[data-row="${label.dataset.row}"]`)) {
                const cards = [...cell.querySelectorAll(":scope > .task-card .task-card-title")];
                if (cards.length) board[`${name}/${cell.dataset.status}`] = cards.map((card) => card.textContent!);
            }
        }
        return board;
    });

async function savedBoard(projectId: string): Promise<Board> {
    const features = new Map((await api.listFeatures(projectId)).map((f) => [f.id, f.name]));
    const board: Board = {};
    for (const task of await api.listTasks({ project_id: projectId })) {
        const feature = task.feature_id ? features.get(task.feature_id) : "General";
        (board[`${feature}/${task.status}`] ??= []).push(task.title);
    }
    return board;
}

export const featureNames = async (projectId: string) => (await api.listFeatures(projectId)).map((f) => f.name);

/** A project with a "Launch" feature, "Write copy" in it and "Book venue" in General. */
export async function seedProject() {
    const project = await api.createProject({ title: "Side project", description: "" });
    const feature = await api.createFeature(project.id, { name: "Launch" });
    await api.createTask({ title: "Write copy", project_id: project.id, feature_id: feature.id });
    await api.createTask({ title: "Book venue", project_id: project.id });
    return { projectId: project.id, featureId: feature.id };
}

export async function openProject(page: Page) {
    await page.locator('.sidebar a[href="#/projects"]').click();
    await page.getByRole("link", { name: "Side project" }).click();
    await expect(page.getByRole("heading", { name: "Side project" })).toBeVisible();
}

export const card = (page: Page, title: string) => page.locator(".kb-cell > .task-card").filter({ hasText: title });
export const cell = (page: Page, row: string, status: string) =>
    page.locator(`.kb-cell[data-row="${row}"][data-status="${status}"]`);
export const featureLabel = (page: Page, name: string) => page.locator(".kb-feature-label").filter({ hasText: name });
