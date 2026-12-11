import { contextBridge, ipcRenderer } from "electron";
import type { ApiMethod, ApiResult } from "../shared/ipc";

// Runs sandboxed: only `electron`'s renderer modules are available here.
const api = {
    // Every backend call; main checks the method and path.
    request: (method: ApiMethod, path: string, body?: unknown): Promise<ApiResult> =>
        ipcRenderer.invoke("api", method, path, body),
    // Returns an unsubscribe that removes only this callback's listener.
    onWindowFocus: (callback: () => void): (() => void) => {
        const listener = (): void => callback();
        ipcRenderer.on("window-focus", listener);
        return () => {
            ipcRenderer.removeListener("window-focus", listener);
        };
    },
};

export type NexusApi = typeof api;

contextBridge.exposeInMainWorld("api", api);
