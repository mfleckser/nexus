import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { deleteTestRows } from "./cleanup.ts";

const TOKEN = "test-token";
const PREFIX = "ZZ test lane-1";

// A stub API: canned lists, and it records deletes. Paths in `broken` answer 500.
let lists: Record<string, unknown[]>;
let broken: Set<string>;
let deletes: string[];
let server: Server;
let url: string;

before(async () => {
    server = createServer((req, res) => {
        const path = req.url!.replace("/api/v1", "").split("?")[0];
        const send = (status: number, body: unknown) => res.writeHead(status).end(JSON.stringify(body));
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "bad token" });
        if (req.method === "DELETE") deletes.push(path);
        if (broken.has(path)) return send(500, { error: "boom" });
        return send(200, req.method === "DELETE" ? {} : (lists[path] ?? []));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

beforeEach((t) => {
    lists = {};
    broken = new Set();
    deletes = [];
    if ("mock" in t) t.mock.method(console, "error", () => {}); // expected failures are logged
});

const run = (prefix = PREFIX) => deleteTestRows({ url, token: TOKEN }, prefix);

test("deletes only rows named with the prefix as whole words", async () => {
    lists = {
        "/tasks": [
            { id: "t1", title: PREFIX },
            { id: "t2", title: `${PREFIX} call` },
            { id: "t3", title: "ZZ test lane-10 call" },
            { id: "t4", title: "Groceries" },
        ],
        "/projects": [
            { id: "p1", title: `${PREFIX} project` },
            { id: "p2", title: "Nexus" },
        ],
        "/projects/p2/features": [
            { id: "f1", name: `${PREFIX} feature` },
            { id: "f2", name: "CI/CD" },
        ],
    };
    const { failed } = await run();
    assert.deepEqual(failed, []);
    assert.deepEqual(deletes, ["/tasks/t1", "/tasks/t2", "/projects/p1", "/features/f1"]);
});

test("a failed delete or list doesn't stop the rest", async () => {
    lists = {
        "/tasks": [
            { id: "t1", title: `${PREFIX} a` },
            { id: "t2", title: `${PREFIX} b` },
        ],
        "/projects": [{ id: "p1", title: `${PREFIX} project` }],
    };
    broken = new Set(["/tasks/t1", "/events"]);
    const { deleted, failed } = await run();
    assert.deepEqual(deleted, [`task "${PREFIX} b"`, `project "${PREFIX} project"`]);
    assert.equal(failed.length, 2);
    assert.match(failed[0], /^task "ZZ test lane-1 a": .*500.*boom/);
    assert.match(failed[1], /^listing events: /);
});

test("deletes a series once, and never an edited occurrence of someone else's", async () => {
    const title = `${PREFIX} event`;
    lists = {
        "/events": [
            { id: "e1", title, recurring_event_id: null },
            { id: "s1_100", title, recurring_event_id: "s1" },
            { id: "s1_200", title, recurring_event_id: "s1" },
            { id: "o1", title, recurring_event_id: "s1" },
            { id: "s2_100", title: "Gym", recurring_event_id: "s2" },
            { id: "o2", title, recurring_event_id: "s2" },
        ],
    };
    const { failed } = await run();
    assert.deepEqual(deletes, ["/events/s1", "/events/e1"]);
    assert.equal(failed.length, 1);
    assert.match(failed[0], /series s2/);
});

test("refuses a prefix that could match real rows or other tests", async () => {
    for (const prefix of ["", "ZZ", "Gym", "ZZ testing", "ZZ test", "ZZ test "]) {
        await assert.rejects(run(prefix), /must be "ZZ test/);
    }
});
