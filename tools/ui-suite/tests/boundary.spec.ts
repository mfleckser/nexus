import { readFile } from "node:fs/promises";
import { test as base, expect } from "@playwright/test";
import { launchApp, type LaunchedApp } from "@nexus/ui-harness";
import { BACKEND, resetBackend } from "../backend.ts";

// The desktop app's security boundary: what the page (the renderer) can't do, whatever
// code ends up running in it. These act as that code, through `page.evaluate`.

/** Not a real host (RFC 2606), so nothing is reached even if a guard is broken. */
const OUTSIDE = "https://outside.invalid/";

interface Boundary extends LaunchedApp {
    /** URLs the app has handed to the OS to open, oldest first. None is really opened. */
    opened: () => Promise<string[]>;
}

const test = base.extend<{ boundary: Boundary }>({
    boundary: async ({}, use) => {
        await resetBackend();
        const run = await launchApp(process.env.NEXUS_UI_MAIN!);
        try {
            const opened = await run.app.evaluateHandle(({ shell, session }) => {
                const urls: string[] = [];
                shell.openExternal = async (url) => void urls.push(url);
                // If a navigation guard is broken, Chromium itself asks to open mailto: and the like.
                session.defaultSession.setPermissionRequestHandler((_, permission, done) =>
                    done(permission !== "openExternal"),
                );
                return urls;
            });
            await use({ ...run, opened: () => opened.jsonValue() });
        } finally {
            await run.close();
        }
    },
});

test("the window has the sandbox and isolation settings on", async ({ boundary: { app } }) => {
    const windows = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((win) =>
            // Missing from Electron's types: the settings the page was really created with.
            (win.webContents as unknown as { getLastWebPreferences(): object }).getLastWebPreferences(),
        ),
    );
    expect(windows).toEqual([
        expect.objectContaining({
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
        }),
    ]);
    // Chromium's switch for turning all sandboxing off, which the settings don't show. The
    // next test catches it for real, but not on every machine.
    expect(await readFile(process.env.NEXUS_UI_MAIN!, "utf8")).not.toContain("no-sandbox");
});

test("the OS sandboxes the page's process", async ({ boundary: { app } }) => {
    const { switchedOff, pid, metric } = await app.evaluate(({ app, BrowserWindow }) => {
        const pid = BrowserWindow.getAllWindows()[0].webContents.getOSProcessId();
        return {
            switchedOff: process.argv.includes("--no-sandbox"),
            pid,
            metric: app.getAppMetrics().find((process) => process.pid === pid),
        };
    });
    // The harness has to launch without it on Linux systems that deny user namespaces. The
    // settings test above still covers the app's side there.
    // GitHub's runners allow it (ci.yml), so there it must run.
    test.skip(switchedOff && !process.env.CI, "Chromium's sandbox can't run on this machine");
    expect(switchedOff).toBe(false);
    if (process.platform === "linux") {
        expect(await readFile(`/proc/${pid}/status`, "utf8")).toMatch(/^Seccomp:\s*2$/m);
    } else {
        expect(metric).toMatchObject({ type: "Tab", sandboxed: true });
    }
});

test("the page has no Node access and gets only the preload's API", async ({ boundary: { app, page } }) => {
    const globals = await page.evaluate(() => {
        // An empty frame has the browser's own globals but not the preload's or the app's.
        const frame = document.body.appendChild(document.createElement("iframe"));
        const builtIn = new Set(Object.getOwnPropertyNames(frame.contentWindow));
        frame.remove();
        return {
            node: ["require", "process", "module", "Buffer", "global"].filter((name) => name in window),
            added: Object.getOwnPropertyNames(window).filter((name) => !builtIn.has(name)),
            api: Object.entries(window.api).map(([name, value]) => `${name}: ${typeof value}`),
        };
    });
    expect(globals.node).toEqual([]);
    expect(globals.added.sort()).toEqual(["__reactRouterVersion", "api"]);
    expect(globals.api.sort()).toEqual(["onWindowFocus: function", "request: function"]);

    // Electron's IPC event would give the page more than the API: the callback gets nothing.
    const focusArgs = page.evaluate(
        () => new Promise<unknown[]>((done) => window.api.onWindowFocus((...args: unknown[]) => done(args))),
    );
    await page.evaluate(() => {}); // the listener is on
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("window-focus", 1));
    expect(await focusArgs).toEqual([]);
});

test("window.api only calls the backend's API", async ({ boundary: { page } }) => {
    const request = (method: string, path: string) =>
        page.evaluate(([method, path]) => window.api.request(method as "get", path), [method, path]);

    expect(await request("get", "/tasks")).toEqual({ ok: true, data: [] });
    for (const path of [`${BACKEND.url}/api/v1/tasks`, "//outside.invalid/tasks", "/../tasks", "tasks"]) {
        expect(await request("get", path)).toEqual({ ok: false, status: null, message: `Invalid API path: ${path}` });
    }
    expect(await request("patch", "/tasks")).toEqual({
        ok: false,
        status: null,
        message: "Invalid API method: patch",
    });
});

test("the page can't reach the network or load outside content", async ({ boundary: { page } }) => {
    const blocked = await page.evaluate(
        async ([backend, outside]) => {
            const blocked: string[] = [];
            document.addEventListener("securitypolicyviolation", (e) => blocked.push(e.effectiveDirective));
            await fetch(`${backend}/api/v1/health`).catch(() => {});
            for (const tag of ["script", "iframe", "img"] as const) {
                const element = document.createElement(tag);
                const settled = new Promise((done) => (element.onload = element.onerror = done));
                element.src = outside;
                document.body.append(element);
                await settled;
            }
            return blocked;
        },
        [BACKEND.url, OUTSIDE],
    );
    expect(blocked).toEqual(["connect-src", "script-src-elem", "frame-src", "img-src"]);
});

/** The ways a page can go to a URL, or open one. */
const routes: Record<string, (url: string) => void> = {
    "location.href": (url) => {
        location.href = url;
    },
    "a link": (url) => {
        const link = document.body.appendChild(document.createElement("a"));
        link.href = url;
        link.click();
    },
    "a new-window link": (url) => {
        const link = document.body.appendChild(document.createElement("a"));
        link.href = url;
        link.target = "_blank";
        link.click();
    },
    "window.open": (url) => {
        window.open(url);
    },
};

for (const [name, go] of Object.entries(routes)) {
    test(`outside URLs leave the app through the guard: ${name}`, async ({ boundary: { app, page, opened } }) => {
        const appUrl = page.url();

        // Dropped: they'd open files and other programs. The allowed URL that follows each
        // shows that the app was done with it.
        const allowed: string[] = [];
        for (const url of ["file:///etc/hosts", "smb://outside.invalid/share", "nexus-test-app://run", "data:,hi"]) {
            await page.evaluate(go, url);
            allowed.push(`${OUTSIDE}?after=${encodeURIComponent(url)}`);
            await page.evaluate(go, allowed.at(-1)!);
            await expect.poll(opened, { message: `opened after ${url}` }).toEqual(allowed);
        }
        for (const url of ["http://outside.invalid/", "mailto:someone@outside.invalid"]) {
            await page.evaluate(go, url);
            allowed.push(url);
            await expect.poll(opened).toEqual(allowed);
        }

        // Locators hang after a blocked navigation: Playwright waits for it to finish.
        expect(await page.evaluate(() => location.href)).toBe(appUrl);
        expect(await page.evaluate(() => document.querySelectorAll(".task-group").length)).toBeGreaterThan(0);
        expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    });
}
