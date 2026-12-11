import { ReactNode, RefObject, useEffect, useId, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import "@renderer/components/button.css";
import "@renderer/components/select.css";
import "./popover.css";
import "@renderer/components/form.css";
import "./newEventPopover.css";
import { NewEventDraft } from "@renderer/types";
import { CATEGORIES } from "@renderer/features/calendar/categories";
import { DEFAULT_EVENT_MINUTES } from "@renderer/features/calendar/constants";
import {
    addDays,
    addMinutes,
    calendarDaysBetween,
    minutesBetween,
    parseDateInput,
    parseDateTimeInputs,
    toDateInput,
    toTimeInput,
} from "@renderer/lib/time";
import { localDaySpan } from "@renderer/lib/allDay";
import useDismiss from "@renderer/hooks/useDismiss";
import usePopoverPosition, { PopoverAnchor } from "@renderer/hooks/usePopoverPosition";
import useRepeatPicker from "@renderer/features/calendar/useRepeatPicker";

const DURATION_PRESETS = [30, 45, 60, 90, 120];

// Start time given to an all-day event switched to timed.
const DEFAULT_START_TIME = "09:00";

const formatDuration = (mins: number): string =>
    mins < 60 ? `${mins}m` : mins % 60 === 0 ? `${mins / 60}h` : `${Math.floor(mins / 60)}h${mins % 60}`;

type NewEventPopoverProps = {
    anchor: PopoverAnchor;
    // Presses inside this element don't count as outside clicks (the chip
    // toggles the popover itself).
    ignoreRef?: RefObject<HTMLElement | null>;
    // For an all-day event: local midnight of its first day, and of the day
    // after its last. Defaults to an hour after the start.
    initialStart: Date;
    initialEnd?: Date;
    initialAllDay?: boolean;
    initialTitle?: string;
    initialDescription?: string;
    initialCategory?: string;
    // Existing event's RRULE body (edit mode). Emitted unchanged unless the
    // user touches the Repeat controls.
    initialRrule?: string | null;
    onSave: (draft: NewEventDraft) => void;
    onClose: () => void;
    onDelete?: () => void;
    // Extra rows below the description (e.g. the event's linked tasks); they
    // act on their own, outside the form's Save.
    extraFields?: ReactNode;
    // Live form values, for a preview on the grid; not called while the
    // date/time/duration fields are invalid.
    onDraftChange?: (draft: NewEventDraft) => void;
};

function NewEventPopover({
    anchor,
    ignoreRef,
    initialStart,
    initialEnd,
    initialAllDay = false,
    initialTitle = "",
    initialDescription = "",
    initialCategory = "",
    initialRrule,
    onSave,
    onClose,
    onDelete,
    extraFields,
    onDraftChange,
}: NewEventPopoverProps): React.JSX.Element {
    const rootRef = useRef<HTMLDivElement>(null);
    const ids = useId();

    const [title, setTitle] = useState(initialTitle);
    const [description, setDescription] = useState(initialDescription);
    const [category, setCategory] = useState(initialCategory);
    const [allDay, setAllDay] = useState(initialAllDay);
    // Start date (the first day, for all-day) and time (kept, but unused, while all-day).
    const [dateStr, setDateStr] = useState(toDateInput(initialStart));
    const [timeStr, setTimeStr] = useState(initialAllDay ? DEFAULT_START_TIME : toTimeInput(initialStart));
    // Timed end, and the timed length it follows when the start moves (the last
    // valid one while the end is mid-edit or before the start).
    const [timedInit] = useState(() => {
        if (!initialAllDay) {
            const end = initialEnd ?? addMinutes(initialStart, DEFAULT_EVENT_MINUTES);
            return { end, duration: minutesBetween(initialStart, end) };
        }
        const start = parseDateTimeInputs(toDateInput(initialStart), DEFAULT_START_TIME) ?? initialStart;
        return { end: addMinutes(start, DEFAULT_EVENT_MINUTES), duration: DEFAULT_EVENT_MINUTES };
    });
    const [duration, setDuration] = useState(timedInit.duration);
    const [endDateStr, setEndDateStr] = useState(toDateInput(timedInit.end));
    const [endTimeStr, setEndTimeStr] = useState(toTimeInput(timedInit.end));
    // All-day: last day (inclusive).
    const [lastDateStr, setLastDateStr] = useState(() =>
        toDateInput(initialAllDay && initialEnd ? addDays(initialEnd, -1) : initialStart),
    );
    const { left, top } = usePopoverPosition(rootRef, anchor);

    // null while the date/time inputs are empty or mid-edit; endAt also while
    // it isn't after the start (on or after the first day, for all-day).
    const startAt = allDay ? parseDateInput(dateStr) : parseDateTimeInputs(dateStr, timeStr);
    const endAt = ((): Date | null => {
        if (!startAt) return null;
        if (allDay) {
            const last = parseDateInput(lastDateStr);
            return last && last >= startAt ? addDays(last, 1) : null;
        }
        const end = parseDateTimeInputs(endDateStr, endTimeStr);
        return end && end > startAt ? end : null;
    })();
    const startMs = startAt?.getTime() ?? null;
    const endMs = endAt?.getTime() ?? null;
    // Labels/presets follow the chosen start; fall back while the date input is mid-edit.
    const repeat = useRepeatPicker(initialRrule, initialStart, startAt ?? initialStart);
    const rrule = repeat.rrule;
    const endInputClass = `field-input nep-input${endAt ? "" : " nep-input-invalid"}`;
    const canSave = !!title.trim() && startAt !== null && endAt !== null && rrule !== undefined;

    useEffect(() => {
        if (startMs === null || endMs === null || !onDraftChange) return;
        onDraftChange({
            title,
            description,
            start_at: new Date(startMs),
            end_at: new Date(endMs),
            all_day: allDay,
            category,
            rrule: rrule ?? null,
        });
    }, [title, description, startMs, endMs, allDay, category, rrule, onDraftChange]);

    useDismiss(rootRef, onClose, { ignoreRef });

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!canSave || startAt === null || endAt === null || rrule === undefined) return;
        onSave({
            title: title.trim(),
            description: description.trim(),
            start_at: startAt,
            end_at: endAt,
            all_day: allDay,
            category,
            rrule,
        });
    }

    // The timed end follows the start, keeping the event's length.
    function setTimedEnd(start: Date | null, minutes: number) {
        if (!start) return;
        const end = addMinutes(start, minutes);
        setEndDateStr(toDateInput(end));
        setEndTimeStr(toTimeInput(end));
    }

    function onStartDateChange(v: string) {
        if (allDay) {
            // Move the last day along, keeping the number of days.
            const [oldFirst, oldLast, first] = [
                parseDateInput(dateStr),
                parseDateInput(lastDateStr),
                parseDateInput(v),
            ];
            if (oldFirst && oldLast && first && oldLast >= oldFirst) {
                setLastDateStr(toDateInput(addDays(first, calendarDaysBetween(oldFirst, oldLast))));
            }
        } else {
            setTimedEnd(parseDateTimeInputs(v, timeStr), duration);
        }
        setDateStr(v);
    }

    function onStartTimeChange(v: string) {
        setTimeStr(v);
        setTimedEnd(parseDateTimeInputs(dateStr, v), duration);
    }

    function onEndChange(date: string, time: string) {
        setEndDateStr(date);
        setEndTimeStr(time);
        const start = parseDateTimeInputs(dateStr, timeStr);
        const end = parseDateTimeInputs(date, time);
        if (start && end && end > start) setDuration(minutesBetween(start, end));
    }

    function selectPreset(mins: number) {
        setDuration(mins);
        setTimedEnd(startAt, mins);
    }

    function toggleAllDay() {
        if (!allDay) {
            // Keep the days the timed event touches.
            const start = parseDateTimeInputs(dateStr, timeStr);
            const end = parseDateTimeInputs(endDateStr, endTimeStr);
            if (start && end && end > start) setLastDateStr(toDateInput(localDaySpan(start, end).last));
            else setLastDateStr(dateStr);
        } else {
            setTimedEnd(parseDateTimeInputs(dateStr, timeStr), duration);
        }
        setAllDay(!allDay);
    }

    return (
        <div
            ref={rootRef}
            className="popover new-event-popover themed-scroll"
            style={{ left, top }}
            role="dialog"
            aria-label={onDelete ? "Edit event" : "New event"}
            onMouseDown={(e) => e.stopPropagation()}
        >
            <form onSubmit={handleSubmit}>
                <input
                    autoFocus
                    className="nep-title"
                    type="text"
                    placeholder="Add title"
                    aria-label="Title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                />

                <textarea
                    className="field-input nep-description"
                    placeholder="Description (optional)"
                    aria-label="Description"
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                />

                {extraFields}

                <div className="field-row">
                    <span className="field-label" id={`${ids}-category`}>
                        Category
                    </span>
                    <div className="nep-category-container" role="group" aria-labelledby={`${ids}-category`}>
                        {CATEGORIES.filter((cat) => cat.name !== "none").map((cat) => (
                            <button
                                key={cat.name}
                                type="button"
                                className={`pill nep-category-option${category === cat.name ? " pill-selected" : ""}`}
                                aria-pressed={category === cat.name}
                                onClick={() => setCategory(category === cat.name ? "" : cat.name)}
                            >
                                {cat.name}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="field-row">
                    <div className="nep-label-row">
                        <label className="field-label" htmlFor={`${ids}-date`}>
                            Start
                        </label>
                        <button
                            type="button"
                            className={`pill nep-chip nep-chip-small${allDay ? " pill-selected" : ""}`}
                            aria-pressed={allDay}
                            onClick={toggleAllDay}
                        >
                            All day
                        </button>
                    </div>
                    <div className="nep-datetime">
                        <input
                            id={`${ids}-date`}
                            className="field-input nep-input"
                            type="date"
                            value={dateStr}
                            onChange={(e) => onStartDateChange(e.target.value)}
                        />
                        {!allDay && (
                            <input
                                className="field-input nep-input"
                                type="time"
                                aria-label="Start time"
                                value={timeStr}
                                onChange={(e) => onStartTimeChange(e.target.value)}
                            />
                        )}
                    </div>
                </div>

                <div className="field-row">
                    <label className="field-label" htmlFor={`${ids}-end-date`}>
                        End
                    </label>
                    <div className="nep-datetime">
                        <input
                            id={`${ids}-end-date`}
                            className={endInputClass}
                            type="date"
                            min={dateStr}
                            value={allDay ? lastDateStr : endDateStr}
                            onChange={(e) =>
                                allDay ? setLastDateStr(e.target.value) : onEndChange(e.target.value, endTimeStr)
                            }
                        />
                        {!allDay && (
                            <input
                                className={endInputClass}
                                type="time"
                                aria-label="End time"
                                value={endTimeStr}
                                onChange={(e) => onEndChange(endDateStr, e.target.value)}
                            />
                        )}
                    </div>
                    {!allDay && (
                        <div className="nep-chips" role="group" aria-label="Duration presets">
                            {DURATION_PRESETS.map((mins) => {
                                const active =
                                    endAt !== null && startAt !== null && minutesBetween(startAt, endAt) === mins;
                                return (
                                    <button
                                        key={mins}
                                        type="button"
                                        className={`pill nep-chip${active ? " pill-selected" : ""}`}
                                        aria-pressed={active}
                                        onClick={() => selectPreset(mins)}
                                    >
                                        {formatDuration(mins)}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {repeat.field}

                <div className="nep-bottom-row">
                    {onDelete && (
                        <button type="button" className="nep-btn-delete" aria-label="Delete event" onClick={onDelete}>
                            <Trash2 size={20} />
                        </button>
                    )}
                    <div />
                    <div className="nep-actions">
                        <button type="button" className="btn btn-secondary" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={!canSave}>
                            Save
                        </button>
                    </div>
                </div>
            </form>
        </div>
    );
}

export default NewEventPopover;
