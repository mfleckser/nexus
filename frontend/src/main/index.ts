import { app, shell, BrowserWindow, ipcMain, screen } from "electron";
import { join } from "path";
import { electronApp, optimizer, is } from "@electron-toolkit/utils";
import { apiRequest } from "./client";

// Test-only: NEXUS_HIDDEN=1 keeps the window off-screen and out of the Dock so
// automated (Playwright) runs don't steal focus. Hidden windows still render.
const hidden = process.env["NEXUS_HIDDEN"] === "1";

// Protocols links may hand off to the OS.
const EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function openExternalSafely(url: string): void {
    let protocol: string;
    try {
        protocol = new URL(url).protocol;
    } catch {
        return;
    }
    if (EXTERNAL_PROTOCOLS.has(protocol)) shell.openExternal(url).catch(console.error);
}

// Same document, ignoring hash/query (the renderer uses a HashRouter).
function isSameDocument(a: string, b: string): boolean {
    try {
        const ua = new URL(a);
        const ub = new URL(b);
        return ua.protocol === ub.protocol && ua.host === ub.host && ua.pathname === ub.pathname;
    } catch {
        return false;
    }
}

function createWindow(): void {
    const mainWindow = new BrowserWindow({
        width: 900,
        height: 670,
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
            preload: join(__dirname, "../preload/index.js"),
            sandbox: true,
        },
    });

    mainWindow.on("ready-to-show", () => {
        if (hidden) {
            // maximize() would show the window, so size it to the work area instead.
            const { width, height } = screen.getPrimaryDisplay().workAreaSize;
            mainWindow.setSize(width, height);
            return;
        }
        mainWindow.maximize();
        mainWindow.show();
    });

    mainWindow.on("focus", () => {
        mainWindow.webContents.send("window-focus");
    });

    mainWindow.webContents.setWindowOpenHandler((details) => {
        openExternalSafely(details.url);
        return { action: "deny" };
    });

    // The window only ever shows the app; links elsewhere open in the browser.
    mainWindow.webContents.on("will-navigate", (e, url) => {
        if (isSameDocument(url, mainWindow.webContents.getURL())) return;
        e.preventDefault();
        openExternalSafely(url);
    });

    // Dev loads the electron-vite dev server (HMR); builds load the bundled file.
    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
        mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
        mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
    }
}

app.whenReady().then(() => {
    // Windows app id; matches electron-builder's appId.
    electronApp.setAppUserModelId("com.markfleckser.nexus");

    if (hidden) app.dock?.hide();

    // F12 toggles DevTools in dev; CommandOrControl+R reload is ignored in production.
    app.on("browser-window-created", (_, window) => {
        optimizer.watchWindowShortcuts(window);
    });

    ipcMain.handle("api", (_, method: unknown, path: unknown, body: unknown) => apiRequest(method, path, body));

    createWindow();

    app.on("activate", function () {
        // macOS: clicking the dock icon with no windows open re-creates one.
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

// macOS apps stay running with no windows until Cmd+Q.
app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});
