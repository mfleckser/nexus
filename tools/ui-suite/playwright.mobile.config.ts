import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { baseConfig } from "./base.config.ts";
import { TIMEZONE } from "./dates.ts";

// Where mobile/build.ts puts the app and the test backend serves it from. One per port, so
// runs side by side don't share it.
process.env.NEXUS_UI_MOBILE_DIR = join(tmpdir(), `nexus-mobile-${new URL(process.env.NEXUS_UI_BACKEND_URL!).port}`);

/** The phone app's suite, in a browser the size of a phone: `npm run test:ui:mobile`. */
export default defineConfig(baseConfig(process.env.NEXUS_UI_MOBILE_DIR), {
    testDir: "mobile",
    outputDir: "mobile/test-results",
    globalSetup: "./mobile/build.ts",
    use: {
        ...devices["iPhone 15"],
        baseURL: process.env.NEXUS_UI_BACKEND_URL,
        timezoneId: TIMEZONE,
        locale: "en-US",
        actionTimeout: 10_000,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
    projects: [
        { name: "chromium", use: { browserName: "chromium" } },
        { name: "webkit", use: { browserName: "webkit" } },
    ],
});
