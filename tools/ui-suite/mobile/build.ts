import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildMobileApp } from "@nexus/ui-harness";
import { BACKEND, resetBackend } from "../backend.ts";

/** Playwright's global setup: builds the phone app into the folder the test backend serves. */
export default async function build() {
    await resetBackend();
    const dir = process.env.NEXUS_UI_MOBILE_DIR!;
    await buildMobileApp(BACKEND.token, dir);
    // The build must hold the suite's token, not mobile/.env's.
    const scripts = (await readdir(join(dir, "assets"))).filter((name) => name.endsWith(".js"));
    const code = await Promise.all(scripts.map((name) => readFile(join(dir, "assets", name), "utf8")));
    if (!code.join().includes(BACKEND.token)) throw new Error(`The build in ${dir} doesn't have the suite's token`);
    const served = await fetch(BACKEND.url);
    if ((await served.text()) !== (await readFile(join(dir, "index.html"), "utf8"))) {
        throw new Error(`${BACKEND.url} doesn't serve the build in ${dir}`);
    }
    return () => rm(dir, { recursive: true, force: true });
}
