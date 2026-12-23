import { test as base } from "@playwright/test";
import { resetBackend } from "../backend.ts";
import { NOON } from "../dates.ts";

interface Fixtures {
    /** Empties the database before every test. */
    database: void;
    /** Set in tests that break the connection: the browser logs an error for each failed request. */
    failedRequests: boolean;
}

/**
 * `page` starts at noon today with an empty database and nothing stored on the phone. Seed
 * the database, then `page.goto("/")`. The test fails if the app logs an error.
 */
export const test = base.extend<Fixtures>({
    failedRequests: [false, { option: true }],

    database: [
        async ({}, use) => {
            await resetBackend();
            await use();
        },
        { auto: true },
    ],

    page: async ({ page, failedRequests }, use) => {
        const errors: string[] = [];
        page.on("pageerror", (err) => errors.push(String(err)));
        page.on("console", (message) => {
            if (message.type() !== "error") return;
            if (failedRequests && message.text().startsWith("Failed to load resource")) return;
            errors.push(message.text());
        });
        await page.clock.install({ time: NOON });
        await use(page);
        if (errors.length) throw new Error(`The app logged errors:\n${errors.join("\n")}`);
    },
});

export { expect } from "@playwright/test";
