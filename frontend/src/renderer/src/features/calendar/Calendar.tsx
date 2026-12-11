import { useEffect, useEffectEvent, useMemo, useState } from "react";
import "@renderer/components/button.css";
import "@renderer/components/select.css";
import "./dayHeader.css";
import "./calendar.css";
import { useEvents } from "@renderer/features/calendar/useEvents";
import NewEventPopover from "@renderer/features/calendar/NewEventPopover";
import MonthView from "@renderer/features/calendar/MonthView";
import WeekView from "@renderer/features/calendar/WeekView";
import { useTasks } from "@renderer/features/tasks/useTasks";
import { useProjects } from "@renderer/features/projects/useProjects";
import useNow from "@renderer/hooks/useNow";
import useReportError from "@renderer/hooks/useReportError";
import { PopoverAnchor } from "@renderer/hooks/usePopoverPosition";
import { DateRange, DueTask, NewEventDraft } from "@renderer/types";
import { addDays, addMinutes, calendarDaysBetween, formatMonthSpan, startOfDay, startOfWeek } from "@renderer/lib/time";
import { roundUpToQuarterHour, tasksByEventId } from "@renderer/lib/timeBlocks";
import { DEFAULT_EVENT_MINUTES, POPOVER_GAP } from "@renderer/features/calendar/constants";

const BUFFER_DAYS = 7;

type ViewType = "DAY" | "WEEK" | "MONTH";

// Keys belong to whatever has focus, or to an open dialog/popover.
function shortcutsBlocked(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return true;
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName))) return true;
    return document.querySelector('[role="dialog"]') !== null;
}

function Calendar(): React.JSX.Element {
    const now = useNow();
    // Local midnight; for week view, any day of the shown week.
    const [focusedDay, setFocusedDay] = useState<Date>(() => startOfDay(new Date()));
    const [viewType, setViewType] = useState<ViewType>("WEEK");
    // Day columns in the time grid.
    const dayCount = viewType === "DAY" ? 1 : 7;
    const { events, addEvent, setRange } = useEvents();
    const { tasks } = useTasks();
    const { projects } = useProjects();
    const reportError = useReportError();
    // An all-day popover's start/end are local midnights (end after the last day).
    const [popover, setPopover] = useState<{ anchor: PopoverAnchor; start: Date; end: Date; allDay: boolean } | null>(
        null,
    );
    // Live values of the new-event popover, previewed on the grid.
    const [eventDraft, setEventDraft] = useState<NewEventDraft | null>(null);

    const year = focusedDay.getFullYear();
    const month = focusedDay.getMonth();

    const monthGrid = useMemo(() => {
        const firstOfMonth = new Date(year, month, 1);
        const lastOfMonth = new Date(year, month + 1, 0);
        const gridStart = addDays(firstOfMonth, -firstOfMonth.getDay());
        const gridEnd = addDays(lastOfMonth, 6 - lastOfMonth.getDay());
        const cells: Date[] = [];
        for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) cells.push(d);
        return { gridStart, gridEnd, cells };
    }, [year, month]);

    // The window the user can actually see.
    const visible = useMemo<DateRange>(() => {
        if (viewType === "MONTH") {
            return { start: monthGrid.gridStart, end: addDays(monthGrid.gridEnd, 1) };
        }
        const start = viewType === "DAY" ? focusedDay : startOfWeek(focusedDay);
        return { start, end: addDays(start, viewType === "DAY" ? 1 : 7) };
    }, [viewType, focusedDay, monthGrid]);
    const rangeStart = visible.start;

    // What we ask the server for: visible ± one buffer period, so the next
    // nav step usually renders from memory while the refetch confirms it.
    // setRange ignores a value-equal range, so recomputing this is harmless.
    const fetchWindow = useMemo<DateRange>(
        () => ({
            start: addDays(visible.start, -BUFFER_DAYS),
            end: addDays(visible.end, BUFFER_DAYS),
        }),
        [visible],
    );

    useEffect(() => {
        setRange(fetchWindow);
    }, [fetchWindow, setRange]);

    const linkedTasks = useMemo(() => tasksByEventId(tasks), [tasks]);

    // Due tasks in the visible days. Completed/cancelled stay visible; tasks
    // of projects hidden from the main view don't.
    const dueTasks = useMemo(() => {
        const hiddenProjectIds = new Set(projects.filter((p) => !p.show_tasks_in_main_view).map((p) => p.id));
        return tasks
            .filter(
                (t): t is DueTask =>
                    t.due_at !== null &&
                    t.due_at.getTime() >= visible.start.getTime() &&
                    t.due_at.getTime() < visible.end.getTime() &&
                    (t.project_id === null || !hiddenProjectIds.has(t.project_id)),
            )
            .toSorted((a, b) => a.due_at.getTime() - b.due_at.getTime() || a.title.localeCompare(b.title));
    }, [tasks, projects, visible]);

    const step = (dir: 1 | -1) => {
        setFocusedDay((prev) =>
            viewType === "MONTH"
                ? new Date(prev.getFullYear(), prev.getMonth() + dir, 1)
                : addDays(prev, dir * dayCount),
        );
    };

    // Day view of `day` (a month cell's date or "+N more").
    const openDay = (day: Date) => {
        setFocusedDay(day);
        setViewType("DAY");
    };

    // Reads the clock rather than `now`, which can be up to a minute stale.
    const goToday = () => {
        setFocusedDay(startOfDay(new Date()));
    };

    const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
        if (shortcutsBlocked(e)) return;
        if (e.key === "ArrowLeft") step(-1);
        else if (e.key === "ArrowRight") step(1);
        else if (e.key === "d") setViewType("DAY");
        else if (e.key === "w") setViewType("WEEK");
        else if (e.key === "m") setViewType("MONTH");
        else if (e.key === "t") goToday();
    });

    useEffect(() => {
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    const openNewEvent = (start: Date, end: Date, allDay: boolean, anchor: PopoverAnchor) => {
        setPopover({ anchor, start, end, allDay });
    };

    const handleNewEventButton = (e: React.MouseEvent<HTMLButtonElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const start = roundUpToQuarterHour(new Date());
        openNewEvent(start, addMinutes(start, DEFAULT_EVENT_MINUTES), false, {
            x: rect.left,
            y: rect.bottom + POPOVER_GAP,
        });
    };

    const closePopover = () => {
        setPopover(null);
        setEventDraft(null);
    };

    const handlePopoverSave = (draft: NewEventDraft) => {
        addEvent(draft).catch((err) => reportError("Couldn't create event", err));
        closePopover();
    };

    const isToday = (d: Date) => calendarDaysBetween(d, now) === 0;

    // Month view names its month even though the grid shows edge days of others.
    const monthLabel =
        viewType === "MONTH"
            ? formatMonthSpan(focusedDay, focusedDay)
            : formatMonthSpan(rangeStart, addDays(rangeStart, dayCount - 1));

    return (
        <div id="calendar-container">
            <div id="calendar-header">
                <div className="header-left">
                    <button className="btn btn-primary new-event-button" onClick={handleNewEventButton}>
                        + New Event
                    </button>
                    <button className="today-button" onClick={goToday}>
                        Today
                    </button>
                    <div className="nav-group">
                        <button className="nav-button" aria-label="Previous" onClick={() => step(-1)}>
                            ‹
                        </button>
                        <button className="nav-button" aria-label="Next" onClick={() => step(1)}>
                            ›
                        </button>
                    </div>
                    <span className="month-year-label">{monthLabel}</span>
                </div>
                <div className="select-wrap">
                    <select
                        className="select view-select"
                        aria-label="View"
                        value={viewType}
                        onChange={(e) => setViewType(e.target.value as ViewType)}
                    >
                        <option value="DAY">Day</option>
                        <option value="WEEK">Week</option>
                        <option value="MONTH">Month</option>
                    </select>
                </div>
            </div>
            {viewType === "MONTH" ? (
                <MonthView
                    cells={monthGrid.cells}
                    month={month}
                    events={events}
                    dueTasks={dueTasks}
                    linkedTasks={linkedTasks}
                    isToday={isToday}
                    onOpenDay={openDay}
                />
            ) : (
                <WeekView
                    rangeStart={rangeStart}
                    dayCount={dayCount}
                    events={events}
                    dueTasks={dueTasks}
                    linkedTasks={linkedTasks}
                    now={now}
                    eventDraft={eventDraft}
                    onCreate={openNewEvent}
                />
            )}
            {popover && (
                <NewEventPopover
                    key={`${popover.start.getTime()}:${popover.end.getTime()}:${popover.allDay}`}
                    anchor={popover.anchor}
                    initialStart={popover.start}
                    initialEnd={popover.end}
                    initialAllDay={popover.allDay}
                    onSave={handlePopoverSave}
                    onClose={closePopover}
                    onDraftChange={setEventDraft}
                />
            )}
        </div>
    );
}

export default Calendar;
