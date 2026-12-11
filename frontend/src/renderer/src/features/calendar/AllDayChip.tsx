import { useRef, useState } from "react";
import { Repeat } from "lucide-react";
import { CalendarEvent, Task } from "@renderer/types";
import useEventEditor, { formTimes, timesUpdate } from "@renderer/features/calendar/useEventEditor";
import { categoryColor } from "@renderer/features/calendar/categories";
import { ALL_DAY_ROW_PX } from "@renderer/features/calendar/constants";
import { ChipPress, useChipDrag } from "@renderer/features/calendar/drag";
import { allDayTimes, daySpan, DayBar, dayColumnAt, layoutDayBars } from "@renderer/lib/allDay";
import { addDays, browserTimeZone, formatTime, shiftDays } from "@renderer/lib/time";
import { describeRrule } from "@renderer/lib/rrule";

// `event`'s times moved `days` whole days: an all-day event's as the viewer's
// local midnights, a timed one's (a multi-day bar in month view) at the same
// wall-clock times.
function shiftedTimes(event: CalendarEvent, days: number): { start_at: Date; end_at: Date } {
    if (!event.all_day) return { start_at: shiftDays(event.start_at, days), end_at: shiftDays(event.end_at, days) };
    const { first, last } = daySpan(event);
    return allDayTimes(addDays(first, days), addDays(last, days));
}

// Horizontal placement over `span` columns from `startIndex`, inset by the
// chip's side margins.
const barBox = (startIndex: number, span: number, dayCount: number): React.CSSProperties => ({
    left: `${(startIndex * 100) / dayCount}%`,
    width: `calc(${(span * 100) / dayCount}% - 4px)`,
});

type AllDayChipProps = {
    bar: DayBar<CalendarEvent>;
    // Local midnight of the row's first day, and its day columns (7 in week
    // view or a month week row, 1 in day view).
    rangeStart: Date;
    dayCount: number;
    // Tasks this event is a time block for.
    linkedTasks: Task[];
};

// An all-day event's bar in the all-day row, or an all-day or multi-day
// event's bar in a month week row. Click to edit; drag sideways to move it by
// whole days.
function AllDayChip({ bar, rangeStart, dayCount, linkedTasks }: AllDayChipProps): React.JSX.Element {
    const event = bar.item;
    const chipRef = useRef<HTMLDivElement>(null);
    // Days the bar is dragged (live) or dropped (waiting on the scope prompt) by.
    const [shift, setShift] = useState(0);
    const { isOccurrence, popoverOpen, openPopover, requestUpdate, overlays } = useEventEditor(event, linkedTasks, () =>
        setShift(0),
    );

    // Moved by the drag: the whole event re-clipped to the row (null once it
    // leaves the visible days), kept in this bar's stacking row.
    const shown =
        shift === 0
            ? bar
            : (layoutDayBars(
                  [{ ...shiftedTimes(event, shift), all_day: event.all_day, timezone: browserTimeZone() }],
                  rangeStart,
                  dayCount,
              ).bars[0] ?? null);
    const style: React.CSSProperties = {
        ...(shown ? barBox(shown.startIndex, shown.span, dayCount) : { visibility: "hidden" }),
        top: bar.row * ALL_DAY_ROW_PX,
        ["--chip-background" as string]: categoryColor(event.category),
    };

    // Whole columns the pointer is from the press.
    const daysMoved = (e: MouseEvent, press: ChipPress<never>): number =>
        dayColumnAt(e.clientX, press.parent, dayCount) - dayColumnAt(press.x, press.parent, dayCount);

    const drag = useChipDrag(chipRef, {
        onMove: (e, press) => setShift(daysMoved(e, press)),
        onDrop: (e, press) => {
            const days = daysMoved(e, press);
            if (days === 0) {
                setShift(0);
                return;
            }
            const { start_at, end_at } = shiftedTimes(event, days);
            // Occurrences keep the shifted preview until the scope prompt settles.
            if (!isOccurrence) setShift(0);
            requestUpdate(timesUpdate(event, start_at, end_at, event.all_day === true));
        },
    });

    function openFromChip(): void {
        const rect = chipRef.current?.getBoundingClientRect();
        if (rect) openPopover(rect);
    }

    const className =
        "all-day-chip" +
        (shown?.clippedStart ? " all-day-chip-clipped-start" : "") +
        (shown?.clippedEnd ? " all-day-chip-clipped-end" : "") +
        (drag.dragging ? " all-day-chip-dragging" : "");

    return (
        <>
            <div
                ref={chipRef}
                className={className}
                role="button"
                tabIndex={0}
                aria-expanded={popoverOpen}
                style={style}
                onMouseDown={(e) => {
                    // Stays clear of the row's drag-to-create.
                    if (!drag.onMouseDown(e)) return;
                    e.stopPropagation();
                    e.preventDefault();
                }}
                onClick={() => {
                    if (drag.swallowsClick()) return;
                    openFromChip();
                }}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                    e.preventDefault();
                    openFromChip();
                }}
            >
                {!event.all_day && !shown?.clippedStart && (
                    <span className="all-day-chip-time">{formatTime(event.start_at)}</span>
                )}
                <span className="all-day-chip-title">{event.title}</span>
                {isOccurrence && (
                    <Repeat className="event-chip-repeat" size={10} aria-label="Repeats">
                        <title>{describeRrule(event.rrule, formTimes(event).start_at)}</title>
                    </Repeat>
                )}
            </div>
            {overlays}
        </>
    );
}

type AllDayDraftPreviewProps = {
    title: string;
    category: string;
    startIndex: number;
    span: number;
    row: number;
    dayCount: number;
};

// Placeholder bar for an all-day event being created.
export function AllDayDraftPreview({
    title,
    category,
    startIndex,
    span,
    row,
    dayCount,
}: AllDayDraftPreviewProps): React.JSX.Element {
    return (
        <div
            className="all-day-chip all-day-chip-draft"
            style={{
                ...barBox(startIndex, span, dayCount),
                top: row * ALL_DAY_ROW_PX,
                ["--chip-background" as string]: categoryColor(category),
            }}
            aria-hidden
        >
            <span className="all-day-chip-title">{title || "(No title)"}</span>
        </div>
    );
}

export default AllDayChip;
