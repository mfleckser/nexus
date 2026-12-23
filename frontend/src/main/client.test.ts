import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import axios, { AxiosError } from "axios";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Requests go over real HTTP to `backend`, so these check what is sent, not how axios is
// called. `outside` stands for any other server: the token must never reach it.
interface Received {
    method: string;
    url: string;
    headers: IncomingHttpHeaders;
    body: string;
}

async function startServer() {
    const received: Received[] = [];
    let respond = (res: ServerResponse): void => void res.end();
    const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        received.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        respond(res);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return {
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        received,
        reply: (status: number, body: string, headers: Record<string, string> = {}) => {
            respond = (res) => void res.writeHead(status, headers).end(body);
        },
        stop: () => new Promise((done) => server.close(done)),
    };
}

const JSON_TYPE = { "Content-Type": "application/json" };

let backend: Awaited<ReturnType<typeof startServer>>;
let outside: Awaited<ReturnType<typeof startServer>>;

// client.ts reads its settings and creates its axios client when it's imported.
async function loadClient(origin: string) {
    vi.resetModules();
    vi.stubEnv("MAIN_VITE_NEXUS_API_URL", origin);
    vi.stubEnv("MAIN_VITE_NEXUS_API_TOKEN", "test-token");
    return (await import("./client")).apiRequest;
}
let apiRequest: Awaited<ReturnType<typeof loadClient>>;

beforeAll(async () => {
    backend = await startServer();
    outside = await startServer();
});

beforeEach(async () => {
    backend.received.length = 0;
    outside.received.length = 0;
    backend.reply(200, "{}", JSON_TYPE);
    apiRequest = await loadClient(`${backend.origin}/`);
});

afterEach(() => vi.unstubAllEnvs());

afterAll(() => Promise.all([backend.stop(), outside.stop()]));

describe("requests", () => {
    it("sends the token and the client name to the API", async () => {
        backend.reply(201, '{"id": "1"}', JSON_TYPE);
        expect(await apiRequest("post", "/tasks", { title: "Pay rent" })).toEqual({ ok: true, data: { id: "1" } });
        expect(backend.received).toEqual([
            {
                method: "POST",
                url: "/api/v1/tasks",
                headers: expect.objectContaining({
                    authorization: "Bearer test-token",
                    "x-nexus-client": "desktop",
                    "content-type": "application/json",
                }),
                body: '{"title":"Pay rent"}',
            },
        ]);
    });

    it.each(["get", "post", "put", "delete"])("allows %s", async (method) => {
        expect(await apiRequest(method, "/tasks/1")).toMatchObject({ ok: true });
        expect(backend.received).toMatchObject([{ method: method.toUpperCase(), url: "/api/v1/tasks/1" }]);
    });

    it.each([
        "/events/1/occurrences/2026-03-08T09%3A00%3A00%2B00%3A00?scope=all",
        "/events?start=2026-03-08&q=a/../../b",
        "/tasks/..a",
    ])("sends the path as given: %s", async (path) => {
        expect(await apiRequest("get", path)).toMatchObject({ ok: true });
        expect(backend.received).toMatchObject([{ url: `/api/v1${path}` }]);
    });

    it("drops the token when the backend redirects to another server", async () => {
        backend.reply(307, "", { Location: `${outside.origin}/elsewhere` });
        await apiRequest("get", "/tasks");
        expect(outside.received).toHaveLength(1);
        expect(outside.received[0].headers).not.toHaveProperty("authorization");
    });
});

describe("rejected without sending anything", () => {
    afterEach(() => {
        expect(backend.received).toEqual([]);
        expect(outside.received).toEqual([]);
    });

    it.each(["patch", "head", "options", "GET", "", "constructor", undefined, null, 1, ["get"]])(
        "method %j",
        async (method) => {
            expect(await apiRequest(method, "/tasks")).toEqual({
                ok: false,
                status: null,
                message: `Invalid API method: ${String(method)}`,
            });
        },
    );

    const paths: [string, () => unknown][] = [
        ["another server", () => `${outside.origin}/tasks`],
        ["the backend's own absolute URL", () => `${backend.origin}/api/v1/tasks`],
        ["a protocol-relative URL", () => outside.origin.replace("http:", "")],
        ["a backslash protocol-relative URL", () => outside.origin.replace("http://", "/\\")],
        ["a file URL", () => "file:///etc/hosts"],
        ["no leading slash", () => "tasks"],
        ["a host suffix", () => "@example.com/tasks"],
        ["an empty path", () => ""],
        ["the parent of the API", () => "/.."],
        ["a path above the API", () => "/../../other"],
        ["a path above the API, from inside it", () => "/tasks/../../other"],
        ["encoded dots", () => "/%2e%2E/other"],
        ["dots split by a tab, which URLs ignore", () => "/.\t./other"],
        ["undefined", () => undefined],
        ["null", () => null],
        ["a number", () => 1],
        ["an array", () => ["/tasks"]],
        ["an object", () => ({ path: "/tasks" })],
    ];
    it.each(paths)("path: %s", async (_, path) => {
        expect(await apiRequest("get", path())).toEqual({
            ok: false,
            status: null,
            message: `Invalid API path: ${String(path())}`,
        });
    });
});

describe("errors", () => {
    it("passes on the backend's status and message", async () => {
        backend.reply(404, '{"error": "Task not found"}', JSON_TYPE);
        expect(await apiRequest("get", "/tasks/1")).toEqual({ ok: false, status: 404, message: "Task not found" });
    });

    it("falls back to the status line", async () => {
        backend.reply(502, "<h1>Bad Gateway</h1>", { "Content-Type": "text/html" });
        const message = "Request failed (502 Bad Gateway)";
        expect(await apiRequest("get", "/tasks")).toEqual({ ok: false, status: 502, message });
    });

    it("says when the backend is unreachable", async () => {
        const stopped = await startServer();
        await stopped.stop();
        apiRequest = await loadClient(stopped.origin);
        const message = `Can't reach the backend at ${stopped.origin}/api/v1`;
        expect(await apiRequest("get", "/tasks")).toEqual({ ok: false, status: null, message });
    });

    it("says when the backend URL is unusable", async () => {
        apiRequest = await loadClient("127.0.0.1:5001"); // no http://
        expect(await apiRequest("get", "/tasks")).toEqual({ ok: false, status: null, message: "Invalid URL" });
    });

    describe("raised by axios", () => {
        const { adapter } = axios.defaults;
        afterEach(() => {
            axios.defaults.adapter = adapter;
        });

        it.each([
            [new AxiosError("timeout", "ECONNABORTED"), "The backend took too long to respond"],
            [new AxiosError("timeout", "ETIMEDOUT"), "The backend took too long to respond"],
            [new Error("Something else"), "Something else"],
        ])("%s", async (err, message) => {
            axios.defaults.adapter = () => Promise.reject(err);
            apiRequest = await loadClient(backend.origin);
            expect(await apiRequest("get", "/tasks")).toEqual({ ok: false, status: null, message });
        });
    });
});
