import { api } from "../backend.ts";
import { card, cell, expectBoard, featureLabel, featureNames, openProject, seedProject } from "../board.ts";
import { expect, test } from "../fixtures.ts";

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
