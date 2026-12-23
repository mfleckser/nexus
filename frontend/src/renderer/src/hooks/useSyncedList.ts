import { useCallback, useRef, useState } from "react";
import useLatest from "@renderer/hooks/useLatest";
import { replaceIfNewer, sameSet, upsertById } from "@renderer/lib/collections";

type Row = { id: string; updated_at: Date };

// A server list that the caller polls with `refresh`, with optimistic edits.
export default function useSyncedList<T extends Row>(load: () => Promise<T[]>) {
    const [rows, setRows] = useState<T[]>([]);
    const rowsRef = useLatest(rows);
    // Only the newest load may write state; mutations bump this too, so a load that
    // read pre-mutation rows can't land on top of the mutation's result.
    const seqRef = useRef(0);
    // Set after a failed mutation: the next load replaces state outright, since
    // sameSet (id + updated_at) can't see a rolled-back edit as out of sync.
    const forceRef = useRef(false);
    // Optimistic edits still being saved. A load meanwhile brings the rows without
    // them, so it applies them again.
    const pendingRef = useRef(new Set<(prev: T[]) => T[]>());

    const refresh = useCallback(async () => {
        const seq = ++seqRef.current;
        const force = forceRef.current;
        const loaded = await load();
        if (seq !== seqRef.current) return;
        const fresh = [...pendingRef.current].reduce((prev, edit) => edit(prev), loaded);
        if (force) forceRef.current = false;
        setRows((prev) => (!force && sameSet(fresh, prev) ? prev : fresh));
    }, [load]);

    // Applies `optimistic` (if any), then awaits `call`. On failure puts row `id`
    // back as it was, resyncs and rethrows.
    const mutate = useCallback(
        async <R>(id: string, optimistic: ((prev: T[]) => T[]) | null, call: () => Promise<R>): Promise<R> => {
            const before = rowsRef.current.find((r) => r.id === id);
            seqRef.current++;
            if (optimistic) {
                pendingRef.current.add(optimistic);
                setRows(optimistic);
            }
            try {
                const result = await call().finally(() => optimistic && pendingRef.current.delete(optimistic));
                seqRef.current++;
                return result;
            } catch (err) {
                if (before) setRows((prev) => upsertById(prev, before));
                forceRef.current = true;
                refresh().catch(() => {});
                throw err;
            }
        },
        [rowsRef, refresh],
    );

    // Appends the row `call` creates.
    const add = useCallback(async (call: () => Promise<T>): Promise<T> => {
        const created = await call();
        seqRef.current++;
        setRows((prev) => upsertById(prev, created));
        return created;
    }, []);

    // Applies `edit` to row `id` right away (if given), then swaps in the saved row
    // `call` resolves to.
    const update = useCallback(
        async (id: string, call: () => Promise<T>, edit?: (row: T) => T) => {
            const optimistic = edit ? (prev: T[]) => prev.map((r) => (r.id === id ? edit(r) : r)) : null;
            const saved = await mutate(id, optimistic, call);
            setRows((prev) => replaceIfNewer(prev, saved));
        },
        [mutate],
    );

    // Drops row `id` right away, then awaits `call`.
    const remove = useCallback(
        async (id: string, call: () => Promise<unknown>) => {
            await mutate(id, (prev) => prev.filter((r) => r.id !== id), call);
        },
        [mutate],
    );

    return { rows, refresh, add, update, remove };
}
