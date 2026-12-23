import { ApiError, type EventCreate, type TaskCreate } from "@nexus/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { agendaWindow } from "../lib/agenda";
import { SNAPSHOT_VERSION, type Snapshot } from "../lib/snapshot";
import { parseEvent, parseTask } from "../lib/types";
import { loadSnapshot, saveSnapshot } from "./storage";

// loading: no answer from the backend yet. offline: the last fetch couldn't
// reach it, so the agenda shows the stored snapshot and writes are blocked.
export type Connection = "loading" | "online" | "offline";

const POLL_MS = 60_000;
// How long an error toast stays up.
const ERROR_MS = 6_000;

type CheckOff = { id: string; status: "todo" | "complete" };

// `rows` with `row` in place of its older version, or added at the end.
const upsert = <T extends { id: string }>(rows: T[], row: T): T[] =>
    rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row];

const isUnreachable = (err: unknown): boolean => err instanceof ApiError && err.status === null;
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function useAgendaData() {
    // What the backend last confirmed, and the offline copy.
    const [snapshot, setSnapshot] = useState<Snapshot | null>(loadSnapshot);
    // Check-offs still being saved, oldest first: shown on top of the snapshot, so a
    // fetch meanwhile doesn't undo them on screen, and dropping one rolls it back.
    const [pending, setPending] = useState<readonly CheckOff[]>([]);
    const [connection, setConnection] = useState<Connection>("loading");
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Bumped when a write settles; a fetch that was under way is dropped and
    // redone so it can't put back rows from before the write.
    const writeSeq = useRef(0);
    const inFlight = useRef<Promise<void> | null>(null);
    // Each task's last check-off. The next one waits for it, so they're saved in the
    // order they were tapped.
    const lastCheckOff = useRef(new Map<string, Promise<unknown>>());

    // Applies a server-confirmed change and keeps it as the offline copy.
    const commit = useCallback((update: (s: Snapshot) => Snapshot) => {
        setSnapshot((prev) => {
            if (!prev) return prev;
            const next = update(prev);
            saveSnapshot(next);
            return next;
        });
    }, []);

    const refresh = useCallback((): Promise<void> => {
        if (inFlight.current) return inFlight.current;
        const run = async (): Promise<void> => {
            for (;;) {
                const seq = writeSeq.current;
                const { start, end } = agendaWindow(new Date());
                try {
                    const [tasks, events, projects] = await Promise.all([
                        api.listTasks(),
                        api.listEvents({ start: start.toISOString(), end: end.toISOString() }),
                        api.listProjects(),
                    ]);
                    if (seq !== writeSeq.current) continue;
                    const next: Snapshot = {
                        version: SNAPSHOT_VERSION,
                        fetchedAt: new Date().toISOString(),
                        tasks,
                        events,
                        hiddenProjectIds: projects.filter((p) => !p.show_tasks_in_main_view).map((p) => p.id),
                    };
                    setSnapshot(next);
                    saveSnapshot(next);
                    setConnection("online");
                } catch (err) {
                    if (isUnreachable(err)) setConnection("offline");
                    else {
                        // Reached the backend, which refused: still online.
                        setConnection("online");
                        setError(messageOf(err));
                    }
                }
                return;
            }
        };
        const promise = run().finally(() => {
            inFlight.current = null;
        });
        inFlight.current = promise;
        return promise;
    }, []);

    useEffect(() => {
        const refreshIfVisible = () => {
            if (document.visibilityState === "visible") refresh();
        };
        refresh();
        const timer = setInterval(refreshIfVisible, POLL_MS);
        document.addEventListener("visibilitychange", refreshIfVisible);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", refreshIfVisible);
        };
    }, [refresh]);

    useEffect(() => {
        if (!error) return;
        const timer = setTimeout(() => setError(null), ERROR_MS);
        return () => clearTimeout(timer);
    }, [error]);

    const pullToRefresh = useCallback(async () => {
        setRefreshing(true);
        await refresh();
        setRefreshing(false);
    }, [refresh]);

    // A write that failed: unreachable means we just went offline.
    const writeFailed = useCallback((what: string, err: unknown) => {
        if (isUnreachable(err)) setConnection("offline");
        setError(`${what}: ${messageOf(err)}`);
    }, []);

    const canWrite = connection === "online";

    const setTaskComplete = useCallback(
        async (id: string, complete: boolean) => {
            if (!canWrite) return;
            const edit: CheckOff = { id, status: complete ? "complete" : "todo" };
            setPending((prev) => [...prev, edit]);
            try {
                const previous = lastCheckOff.current.get(id) ?? Promise.resolve();
                const saving = previous.then(() => api.updateTask(id, { status: edit.status }));
                lastCheckOff.current.set(
                    id,
                    saving.catch(() => {}),
                );
                const task = await saving;
                commit((s) => ({ ...s, tasks: upsert(s.tasks, task) }));
            } catch (err) {
                writeFailed(complete ? "Couldn't complete task" : "Couldn't reopen task", err);
            } finally {
                writeSeq.current++;
                setPending((prev) => prev.filter((e) => e !== edit));
            }
        },
        [canWrite, commit, writeFailed],
    );

    // Resolve to whether the row was created, so a form can stay open on failure.
    const createTask = useCallback(
        async (body: TaskCreate): Promise<boolean> => {
            if (!canWrite) return false;
            try {
                const task = await api.createTask(body);
                commit((s) => ({ ...s, tasks: upsert(s.tasks, task) }));
                return true;
            } catch (err) {
                writeFailed("Couldn't add task", err);
                return false;
            } finally {
                writeSeq.current++;
            }
        },
        [canWrite, commit, writeFailed],
    );

    const createEvent = useCallback(
        async (body: EventCreate): Promise<boolean> => {
            if (!canWrite) return false;
            try {
                const event = await api.createEvent(body);
                commit((s) => ({ ...s, events: upsert(s.events, event) }));
                return true;
            } catch (err) {
                writeFailed("Couldn't add event", err);
                return false;
            } finally {
                writeSeq.current++;
            }
        },
        [canWrite, commit, writeFailed],
    );

    const tasks = useMemo(() => {
        const status = new Map(pending.map((e) => [e.id, e.status]));
        return (snapshot?.tasks ?? []).map((t) => parseTask({ ...t, status: status.get(t.id) ?? t.status }));
    }, [snapshot, pending]);
    const events = useMemo(() => (snapshot ? snapshot.events.map(parseEvent) : []), [snapshot]);
    const hiddenProjectIds = useMemo(() => new Set(snapshot?.hiddenProjectIds ?? []), [snapshot]);
    const fetchedAt = useMemo(() => (snapshot ? new Date(snapshot.fetchedAt) : null), [snapshot]);

    return {
        tasks,
        events,
        hiddenProjectIds,
        fetchedAt,
        hasData: snapshot !== null,
        connection,
        canWrite,
        refreshing,
        error,
        dismissError: useCallback(() => setError(null), []),
        refresh,
        pullToRefresh,
        setTaskComplete,
        createTask,
        createEvent,
    };
}
