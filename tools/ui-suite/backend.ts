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

/** Empties the database. Throws on a backend that isn't a test one. */
export async function resetBackend() {
    const res = await fetch(`${BACKEND.url}/__test__/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BACKEND.token}` },
    });
    if (!res.ok) throw new Error(`${BACKEND.url} isn't a UI test backend: ${res.status} ${await res.text()}`);
}
