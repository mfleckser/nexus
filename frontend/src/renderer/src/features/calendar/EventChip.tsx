import { useRef, useState } from "react";
import { CircleCheck, Repeat } from "lucide-react";
import { EventUpdate } from "@renderer/features/calendar/events.api";
import { CalendarEvent, NewEventDraft, Task } from "@renderer/types";
import useEventEditor from "@renderer/features/calendar/useEventEditor";
import { categoryColor } from "@renderer/features/calendar/categories";
import { EVENT_HEADER_PX, MIN_EVENT_MINUTES, PX_PER_MIN, SLOT_MINUTES } from "@renderer/features/calendar/constants";
import {
    addDays,
    atMinutes,
    calendarDaysBetween,
    formatTime as fmtTime,
    minutesIntoDay,
    MINUTES_PER_DAY,
    shiftDays,
} from "@renderer/lib/time";
import { describeRrule } from "@renderer/lib/rrule";
import { DaySegment, daySegment } from "@renderer/lib/eventLayout";
import { ChipPress, clamp, clampedDayColumn, snapTo, useChipDrag } from "@renderer/features/calendar/drag";

type ChipBox = { dayIndex: number; startMin: number; endMin: number };

function chipStyle(
    box: ChipBox,
    column: number,
    columns: number,
    dayCount: number,
    color: string,
): React.CSSProperties {
    return {
        width: `${100 / dayCount / columns}%`,
        height: (box.endMin - box.startMin) * PX_PER_MIN,
        left: `${((box.dayIndex + column / columns) * 100) / dayCount}%`,
        top: box.startMin * PX_PER_MIN,
        ["--chip-background" as string]: color,
    };
}

type EventChipProps = {
    // This chip's day slice of the event (multi-day events render one chip per day).
    segment: DaySegment<CalendarEvent>;
    // Day columns in the grid: 7 in week view, 1 in day view.
    dayCount: number;
    // Tasks this event is a time block for.
    linkedTasks: Task[];
};

function EventChip({ segment, dayCount, linkedTasks }: EventChipProps): React.JSX.Element {
    const event = segment.item;
    const chipRef = useRef<HTMLDivElement>(null);
    // Position in the grid (px) while the chip is dragged.
    const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null);
    // Snapped end (minutes into this segment's day) while resizing.
    const [resizeEndMin, setResizeEndMin] = useState<number | null>(null);
    // Dropped/resized times of a recurring occurrence, shown while the scope
    // prompt is open. Nothing is committed until a scope is chosen; Cancel
    // just clears this and the chip falls back to `event`.
    const [preview, setPreview] = useState<{ start: Date; end: Date } | null>(null);
    const { isOccurrence, popoverOpen, openPopover, requestUpdate, overlays } = useEventEditor(event, linkedTasks, () =>
        setPreview(null),
    );

    const eventMinutes = (event.end_at.getTime() - event.start_at.getTime()) / 60000;
    const singleDay = !segment.clippedStart && !segment.clippedEnd;

    // Where the chip sits: the pending preview's slice of the (shifted) day,
    // the live resize, or the segment itself.
    let box: ChipBox = segment;
    if (preview) {
        const days = calendarDaysBetween(event.start_at, preview.start);
        const day = addDays(segment.dayStart, days);
        const shifted = daySegment({ start_at: preview.start, end_at: preview.end }, 0, day, addDays(day, 1));
        if (shifted) box = { dayIndex: segment.dayIndex + days, startMin: shifted.startMin, endMin: shifted.endMin };
    } else if (resizeEndMin !== null) {
        box = { ...segment, endMin: resizeEndMin };
    }
    const shownStart = preview?.start ?? event.start_at;
    const shownEnd = preview?.end ?? (resizeEndMin !== null ? atMinutes(segment.dayStart, resizeEndMin) : event.end_at);

    const style = chipStyle(box, segment.column, segment.columns, dayCount, categoryColor(event.category));
    if (dragPos) Object.assign(style, { left: dragPos.left, top: dragPos.top, width: `${100 / dayCount}%` });

    // Task names worth a line of their own: not just the event's title again
    // (a time block is titled after its task by default).
    const taskLine = linkedTasks
        .filter((t) => t.title !== event.title)
        .map((t) => t.title)
        .join(", ");
    const allTasksDone =
        linkedTasks.length > 0 && linkedTasks.every((t) => t.status === "complete" || t.status === "cancelled");

    const compact = (box.endMin - box.startMin) * PX_PER_MIN < EVENT_HEADER_PX;

    // Drag/resize result. Only changed fields are sent; a drop back onto the
    // same slot sends nothing.
    function commitTimes(start: Date, end: Date): void {
        const data: EventUpdate = {};
        if (start.getTime() !== event.start_at.getTime()) data.start_at = start;
        if (end.getTime() !== event.end_at.getTime()) data.end_at = end;
        if (!Object.keys(data).length) return;
        // A series edited from this occurrence becomes timed like it (see timesUpdate).
        if (isOccurrence) data.all_day = false;
        if (isOccurrence) setPreview({ start, end });
        requestUpdate(data);
    }

    function openFromChip(): void {
        const rect = chipRef.current?.getBoundingClientRect();
        if (rect) openPopover(rect);
    }

    // Where a move released at `e` puts the event.
    function movedTimes(e: MouseEvent, press: ChipPress<"move" | "resize">): { start: Date; end: Date } {
        const dayDelta = clampedDayColumn(e.clientX, press.parent, dayCount) - segment.dayIndex;
        const droppedTopMin = (e.clientY - press.parent.top - press.grab.y) / PX_PER_MIN;
        let start: Date;
        if (singleDay) {
            // Snap the start onto the grid, keeping the event inside the
            // target day (dropping above/below the grid would otherwise roll
            // into the neighbouring day).
            const startMin = clamp(snapTo(droppedTopMin, SLOT_MINUTES), 0, Math.max(0, MINUTES_PER_DAY - eventMinutes));
            start = atMinutes(addDays(segment.dayStart, dayDelta), startMin);
        } else {
            // A slice of a multi-day event: shift the whole event by however
            // far this slice moved.
            start = shiftDays(event.start_at, dayDelta);
            start.setMinutes(start.getMinutes() + snapTo(droppedTopMin - segment.startMin, SLOT_MINUTES));
        }
        // Move the end by the same wall-clock shift as the start, so the local
        // end time survives a DST change between the old and new dates.
        const end = shiftDays(event.end_at, calendarDaysBetween(event.start_at, start));
        end.setMinutes(end.getMinutes() + minutesIntoDay(start) - minutesIntoDay(event.start_at));
        return { start, end };
    }

    // New end (minutes into this slice's day) for the pointer's y, snapped,
    // at least MIN_EVENT_MINUTES after the event's start and within the day.
    function resizedEndMin(clientY: number, parentRect: DOMRect): number {
        const pointerMin = (clientY - parentRect.top) / PX_PER_MIN;
        const endMin = segment.startMin + snapTo(pointerMin - segment.startMin, SLOT_MINUTES);
        let minEnd = segment.startMin + MIN_EVENT_MINUTES;
        if (segment.clippedStart) {
            // The event began on an earlier day: keep at least one slot here,
            // and MIN_EVENT_MINUTES overall if it started just before midnight.
            const earliestEnd = new Date(event.start_at.getTime() + MIN_EVENT_MINUTES * 60000);
            minEnd = Math.max(SLOT_MINUTES, earliestEnd > segment.dayStart ? minutesIntoDay(earliestEnd) : 0);
        }
        return clamp(endMin, Math.min(minEnd, MINUTES_PER_DAY), MINUTES_PER_DAY);
    }

    // Dragging the chip moves the event; dragging its bottom edge (only on the
    // slice holding the event's real end) resizes it.
    const drag = useChipDrag<"move" | "resize">(chipRef, {
        onMove: (e, press) => {
            if (press.kind === "resize") setResizeEndMin(resizedEndMin(e.clientY, press.parent));
            else
                setDragPos({
                    left: e.clientX - press.parent.left - press.grab.x,
                    top: e.clientY - press.parent.top - press.grab.y,
                });
        },
        onDrop: (e, press) => {
            setDragPos(null);
            setResizeEndMin(null);
            if (press.kind === "resize") {
                commitTimes(event.start_at, atMinutes(segment.dayStart, resizedEndMin(e.clientY, press.parent)));
            } else {
                const { start, end } = movedTimes(e, press);
                commitTimes(start, end);
            }
        },
    });

    return (
        <div>
            <div
                ref={chipRef}
                className={`event-chip${resizeEndMin !== null ? " event-chip-adjusting" : ""}${dragPos ? " event-chip-dragging" : ""}${compact ? " event-chip-compact" : ""}`}
                role="button"
                tabIndex={0}
                aria-expanded={popoverOpen}
                onMouseDown={(e) => drag.onMouseDown(e, "move")}
                onClick={() => {
                    if (drag.swallowsClick()) return;
                    openFromChip();
                }}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                    e.preventDefault();
                    openFromChip();
                }}
                style={style}
            >
                <div className="event-chip-title">
                    <span className="event-chip-title-text">{event.title}</span>
                    {event.recurring_event_id && (
                        <Repeat className="event-chip-repeat" size={10} aria-label="Repeats">
                            <title>{describeRrule(event.rrule, event.start_at)}</title>
                        </Repeat>
                    )}
                    {linkedTasks.length > 0 && (
                        <CircleCheck className="event-chip-task-icon" size={10} aria-label="Time block for a task">
                            <title>{linkedTasks.map((t) => t.title).join("\n")}</title>
                        </CircleCheck>
                    )}
                </div>
                <div className="event-chip-time">
                    {fmtTime(shownStart)} – {fmtTime(shownEnd)}
                </div>
                {taskLine && !compact && (
                    <div className={`event-chip-task${allTasksDone ? " done" : ""}`}>{taskLine}</div>
                )}
                {!segment.clippedEnd && (
                    <div
                        className="event-chip-duration-adjuster"
                        onMouseDown={(e) => {
                            e.stopPropagation();
                            drag.onMouseDown(e, "resize");
                        }}
                    ></div>
                )}
            </div>
            {overlays}
        </div>
    );
}

type EventDraftPreviewProps = {
    draft: NewEventDraft;
    // Local midnight of the first visible day.
    rangeStart: Date;
    dayCount: number;
};

// Non-interactive placeholder for an event being created (drag-to-create or
// the new-event popover). Hidden when the draft starts outside the visible days.
function EventDraftPreview({ draft, rangeStart, dayCount }: EventDraftPreviewProps): React.JSX.Element | null {
    const dayIndex = calendarDaysBetween(rangeStart, draft.start_at);
    if (dayIndex < 0 || dayIndex >= dayCount) return null;
    const startMin = minutesIntoDay(draft.start_at);
    const end = draft.end_at;
    const endMin =
        calendarDaysBetween(draft.start_at, end) > 0 ? MINUTES_PER_DAY : Math.max(startMin, minutesIntoDay(end));
    const compact = (endMin - startMin) * PX_PER_MIN < EVENT_HEADER_PX;
    return (
        <div
            className={`event-chip event-chip-draft${compact ? " event-chip-compact" : ""}`}
            style={chipStyle({ dayIndex, startMin, endMin }, 0, 1, dayCount, categoryColor(draft.category))}
            aria-hidden
        >
            <div className="event-chip-title">
                <span className="event-chip-title-text">{draft.title || "(No title)"}</span>
            </div>
            <div className="event-chip-time">
                {fmtTime(draft.start_at)} – {fmtTime(end)}
            </div>
        </div>
    );
}

export default EventChip;
export { EventDraftPreview };
