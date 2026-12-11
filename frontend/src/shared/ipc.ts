// Types shared by the main process, preload and renderer (type-only: never
// import runtime values from here, the sandboxed preload can't load them).

export type ApiMethod = "get" | "post" | "put" | "delete";

// Result of an API call proxied through the main process. Failures come back
// as data rather than a rejected promise: Electron would prefix the message of
// an error crossing IPC ("Error invoking remote method ...").
export type ApiResult = { ok: true; data: unknown } | { ok: false; message: string };
