import { defineConfig } from "@playwright/test";
import { baseConfig } from "./base.config.ts";

/** The desktop app's suite: `npm run test:ui`. */
export default defineConfig(baseConfig(), {
    testDir: "tests",
    outputDir: "test-results",
    globalSetup: "./build.ts",
});
