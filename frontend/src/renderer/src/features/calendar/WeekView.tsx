import { Fragment, useMemo, useRef, useState } from "react";
import EventChip, { EventDraftPreview } from "@renderer/features/calendar/EventChip";
import AllDayChip, { AllDayDraftPreview } from "@renderer/features/calendar/AllDayChip";
import TaskPin from "@renderer/features/calendar/TaskPin";
import { PopoverAnchor } from "@renderer/hooks/usePopoverPosition";
import { isDismissableOpen } from "@renderer/hooks/useDismiss";
import useWindowDrag from "@renderer/hooks/useWindowDrag";
import { CalendarEvent, DueTask, NewEventDraft, Task } from "@renderer/types";
import {
    addDays,
    addMinutes,
    atMinutes,
    browserTimeZone,
    calendarDaysBetween,
    DAY_NAMES,
    minutesIntoDay,
    MINUTES_PER_DAY,
} from "@renderer/lib/time";
import { layoutDaysWithMarkers, overlapsRange } from "@renderer/lib/eventLayout";
import { tasksForEvent } from "@renderer/lib/timeBlocks";
import { allDayTimes, layoutDayBars } from "@renderer/lib/allDay";
import {
    ALL_DAY_ROW_PX,
    DEFAULT_EVENT_MINUTES,
    EVENT_HEADER_PX,
    POPOVER_GAP,
    PX_PER_HOUR,
    PX_PER_MIN,
    SLOT_MINUTES,
    TASK_PIN_HEIGHT,
} from "@renderer/features/calendar/constants";
import { clamp, clampedDayColumn, pastDragThreshold } from "@renderer/features/calendar/drag";

// Space (px) below the all-day row's bars: room to click and create.
const ALL_DAY_PAD_PX = 6;
const SLOTS_PER_DAY = MINUTES_PER_DAY / SLOT_MINUTES;

// The time grid opens at 8 AM, nudged up so the "8 AM" label isn't clipped.
const INITIAL_SCROLL_HOUR = 8;
const INITIAL_SCROLL_MARGIN = 8;

// Stable ref callback, so it runs only when the grid mounts (first render, or
// switching back from month view), not on every render.
function scrollToInitialHour(el: HTMLDivElement | null): void {
    if (el) el.scrollTop = INITIAL_SCROLL_HOUR * PX_PER_HOUR - INITIAL_SCROLL_MARGIN;
}

// In-progress drag-to-create, in grid slots of SLOT_MINUTES.
type CreateDrag = {
    dayIndex: number;
    anchorSlot: number;
    pointerSlot: number;
    // Pointer travel past DRAG_THRESHOLD; a plain click creates a default-length event.
    moved: boolean;
    press: { x: number; y: number };
};

// The slot range a drag covers, inclusive of both ends, in either direction.
function dragMinutes(drag: CreateDrag): { startMin: number; duration: number } {
    if (!drag.moved) return { startMin: drag.anchorSlot * SLOT_MINUTES, duration: DEFAULT_EVENT_MINUTES };
    const first = Math.min(drag.anchorSlot, drag.pointerSlot);
    const last = Math.max(drag.anchorSlot, drag.pointerSlot);
    return { startMin: first * SLOT_MINUTES, duration: (last - first + 1) * SLOT_MINUTES };
}

// In-progress drag-to-create across the all-day row, in day columns.
type AllDayDrag = { anchorDay: number; pointerDay: number };

// The day columns an all-day drag covers, in either direction.
const dragDays = (drag: AllDayDrag): { first: number; last: number } => ({
    first: Math.min(drag.anchorDay, drag.pointerDay),
    last: Math.max(drag.anchorDay, drag.pointerDay),
});

const formatHour = (hour: number) => {
    if (hour === 0) return "";
    const h = hour % 12 || 12;
    return `${h} ${hour >= 12 ? "PM" : "AM"}`;
};

type WeekViewProps = {
    // Local midnight of the first day, and the day columns (7 in week view, 1 in day view).
    rangeStart: Date;
    dayCount: number;
    events: CalendarEvent[];
    // Due tasks in the shown days.
    dueTasks: DueTask[];
    // Time-blocked tasks by event_id (tasksByEventId).
    linkedTasks: Map<string, Task[]>;
    now: Date;
    // The new-event popover's live values, previewed on the grid.
    eventDraft: NewEventDraft | null;
    // Open the new-event popover for [start, end) (all-day: local midnights)
    // at `anchor`, after a click or drag on the grid or the all-day row.
    onCreate: (start: Date, end: Date, allDay: boolean, anchor: PopoverAnchor) => void;
};

// Day and week view: the all-day row over a time grid of day columns.
// Click or drag on either to create an event.
function WeekView({
    rangeStart,
    dayCount,
    events,
    dueTasks,
    linkedTasks,
    now,
    eventDraft,
    onCreate,
}: WeekViewProps): React.JSX.Element {
    const [createDrag, setCreateDrag] = useState<CreateDrag | null>(null);
    const [allDayDrag, setAllDayDrag] = useState<AllDayDrag | null>(null);
    const overlayRef = useRef<HTMLDivElement>(null);
    const allDayRef = useRef<HTMLDivElement>(null);

    const gridDays = useMemo(
        () => Array.from({ length: dayCount }, (_, i) => addDays(rangeStart, i)),
        [rangeStart, dayCount],
    );

    // Per-day slices of every shown timed event, and a pin per due task,
    // laid out in columns: pins at their due time, beside each other and
    // beside any event title they'd cover.
    const { segments, markers: taskPins } = useMemo(
        () =>
            layoutDaysWithMarkers(
                events.filter((e) => !e.all_day && overlapsRange(e, rangeStart, addDays(rangeStart, dayCount))),
                dueTasks.map((task) => ({ item: task, at: task.due_at })),
                rangeStart,
                dayCount,
                { markerMinutes: TASK_PIN_HEIGHT / PX_PER_MIN, headerMinutes: EVENT_HEADER_PX / PX_PER_MIN },
            ),
        [events, dueTasks, rangeStart, dayCount],
    );

    // All-day events as bars across the all-day row.
    const allDayLayout = useMemo(
        () =>
            layoutDayBars(
                events.filter((e) => e.all_day),
                rangeStart,
                dayCount,
            ),
        [events, rangeStart, dayCount],
    );

    // Grid slot under the pointer's y, clamped to the day.
    const slotAt = (clientY: number): number => {
        const rect = overlayRef.current?.getBoundingClientRect();
        if (!rect) return 0;
        return clamp(Math.floor((clientY - rect.top) / PX_PER_MIN / SLOT_MINUTES), 0, SLOTS_PER_DAY - 1);
    };

    const handleSlotMouseDown = (day: number) => (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault(); // no text selection while dragging
        // This press is closing an open popover; the next one creates.
        if (isDismissableOpen()) return;
        const slot = slotAt(e.clientY);
        setCreateDrag({
            dayIndex: day,
            anchorSlot: slot,
            pointerSlot: slot,
            moved: false,
            press: { x: e.clientX, y: e.clientY },
        });
    };

    function onCreateDragMove(e: MouseEvent): void {
        setCreateDrag(
            (prev) =>
                prev && {
                    ...prev,
                    pointerSlot: slotAt(e.clientY),
                    moved: prev.moved || pastDragThreshold(prev.press, e),
                },
        );
    }

    function onCreateDragEnd(): void {
        const drag = createDrag;
        setCreateDrag(null);
        const rect = overlayRef.current?.getBoundingClientRect();
        if (!drag || !rect) return;
        const { startMin, duration } = dragMinutes(drag);
        const colWidth = rect.width / dayCount;
        const start = atMinutes(addDays(rangeStart, drag.dayIndex), startMin);
        onCreate(start, addMinutes(start, duration), false, {
            x: rect.left + (drag.dayIndex + 1) * colWidth + POPOVER_GAP,
            y: rect.top + startMin * PX_PER_MIN,
            flipX: rect.left + drag.dayIndex * colWidth - POPOVER_GAP,
        });
    }

    useWindowDrag(createDrag !== null, onCreateDragMove, onCreateDragEnd);

    // Day column of the all-day row under clientX, clamped to the row.
    const allDayColumnAt = (clientX: number): number => {
        const rect = allDayRef.current?.getBoundingClientRect();
        return rect ? clampedDayColumn(clientX, rect, dayCount) : 0;
    };

    const handleAllDayMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        if (isDismissableOpen()) return;
        const day = allDayColumnAt(e.clientX);
        setAllDayDrag({ anchorDay: day, pointerDay: day });
    };

    function onAllDayDragMove(e: MouseEvent): void {
        setAllDayDrag((prev) => prev && { ...prev, pointerDay: allDayColumnAt(e.clientX) });
    }

    // A click makes a one-day event; a drag spans the days it crossed.
    function onAllDayDragEnd(): void {
        const drag = allDayDrag;
        setAllDayDrag(null);
        const rect = allDayRef.current?.getBoundingClientRect();
        if (!drag || !rect) return;
        const { first, last } = dragDays(drag);
        const colWidth = rect.width / dayCount;
        const { start_at, end_at } = allDayTimes(addDays(rangeStart, first), addDays(rangeStart, last));
        onCreate(start_at, end_at, true, {
            x: rect.left + (last + 1) * colWidth + POPOVER_GAP,
            y: rect.top,
            flipX: rect.left + first * colWidth - POPOVER_GAP,
        });
    }

    useWindowDrag(allDayDrag !== null, onAllDayDragMove, onAllDayDragEnd);

    // While dragging, the preview follows the drag; afterwards, the popover's form.
    let previewDraft = eventDraft;
    if (createDrag) {
        const { startMin, duration } = dragMinutes(createDrag);
        const start = atMinutes(addDays(rangeStart, createDrag.dayIndex), startMin);
        previewDraft = {
            title: "",
            description: "",
            start_at: start,
            end_at: addMinutes(start, duration),
            all_day: false,
            category: "",
        };
    } else if (allDayDrag) {
        const { first, last } = dragDays(allDayDrag);
        previewDraft = {
            title: "",
            description: "",
            ...allDayTimes(addDays(rangeStart, first), addDays(rangeStart, last)),
            all_day: true,
            category: "",
        };
    }

    // An all-day draft's bar (its midnights are local), drawn below the events.
    const allDayDraftBar = previewDraft?.all_day
        ? layoutDayBars([{ ...previewDraft, timezone: browserTimeZone() }], rangeStart, dayCount).bars[0]
        : undefined;
    const allDayRows = Math.max(1, allDayLayout.rows + (allDayDraftBar ? 1 : 0));

    const nowDayIndex = calendarDaysBetween(rangeStart, now);
    const nowLineStyle: React.CSSProperties = {
        left: `${(nowDayIndex * 100) / dayCount}%`,
        top: minutesIntoDay(now) * PX_PER_MIN,
    };

    return (
        <div id="week-container" style={{ ["--day-count" as string]: dayCount }}>
            <div className="gutter-spacer" />
            <div className="header-container">
                {gridDays.map((d, i) => (
                    <div key={d.getTime()} className={`day-header${i === nowDayIndex ? " today-header" : ""}`}>
                        <span className="day-name">{DAY_NAMES[d.getDay()]}</span>
                        <span className="date-num">{d.getDate()}</span>
                    </div>
                ))}
            </div>
            <div className="gutter-spacer all-day-gutter" />
            <div
                className="all-day-container"
                ref={allDayRef}
                style={{
                    height: allDayRows * ALL_DAY_ROW_PX + ALL_DAY_PAD_PX,
                    ["--all-day-row" as string]: `${ALL_DAY_ROW_PX}px`,
                }}
                onMouseDown={handleAllDayMouseDown}
            >
                {gridDays.map((d) => (
                    <div key={d.getTime()} className="all-day-cell" />
                ))}
                <div className="all-day-bars">
                    {allDayLayout.bars.map((bar) => (
                        <AllDayChip
                            key={bar.item.id}
                            bar={bar}
                            rangeStart={rangeStart}
                            dayCount={dayCount}
                            linkedTasks={tasksForEvent(linkedTasks, bar.item)}
                        />
                    ))}
                    {previewDraft && allDayDraftBar && (
                        <AllDayDraftPreview
                            title={previewDraft.title}
                            category={previewDraft.category}
                            startIndex={allDayDraftBar.startIndex}
                            span={allDayDraftBar.span}
                            row={allDayLayout.rows}
                            dayCount={dayCount}
                        />
                    )}
                </div>
            </div>
            <div className="day-events-scroll" ref={scrollToInitialHour}>
                <div className="day-events">
                    {[...Array(24).keys()].map((hour) => (
                        <Fragment key={hour}>
                            <div className="hour-label">{formatHour(hour)}</div>
                            {[...Array(dayCount).keys()].map((day) => (
                                <div key={day} className="hour-block" onMouseDown={handleSlotMouseDown(day)} />
                            ))}
                        </Fragment>
                    ))}
                    <div className="events-overlay" ref={overlayRef}>
                        {segments.map((segment) => (
                            <EventChip
                                key={`${segment.item.id}:${segment.dayIndex}`}
                                segment={segment}
                                dayCount={dayCount}
                                linkedTasks={tasksForEvent(linkedTasks, segment.item)}
                            />
                        ))}
                        {taskPins.map((pin) => (
                            <TaskPin key={pin.item.id} pin={pin} dayCount={dayCount} />
                        ))}
                        {previewDraft && !previewDraft.all_day && (
                            <EventDraftPreview draft={previewDraft} rangeStart={rangeStart} dayCount={dayCount} />
                        )}
                        {nowDayIndex >= 0 && nowDayIndex < dayCount && (
                            <div className="cursor-now" style={nowLineStyle}></div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

export default WeekView;
