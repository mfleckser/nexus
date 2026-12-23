import { eventTimeLabel, formatShortDate, formatTime } from "../lib/format";
import type { CalendarEvent, Task } from "../lib/types";
import "./agendaRows.css";

type TaskRowProps = {
    task: Task;
    // Overdue and later tasks show their date, day sections only the time.
    showDate: boolean;
    canWrite: boolean;
    onToggle: (task: Task) => void;
};

export function TaskRow({ task, showDate, canWrite, onToggle }: TaskRowProps) {
    const complete = task.status === "complete";
    const blocked = task.status === "blocked";
    const due =
        task.due_at &&
        (showDate ? `${formatShortDate(task.due_at)}, ${formatTime(task.due_at)}` : formatTime(task.due_at));
    return (
        <div className="agenda-row">
            <button
                type="button"
                className="agenda-check"
                onClick={() => onToggle(task)}
                disabled={!canWrite}
                role="checkbox"
                aria-checked={complete}
                aria-label={complete ? `Reopen ${task.title}` : `Complete ${task.title}`}
            >
                {complete && "✓"}
            </button>
            <div className="agenda-row-body">
                <div className={complete ? "agenda-row-title done" : "agenda-row-title"}>{task.title}</div>
                {(due || blocked) && (
                    <div className="agenda-row-meta">
                        {due && <span>Due {due}</span>}
                        {blocked && <span className="agenda-blocked">Blocked</span>}
                    </div>
                )}
            </div>
        </div>
    );
}

export function EventRow({ event, day }: { event: CalendarEvent; day: Date }) {
    return (
        <div className="agenda-row">
            <div className="agenda-event-bar" />
            <div className="agenda-row-body">
                <div className="agenda-row-title">{event.title}</div>
                <div className="agenda-row-meta">{eventTimeLabel(event, day)}</div>
            </div>
        </div>
    );
}
