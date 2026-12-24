import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import * as eventsApi from "@renderer/features/calendar/events.api";
import { EventUpdate } from "@renderer/features/calendar/events.api";
import { CalendarEvent, DateRange, NewEventDraft, RecurrenceScope } from "@renderer/types";
import useNow from "@renderer/hooks/useNow";
import useReportError from "@renderer/hooks/useReportError";
import { sameSet } from "@renderer/lib/collections";

type EventsContextValue = {
    events: CalendarEvent[];
    setRange: (next: DateRange) => void;
    // Resolves to the created row.
    addEvent: (draft: NewEventDraft) => Promise<CalendarEvent>;
    // Optimistic; roll back and rethrow on failure. `scope` is required for
    // occurrences of a series (recurring_event_id set).
    updateEvent: (event: CalendarEvent, data: EventUpdate, scope?: RecurrenceScope) => Promise<void>;
    deleteEvent: (event: CalendarEvent, scope?: RecurrenceScope) => Promise<void>;
};

const EventsContext = createContext<EventsContextValue | null>(null);

type Occurrence = { masterId: string; originalStart: Date; scope: RecurrenceScope };

// Occurrences of a series (recurring_event_id set) have virtual or override
// ids and must only ever hit the occurrence endpoints, with the scope the
// user picked. Returns null for plain events; throws — before any optimistic
// change — if an occurrence arrives without a scope.
function occurrenceOf(event: CalendarEvent, scope: RecurrenceScope | undefined): Occurrence | null {
    if (!event.recurring_event_id) return null;
    if (!scope) throw new Error(`Recurring occurrence ${event.id} needs an edit scope`);
    if (!event.original_start_at) throw new Error(`Recurring occurrence ${event.id} has no original start`);
    return { masterId: event.recurring_event_id, originalStart: event.original_start_at, scope };
}

export function EventsProvider({ children }: { children: ReactNode }) {
    const [events, setEvents] = useState<CalendarEvent[]>([]);
    const [range, setRangeState] = useState<DateRange | null>(null);
    const now = useNow(15000);
    const reportError = useReportError();

    // Idempotent by value: a consumer may call this on every render without
    // producing a new state object, so the fetch effect below stays stable.
    const setRange = useCallback((next: DateRange) => {
        setRangeState((prev) =>
            prev && prev.start.getTime() === next.start.getTime() && prev.end.getTime() === next.end.getTime()
                ? prev
                : next,
        );
    }, []);

    // Every fetch takes a sequence number; only the newest one, for the range
    // that is still current, may write state. Stops a slow poll or a refetch for
    // a range the user has navigated away from from clobbering newer data.
    // Mutations bump it too, so a poll that read pre-mutation rows can't land
    // on top of the mutation's result.
    const rangeRef = useRef<DateRange | null>(null);
    const fetchSeqRef = useRef(0);
    // Set by a post-mutation refetch: the next fetch that writes state replaces
    // it outright, since sameSet (id + updated_at) can't see a failed optimistic
    // edit. Sticky, so a poll that supersedes the refetch replaces too.
    const forceReplaceRef = useRef(false);
    // Optimistic edits still being saved. A fetch meanwhile brings the rows without
    // them, so it applies them again.
    const pendingRef = useRef(new Set<(prev: CalendarEvent[]) => CalendarEvent[]>());

    const loadRange = useCallback(async () => {
        const target = rangeRef.current;
        // null = nothing visible yet — never fetch unbounded
        if (!target) return;
        const seq = ++fetchSeqRef.current;
        const fetched = await eventsApi.getEvents(target.start, target.end);
        if (seq !== fetchSeqRef.current || target !== rangeRef.current) return;
        const fresh = [...pendingRef.current].reduce((prev, edit) => edit(prev), fetched);
        const force = forceReplaceRef.current;
        forceReplaceRef.current = false;
        setEvents((prev) => (!force && sameSet(fresh, prev) ? prev : fresh));
    }, []);

    useEffect(() => {
        rangeRef.current = range;
        loadRange().catch((err) => reportError("Couldn't refresh the calendar", err));
    }, [now, range, loadRange, reportError]);

    const refetch = useCallback(() => {
        forceReplaceRef.current = true;
        return loadRange();
    }, [loadRange]);

    // Refetch after a mutation that went through: a failure is reported, not
    // thrown, so the mutation's promise reflects only the mutation.
    const resync = useCallback(
        () => refetch().catch((err) => reportError("Couldn't refresh the calendar", err)),
        [refetch, reportError],
    );

    // Undo an optimistic update/delete of `event` (the pre-change row).
    const restore = useCallback((event: CalendarEvent) => {
        setEvents((prev) =>
            prev.some((e) => e.id === event.id) ? prev.map((e) => (e.id === event.id ? event : e)) : [...prev, event],
        );
    }, []);

    const addEvent = useCallback(
        async (draft: NewEventDraft) => {
            const created = await eventsApi.addEvent(draft);
            // Not awaited: callers get the row as soon as it exists (a time
            // block links its task right away); the poll picks it up otherwise.
            resync();
            return created;
        },
        [resync],
    );

    // Applies `optimistic` to state, then sends the change: a plain event's
    // with `plain` (putting the old row back on failure), an occurrence's with
    // `occurrence`. One occurrence edit can reshape many instances, so the
    // window is resynced afterwards — on failure too, to roll back (or the old
    // row put back if even that fails) — and the original error rethrown.
    const mutate = useCallback(
        async (
            event: CalendarEvent,
            scope: RecurrenceScope | undefined,
            optimistic: (prev: CalendarEvent[]) => CalendarEvent[],
            plain: () => Promise<unknown>,
            occurrence: (occ: Occurrence) => Promise<unknown>,
        ): Promise<void> => {
            const occ = occurrenceOf(event, scope);
            fetchSeqRef.current++;
            pendingRef.current.add(optimistic);
            setEvents(optimistic);
            try {
                await (occ ? occurrence(occ) : plain()).finally(() => pendingRef.current.delete(optimistic));
            } catch (err) {
                if (occ) await refetch().catch(() => restore(event));
                else restore(event);
                throw err;
            }
            fetchSeqRef.current++;
            if (occ) await resync();
        },
        [refetch, resync, restore],
    );

    const updateEvent = useCallback(
        async (event: CalendarEvent, data: EventUpdate, scope?: RecurrenceScope): Promise<void> => {
            await mutate(
                event,
                scope,
                (prev) => prev.map((e) => (e.id === event.id ? { ...e, ...data } : e)),
                () => eventsApi.updateEvent(event.id, data),
                (o) => eventsApi.updateOccurrence(o.masterId, o.originalStart, o.scope, data),
            );
            // Adding/removing an rrule turns a plain row into (or out of) a series
            // whose instances have different ids — resync rather than wait for the poll.
            if (!event.recurring_event_id && "rrule" in data) await resync();
        },
        [mutate, resync],
    );

    const deleteEvent = useCallback(
        (event: CalendarEvent, scope?: RecurrenceScope): Promise<void> =>
            mutate(
                event,
                scope,
                (prev) => prev.filter((e) => e.id !== event.id),
                () => eventsApi.deleteEvent(event.id),
                (o) => eventsApi.deleteOccurrence(o.masterId, o.originalStart, o.scope),
            ),
        [mutate],
    );

    const value = useMemo(
        () => ({ events, setRange, addEvent, updateEvent, deleteEvent }),
        [events, setRange, addEvent, updateEvent, deleteEvent],
    );

    return <EventsContext.Provider value={value}>{children}</EventsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- provider and hook share the private context; HMR reloads this file fully
export function useEvents(): EventsContextValue {
    const ctx = useContext(EventsContext);
    if (!ctx) throw new Error("useEvents must be used within EventsProvider");
    return ctx;
}
