import { test as base, type Page } from "@playwright/test";
import { launchApp, type LaunchedApp } from "@nexus/ui-harness";
import { resetBackend } from "./backend.ts";
import { NOON, TIMEZONE } from "./dates.ts";

interface Fixtures {
    /** Launches the app on today's calendar. Seed the database first; it starts empty. */
    open: () => Promise<Page>;
    /**
     * Errors the app has logged (every error notice logs one). The test fails if any are
     * left at the end: a test that causes one on purpose checks it and empties this.
     */
    appErrors: string[];
}

export const test = base.extend<Fixtures>({
    appErrors: async ({}, use) => use([]),

    open: async ({ appErrors }, use, testInfo) => {
        await resetBackend();
        let run: LaunchedApp | undefined;
        try {
            await use(async () => {
                run = await launchApp(process.env.NEXUS_UI_MAIN!);
                const { page } = run;
                page.setDefaultTimeout(10_000);
                await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
                page.on("console", (message) => {
                    if (message.type() === "error") appErrors.push(message.text());
                });
                page.on("pageerror", (err) => appErrors.push(String(err)));
                // Start over at noon: the first load ran on the real clock.
                await page.clock.install({ time: NOON });
                await page.reload();
                const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
                if (zone !== TIMEZONE) throw new Error(`The app runs in ${zone}, the tests in ${TIMEZONE}`);
                return page;
            });
        } finally {
            if (run) {
                const failed = testInfo.status !== testInfo.expectedStatus || appErrors.length > 0;
                try {
                    if (failed) await saveArtifacts(run.page);
                } finally {
                    await run.close();
                }
            }
        }
        if (appErrors.length) throw new Error(`The app logged errors:\n${appErrors.join("\n")}`);

        async function saveArtifacts(page: Page) {
            const screenshot = testInfo.outputPath("screenshot.png");
            const trace = testInfo.outputPath("trace.zip");
            await page.context().tracing.stop({ path: trace });
            await page.screenshot({ path: screenshot });
            // Not testInfo.attach: it would copy them.
            testInfo.attachments.push(
                { name: "screenshot", path: screenshot, contentType: "image/png" },
                { name: "trace", path: trace, contentType: "application/zip" },
            );
        }
    },
});

export { expect } from "@playwright/test";
