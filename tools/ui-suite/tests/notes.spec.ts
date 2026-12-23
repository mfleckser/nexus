import type { Page } from "@playwright/test";
import { api, clearFaults, injectFault } from "../backend.ts";
import { featureLabel, openProject, seedProject } from "../board.ts";
import { NOON } from "../dates.ts";
import { expect, test } from "../fixtures.ts";
import { expectNotice } from "../notices.ts";

const drawer = (page: Page) => page.getByRole("complementary", { name: "Launch notes" });
const editor = (page: Page) => page.getByRole("textbox", { name: "Launch notes" });
const status = (page: Page) => drawer(page).getByRole("status");

/** A project whose "Launch" feature has these notes. */
async function seedNotes(notes: string) {
    const { featureId } = await seedProject();
    await api.updateFeature(featureId, { notes });
    return featureId;
}

/** Opens the "Launch" feature's notes from the board, and waits for the text. */
async function openNotes(page: Page, text: string) {
    await featureLabel(page, "Launch").getByRole("button", { name: "Open notes" }).click();
    await expect(editor(page)).toHaveValue(text);
}

async function expectSavedNotes(featureId: string, notes: string) {
    await expect.poll(async () => (await api.getFeature(featureId)).notes, { message: "notes saved" }).toBe(notes);
}

test("notes save after typing stops", async ({ open }) => {
    const featureId = await seedNotes("Plan");
    const page = await open();
    await openProject(page);
    await openNotes(page, "Plan");

    await editor(page).fill("Plan: ship in May");
    await expect(status(page)).toHaveText("Saved");
    await expectSavedNotes(featureId, "Plan: ship in May");

    await page.reload();
    await openNotes(page, "Plan: ship in May");
});

for (const { name, close } of [
    { name: "Escape", close: (page: Page) => page.keyboard.press("Escape") },
    {
        name: "the close button",
        close: (page: Page) => drawer(page).getByRole("button", { name: "Close notes" }).click(),
    },
    { name: "another page", close: (page: Page) => page.locator('.sidebar a[href="#/projects"]').click() },
]) {
    test(`notes typed right before closing are saved: ${name}`, async ({ open }) => {
        const featureId = await seedNotes("Plan");
        const page = await open();
        await openProject(page);
        await openNotes(page, "Plan");

        // With the app's clock stopped, the pause that autosave waits for never comes.
        await page.clock.pauseAt(NOON.getTime() + 60 * 60_000);
        await editor(page).fill("Plan: ship in May");
        await close(page);
        await expect(editor(page)).toHaveCount(0);
        await expectSavedNotes(featureId, "Plan: ship in May");
    });
}

test("notes typed during a slow save are saved after it", async ({ open }) => {
    const featureId = await seedNotes("Plan");
    const page = await open();
    await openProject(page);
    await openNotes(page, "Plan");

    await injectFault({ kind: "hold", table: "features" });
    await editor(page).fill("Plan: ship");
    await expect(status(page)).toHaveText("Saving…");
    await editor(page).fill("Plan: ship in May");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);

    await clearFaults();
    await expectSavedNotes(featureId, "Plan: ship in May");
    await openNotes(page, "Plan: ship in May");
});

test("notes survive a failed save", async ({ open, appErrors }) => {
    const featureId = await seedNotes("Plan");
    const page = await open();
    await openProject(page);
    await openNotes(page, "Plan");

    // The text stays, and the next edit saves all of it.
    await injectFault({ kind: "error", table: "features", times: 1 });
    await editor(page).fill("Plan: ship");
    await expectNotice(page, appErrors, "Couldn't save notes", "Internal server error");
    await expect(status(page)).toHaveText("Not saved");
    await expect(editor(page)).toHaveValue("Plan: ship");
    await expectSavedNotes(featureId, "Plan");
    await editor(page).press("End");
    await editor(page).pressSequentially(" in May");
    await expect(status(page)).toHaveText("Saved");
    await expectSavedNotes(featureId, "Plan: ship in May");
});

test("notes that failed to save come back when reopened", async ({ open, appErrors }) => {
    const featureId = await seedNotes("Plan");
    const page = await open();
    await openProject(page);
    await openNotes(page, "Plan");

    await injectFault({ kind: "unreachable", table: "features" });
    await editor(page).fill("Plan: ship in May");
    await expectNotice(page, appErrors, "Couldn't save notes", "Can't reach the backend");
    // Closing tries once more.
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    await expectNotice(page, appErrors, "Couldn't save notes", "Can't reach the backend");

    await clearFaults();
    await expectSavedNotes(featureId, "Plan");
    await openNotes(page, "Plan: ship in May");
    await expect(status(page)).toHaveText("Saved");
    await expectSavedNotes(featureId, "Plan: ship in May");
});
