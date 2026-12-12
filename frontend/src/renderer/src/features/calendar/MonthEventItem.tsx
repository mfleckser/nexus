import { useRef } from "react";
import { CalendarEvent, Task } from "@renderer/types";
import useEventEditor from "@renderer/features/calendar/useEventEditor";
import RepeatIcon from "@renderer/features/calendar/RepeatIcon";
import { categoryColor } from "@renderer/features/calendar/categories";
import { formatTime } from "@renderer/lib/time";
import { pressableProps } from "@renderer/lib/pressable";

type MonthEventItemProps = {
    // A single-day timed event (all-day and multi-day ones are bars).
    event: CalendarEvent;
    // Tasks this event is a time block for.
    linkedTasks: Task[];
    // Placement in the week row, set by MonthView.
    style: React.CSSProperties;
};

// One line in a month day cell: category dot, start time, title. Click to
// open the edit popover.
function MonthEventItem({ event, linkedTasks, style }: MonthEventItemProps): React.JSX.Element {
    const itemRef = useRef<HTMLDivElement>(null);
    const { popoverOpen, togglePopover, overlays } = useEventEditor(event, linkedTasks, itemRef);
    const time = formatTime(event.start_at);

    return (
        <>
            <div
                ref={itemRef}
                className="month-item month-event"
                {...pressableProps(togglePopover)}
                aria-expanded={popoverOpen}
                title={`${time} ${event.title}`}
                style={{ ...style, ["--chip-background" as string]: categoryColor(event.category) }}
            >
                <span className="month-event-dot" />
                <span className="month-item-time">{time}</span>
                <span className="month-item-title">{event.title}</span>
                <RepeatIcon event={event} className="month-item-repeat" />
            </div>
            {overlays}
        </>
    );
}

export default MonthEventItem;
