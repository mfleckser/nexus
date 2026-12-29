/** The backend a run talks to. Always explicit: the harness never reads a .env file. */
export interface Backend {
    /** Origin without /api, e.g. "http://127.0.0.1:5055". */
    url: string;
    /** That backend's NEXUS_API_TOKEN. */
    token: string;
}

/** Fails early when a value is missing: a build would silently fall back to frontend/.env. */
export function checkBackend({ url, token }: Backend): Backend {
    if (!url) throw new Error("ui-harness: backend url is required");
    if (!token) throw new Error("ui-harness: backend token is required");
    return { url: url.replace(/\/+$/, ""), token };
}
