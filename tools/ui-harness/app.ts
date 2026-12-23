import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { checkBackend, type Backend } from "./backend.ts";

const FRONTEND = resolve(import.meta.dirname, "../../frontend");
const frontendRequire = createRequire(join(FRONTEND, "package.json"));
const MOBILE = resolve(import.meta.dirname, "../../mobile");
const mobileRequire = createRequire(join(MOBILE, "package.json"));

/**
 * Builds the desktop app against `backend` and returns the built main script, for
 * `launchApp`. The URL and token are baked in at build time, so each backend gets its
 * own output folder; the normal build in `frontend/out` is left alone.
 */
export async function buildApp(backend: Backend): Promise<string> {
    const { url, token } = checkBackend(backend);
    const id = createHash("sha256").update(`${url}\n${token}`).digest("hex").slice(0, 12);
    // Inside frontend/ so the main script's imports resolve as in a normal build.
    const outDir = join(FRONTEND, "out/ui-harness", id);
    const cli = join(dirname(frontendRequire.resolve("electron-vite/package.json")), "bin/electron-vite.js");
    await runBuild(FRONTEND, [cli, "build", "--outDir", outDir], {
        MAIN_VITE_NEXUS_API_URL: url,
        MAIN_VITE_NEXUS_API_TOKEN: token,
    });
    return join(outDir, "main/index.js");
}

/**
 * Builds the phone app into `outDir` with `token` baked in; the normal build in `mobile/dist`
 * is left alone. It calls /api on whatever origin serves it.
 */
export async function buildMobileApp(token: string, outDir: string): Promise<void> {
    if (!token) throw new Error("ui-harness: backend token is required");
    const cli = join(dirname(mobileRequire.resolve("vite/package.json")), "bin/vite.js");
    await runBuild(MOBILE, [cli, "build", "--outDir", outDir, "--emptyOutDir"], { VITE_NEXUS_API_TOKEN: token });
}

/** Runs a build script. `env` wins over the workspace's .env file. */
async function runBuild(cwd: string, args: string[], env: Record<string, string>) {
    try {
        await promisify(execFile)(process.execPath, args, {
            cwd,
            env: { ...process.env, NODE_ENV: "production", ...env },
        });
    } catch (err) {
        const { stdout = "", stderr = "" } = err as { stdout?: string; stderr?: string };
        throw new Error(`ui-harness: building ${cwd} failed\n${stdout}${stderr}`, { cause: err });
    }
}

export interface LaunchedApp {
    app: ElectronApplication;
    page: Page;
    /** Quits the app and deletes its profile. Logs problems instead of throwing, for use in a `finally`. */
    close: () => Promise<void>;
}

/**
 * Launches a `buildApp` build in a hidden window the size of the screen, with a fresh
 * profile (empty localStorage).
 */
export async function launchApp(main: string): Promise<LaunchedApp> {
    const env: Record<string, string | undefined> = { ...process.env, NEXUS_HIDDEN: "1" };
    delete env.ELECTRON_RENDERER_URL; // would load a dev server instead of the build
    delete env.ELECTRON_RUN_AS_NODE; // set in terminals inside Electron apps (VS Code)

    const profile = await mkdtemp(join(tmpdir(), "nexus-ui-"));
    let app: ElectronApplication | undefined;
    const close = async () => {
        try {
            await app?.close();
        } catch (err) {
            console.error("ui-harness: closing the app failed:", err);
        }
        try {
            await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (err) {
            console.error(`ui-harness: couldn't delete the profile ${profile}:`, err);
        }
    };
    try {
        app = await _electron.launch({
            executablePath: frontendRequire("electron") as string,
            args: [main, `--user-data-dir=${profile}`],
            env: env as Record<string, string>,
            chromiumSandbox: await canSandbox(),
        });
        const page = await app.firstWindow();
        await page.waitForLoadState();
        await fillScreen(app, page);
        return { app, page, close };
    } catch (err) {
        await close();
        throw err;
    }
}

/**
 * Whether Chromium's sandbox can run here, as it does for users. If it can't, the app would
 * quit at launch, so Playwright has to pass --no-sandbox (it does on Linux unless told not to).
 */
async function canSandbox(): Promise<boolean> {
    if (process.platform !== "linux") return true;
    if (process.getuid?.() === 0) return false; // Chromium refuses to run as root with it
    // It needs user namespaces. Ubuntu 24.04 denies them to programs without an AppArmor
    // profile, such as Electron from npm; `unshare` may have one, so trying it isn't enough.
    const restricted = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
    if ((await readFile(restricted, "utf8").catch(() => "0")).trim() !== "0") return false;
    return promisify(execFile)("unshare", ["--user", "--map-root-user", "true"]).then(
        () => true,
        () => false,
    );
}

/**
 * The app gives a hidden window its full size on ready-to-show, which can come after the
 * page has loaded. Set the same size now and wait for the page to have it, so the layout
 * doesn't shift under a script that starts right away.
 */
async function fillScreen(app: ElectronApplication, page: Page) {
    const window = await app.browserWindow(page);
    await app.evaluate(({ screen }, win) => {
        const { width, height } = screen.getPrimaryDisplay().workAreaSize;
        win.setSize(width, height);
    }, window);
    const deadline = Date.now() + 10_000;
    for (;;) {
        const expected = await window.evaluate((win) => win.getContentSize().join("x"));
        const actual = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
        if (actual === expected) return;
        if (Date.now() > deadline) throw new Error(`ui-harness: page is ${actual} in a ${expected} window`);
        await setTimeout(50);
    }
}
