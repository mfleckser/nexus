import { createNexusClient, fetchTransport } from "@nexus/shared";

/**
 * The backend the app under test talks to. `npm run test:ui` starts one on a free port
 * (playwright.config.ts): the real Flask app on an in-memory database. To use another
 * one, such as a server on a test database, set NEXUS_UI_BACKEND_URL. It must take the
 * token below and serve POST /__test__/reset (see backend/tests/ui_server.py).
 *
 * The token is fixed and never read from the environment or a .env file, so the live
 * backend refuses everything the suite sends.
 */
export const BACKEND = { url: process.env.NEXUS_UI_BACKEND_URL ?? "", token: "ui-suite-token" };

/** For seeding and for reading back what the app saved. */
export const api = createNexusClient(fetchTransport({ origin: BACKEND.url, token: BACKEND.token, client: "agent" }));

/** Empties the database and clears the faults. Throws on a backend that isn't a test one. */
export const resetBackend = () => testRoute("POST", "reset");

/** Something to go wrong between the app and the backend. */
export interface Fault {
    /**
     * - `error`: the database fails the writes, so the API answers 500.
     * - `unreachable`: the connection drops, as with no backend there.
     * - `bad_gateway`: a 502, as the phone app gets when the Pi is up but the backend is down.
     * - `hold`: requests wait until `clearFaults`, then go through. The desktop app gives up
     *   after 5 seconds, the phone app after 8.
     */
    kind: "error" | "unreachable" | "bad_gateway" | "hold";
    /** Only requests for this kind of row. Default: any. */
    table?: "events" | "tasks" | "projects" | "features";
    /** How many requests, the next ones first. Default: every one until `clearFaults`. */
    times?: number;
    /** Reads too, not just writes. */
    reads?: boolean;
}

/** From now on, requests of the app that match go wrong. `api`'s don't. */
export const injectFault = (fault: Fault) => testRoute("POST", "faults", fault);

export const clearFaults = () => testRoute("DELETE", "faults");

/** Calls a route only the test server has (backend/tests/ui_server.py). */
async function testRoute(method: string, route: string, body?: object) {
    const res = await fetch(`${BACKEND.url}/__test__/${route}`, {
        method,
        headers: { Authorization: `Bearer ${BACKEND.token}`, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${BACKEND.url} isn't a UI test backend: ${res.status} ${await res.text()}`);
}
