import { checkBackend, type Backend } from "./backend.ts";

const TEST_PREFIX = /^ZZ test \w/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CleanupResult {
    /** What was deleted, e.g. `task "ZZ test foo"`. */
    deleted: string[];
    /** What may still be in the database, with the reason. */
    failed: string[];
}

interface Row {
    id: string;
    title: string;
}

interface EventRow extends Row {
    recurring_event_id: string | null;
}

/**
 * Deletes every task, event, feature and project whose name is `prefix`, or starts with
 * it as whole words. Rows go one at a time and a failure never stops the rest. It
 * doesn't throw for a failed row, so it is safe in a `finally`: failures are logged and
 * returned.
 *
 * `prefix` must be "ZZ test <something>": other agents may be testing on the same
 * database, so name rows after your branch ("ZZ test my-branch ...") and pass that.
 *
 * Events are found by window, by default a year either side of now. Pass `events` if
 * the test's events are further out.
 */
export async function deleteTestRows(
    backend: Backend,
    prefix: string,
    events: { start: Date; end: Date } = {
        start: new Date(Date.now() - 365 * DAY_MS),
        end: new Date(Date.now() + 365 * DAY_MS),
    },
): Promise<CleanupResult> {
    const { url, token } = checkBackend(backend);
    prefix = prefix.trim();
    if (!TEST_PREFIX.test(prefix)) {
        throw new Error(`ui-harness: cleanup prefix must be "ZZ test <your branch>", got "${prefix}"`);
    }
    const result: CleanupResult = { deleted: [], failed: [] };

    async function request<T>(method: string, path: string): Promise<T> {
        const res = await fetch(`${url}/api/v1${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, "X-Nexus-Client": "agent" },
            signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
        return (await res.json()) as T;
    }

    function fail(what: string, reason: unknown) {
        // fetch hides the reason (e.g. ECONNREFUSED) in `cause`.
        const cause = reason instanceof Error && reason.cause ? ` (${reason.cause})` : "";
        const message = `${what}: ${reason instanceof Error ? reason.message : reason}${cause}`;
        result.failed.push(message);
        console.error(`ui-harness: cleanup failed for ${message}`);
    }

    async function list<T>(what: string, path: string): Promise<T[]> {
        try {
            return await request<T[]>("GET", path);
        } catch (err) {
            fail(`listing ${what}`, err);
            return [];
        }
    }

    async function remove(kind: string, path: string, name: string) {
        const what = `${kind} "${name}"`;
        try {
            await request("DELETE", path);
            result.deleted.push(what);
        } catch (err) {
            fail(what, err);
        }
    }

    for (const task of await list<Row>("tasks", "/tasks")) {
        if (matches(task.title, prefix)) await remove("task", `/tasks/${task.id}`, task.title);
    }

    const query = new URLSearchParams({ start: events.start.toISOString(), end: events.end.toISOString() });
    const found = (await list<EventRow>("events", `/events?${query}`)).filter((e) => matches(e.title, prefix));
    // An expanded occurrence has a made-up id ("<master>_<time>") and its series' title:
    // delete the series once, which takes its edited occurrences (real rows) with it.
    const series = new Map<string, string>();
    for (const e of found) if (isExpanded(e)) series.set(e.recurring_event_id!, e.title);
    for (const [id, title] of series) await remove("event series", `/events/${id}`, title);
    for (const e of found) {
        if (!e.recurring_event_id) await remove("event", `/events/${e.id}`, e.title);
        else if (!isExpanded(e) && !series.has(e.recurring_event_id)) {
            // The API can't say what its series is called. It may be a real one, and
            // deleting this row would cancel that day.
            fail(
                `event "${e.title}"`,
                `edited occurrence of series ${e.recurring_event_id}, which shows no unedited test occurrence; ` +
                    `if the series is your test's, DELETE /events/${e.recurring_event_id}`,
            );
        }
    }

    for (const project of await list<Row>("projects", "/projects")) {
        if (matches(project.title, prefix)) {
            await remove("project", `/projects/${project.id}`, project.title); // features go with it
            continue;
        }
        const features = await list<{ id: string; name: string }>(
            `features of "${project.title}"`,
            `/projects/${project.id}/features`,
        );
        for (const feature of features) {
            if (matches(feature.name, prefix)) await remove("feature", `/features/${feature.id}`, feature.name);
        }
    }
    return result;
}

/** Whole words, so cleaning up "ZZ test lane-1" leaves "ZZ test lane-10" alone. */
function matches(name: string, prefix: string): boolean {
    return name.startsWith(prefix) && !/^[\w-]/.test(name.slice(prefix.length));
}

function isExpanded(event: EventRow): boolean {
    return event.recurring_event_id !== null && event.id.startsWith(`${event.recurring_event_id}_`);
}
