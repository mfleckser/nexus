import { Repeat } from "lucide-react";
import { CalendarEvent } from "@renderer/types";
import { formTimes } from "@renderer/features/calendar/useEventEditor";
import { describeRrule } from "@renderer/lib/rrule";

// Marks an occurrence of a recurring series; the tooltip describes its rule.
function RepeatIcon({ event, className }: { event: CalendarEvent; className: string }): React.JSX.Element | null {
    if (!event.recurring_event_id) return null;
    return (
        <Repeat className={className} size={10} aria-label="Repeats">
            <title>{describeRrule(event.rrule, formTimes(event).start_at)}</title>
        </Repeat>
    );
}

export default RepeatIcon;
