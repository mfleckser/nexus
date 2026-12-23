import type { Page } from "@playwright/test";
import { api } from "../backend.ts";
import { expect, test } from "../fixtures.ts";

/** Cards by "<feature>/<status>" cell, top to bottom; empty cells are left out. */
type Board = Record<string, string[]>;

/** Waits until the board has exactly these cards, on screen and in the backend. */
async function expectBoard(page: Page, projectId: string, expected: Board) {
    await expect.poll(() => shownBoard(page), { message: "cards on the board" }).toEqual(expected);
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

const featureNames = async (projectId: string) => (await api.listFeatures(projectId)).map((f) => f.name);

/** A project with a "Launch" feature, "Write copy" in it and "Book venue" in General. */
async function seedProject() {
    const project = await api.createProject({ title: "Side project", description: "" });
    const feature = await api.createFeature(project.id, { name: "Launch" });
    await api.createTask({ title: "Write copy", project_id: project.id, feature_id: feature.id });
    await api.createTask({ title: "Book venue", project_id: project.id });
    return { projectId: project.id, featureId: feature.id };
}

async function openProject(page: Page) {
    await page.locator('.sidebar a[href="#/projects"]').click();
    await page.getByRole("link", { name: "Side project" }).click();
    await expect(page.getByRole("heading", { name: "Side project" })).toBeVisible();
}

const card = (page: Page, title: string) => page.locator(".kb-cell > .task-card").filter({ hasText: title });
const cell = (page: Page, row: string, status: string) =>
    page.locator(`.kb-cell[data-row="${row}"][data-status="${status}"]`);
const featureLabel = (page: Page, name: string) => page.locator(".kb-feature-label").filter({ hasText: name });

test("create a project and open its board", async ({ open }) => {
    const page = await open();
    await page.locator('.sidebar a[href="#/projects"]').click();
    await page.getByRole("button", { name: "New Project" }).click();
    const form = page.getByRole("dialog", { name: "New Project" });
    await form.getByLabel("Title").fill("Side project");
    await form.getByLabel("Description").fill("Something small");
    await form.getByRole("button", { name: "learning" }).click();
    await form.getByRole("button", { name: "Create" }).click();

    await page.getByRole("link", { name: "Side project" }).click();
    await expect(page.locator(".kb-feature-name")).toHaveText(["General"]);
    const projects = await api.listProjects();
    expect(projects).toHaveLength(1);
    expect(await api.getProject(projects[0].id)).toMatchObject({
        title: "Side project",
        description: "Something small",
        type: "learning",
        created_via: "desktop",
    });

    await page.reload();
    await expect(page.getByRole("heading", { name: "Side project" })).toBeVisible();
    await expect(page.getByText("Something small")).toBeVisible();
});

test("add, edit and delete tasks on the board", async ({ open }) => {
    const { projectId } = await seedProject();
    const page = await open();
    await openProject(page);

    await featureLabel(page, "Launch").getByRole("button", { name: "+ Add task" }).click();
    await page.getByPlaceholder("Task title").fill("Pick a date");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expectBoard(page, projectId, {
        "General/todo": ["Book venue"],
        "Launch/todo": ["Write copy", "Pick a date"],
    });

    await card(page, "Pick a date").click();
    await page.getByRole("dialog", { name: "Pick a date" }).getByRole("button", { name: "Edit" }).click();
    await page.getByPlaceholder("Task title").fill("Pick a weekend");
    await page.getByPlaceholder("Description").fill("Not in August");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(card(page, "Pick a weekend")).toContainText("Not in August");
    await expectBoard(page, projectId, {
        "General/todo": ["Book venue"],
        "Launch/todo": ["Write copy", "Pick a weekend"],
    });

    await card(page, "Write copy").hover();
    await card(page, "Write copy").getByRole("button", { name: "Task actions" }).click();
    await card(page, "Write copy").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("dialog", { name: "Delete task?" }).getByRole("button", { name: "Delete" }).click();
    const board = { "General/todo": ["Book venue"], "Launch/todo": ["Pick a weekend"] };
    await expectBoard(page, projectId, board);

    await page.reload();
    await expectBoard(page, projectId, board);
    await expect(card(page, "Pick a weekend")).toContainText("Not in August");
});

test("drag tasks between statuses and features", async ({ open }) => {
    const { projectId, featureId } = await seedProject();
    const page = await open();
    await openProject(page);

    await card(page, "Write copy").dragTo(cell(page, featureId, "active"));
    await expectBoard(page, projectId, { "General/todo": ["Book venue"], "Launch/active": ["Write copy"] });

    await card(page, "Book venue").dragTo(cell(page, featureId, "blocked"));
    await expectBoard(page, projectId, { "Launch/active": ["Write copy"], "Launch/blocked": ["Book venue"] });

    await card(page, "Write copy").dragTo(cell(page, "general", "complete"));
    const board = { "Launch/blocked": ["Book venue"], "General/complete": ["Write copy"] };
    await expectBoard(page, projectId, board);

    await page.reload();
    await expectBoard(page, projectId, board);
});

test("add, rename and delete features", async ({ open }) => {
    const { projectId } = await seedProject();
    const page = await open();
    await openProject(page);
    const names = page.locator(".kb-feature-name");

    await page.getByRole("button", { name: "+ Add feature" }).click();
    await page.getByPlaceholder("Feature name").fill("Hiring");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(names).toHaveText(["General", "Launch", "Hiring"]);
    await expect.poll(() => featureNames(projectId)).toEqual(["Launch", "Hiring"]);

    await featureLabel(page, "Hiring").hover();
    await featureLabel(page, "Hiring").getByRole("button", { name: "Feature actions" }).click();
    await featureLabel(page, "Hiring").getByRole("button", { name: "Edit" }).click();
    await page.locator(".kb-feature-edit-form input").fill("Team");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(names).toHaveText(["General", "Launch", "Team"]);
    await expect.poll(() => featureNames(projectId)).toEqual(["Launch", "Team"]);

    // A deleted feature's tasks move to General.
    await featureLabel(page, "Launch").hover();
    await featureLabel(page, "Launch").getByRole("button", { name: "Feature actions" }).click();
    await featureLabel(page, "Launch").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("dialog", { name: "Delete feature?" }).getByRole("button", { name: "Delete" }).click();
    await expect(names).toHaveText(["General", "Team"]);
    await expect.poll(() => featureNames(projectId)).toEqual(["Team"]);
    await expectBoard(page, projectId, { "General/todo": ["Write copy", "Book venue"] });

    await page.reload();
    await expect(names).toHaveText(["General", "Team"]);
    await expectBoard(page, projectId, { "General/todo": ["Write copy", "Book venue"] });
});
