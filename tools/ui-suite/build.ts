import { readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { buildApp } from "@nexus/ui-harness";
import { BACKEND, resetBackend } from "./backend.ts";

/** Playwright's global setup: builds the app once, against the test backend. Returns the teardown. */
export default async function build() {
    await resetBackend(); // refuses a backend that isn't a test one before the app can touch it
    const main = await buildApp(BACKEND);
    // The build must hold the values passed to it, not frontend/.env's.
    const code = await readFile(main, "utf8");
    if (!code.includes(BACKEND.url) || !code.includes(BACKEND.token)) {
        throw new Error(`The build in ${main} isn't for ${BACKEND.url}`);
    }
    process.env.NEXUS_UI_MAIN = main;
    return () => rm(dirname(dirname(main)), { recursive: true, force: true });
}
