import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { PlaywrightTestConfig } from "@playwright/test";

// The app, the tests and the backend share one zone with DST, whatever the machine's is.
process.env.TZ = process.env.NEXUS_UI_TZ || "America/New_York";

// Worker processes load this file too, with the environment set here.
const ownBackend = !process.env.NEXUS_UI_BACKEND_URL || process.env.NEXUS_UI_OWN_BACKEND === "1";
if (!process.env.NEXUS_UI_BACKEND_URL) {
    const port = process.env.NEXUS_UI_PORT || (await freePort());
    process.env.NEXUS_UI_BACKEND_URL = `http://127.0.0.1:${port}`;
    process.env.NEXUS_UI_OWN_BACKEND = "1";
}

const backendDir = resolve(import.meta.dirname, "../../backend");
const venvPython = join(backendDir, "venv/bin/python");

/**
 * What the desktop and mobile suites share: the test backend and how tests run on it.
 * `serverArgs`: arguments for backend/tests/ui_server.py after the port.
 */
export const baseConfig = (...serverArgs: string[]): PlaywrightTestConfig => ({
    // One app at a time on one database, which each test starts by emptying.
    workers: 1,
    retries: 0,
    forbidOnly: !!process.env.CI,
    timeout: 60_000,
    expect: { timeout: 10_000 },
    reporter: process.env.CI ? [["list"], ["github"]] : "list",
    webServer: ownBackend
        ? {
              // CI has its Python on the PATH, no venv.
              command: `"${existsSync(venvPython) ? venvPython : "python"}" tests/ui_server.py ${[new URL(process.env.NEXUS_UI_BACKEND_URL!).port, ...serverArgs].map((arg) => `"${arg}"`).join(" ")}`,
              cwd: backendDir,
              url: `${process.env.NEXUS_UI_BACKEND_URL}/api/v1/health`,
              reuseExistingServer: false,
          }
        : undefined,
});

function freePort(): Promise<number> {
    return new Promise((done, fail) => {
        const server = createServer().once("error", fail);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as AddressInfo;
            server.close(() => done(port));
        });
    });
}
