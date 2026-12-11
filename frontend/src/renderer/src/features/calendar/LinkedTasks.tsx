import "@renderer/components/form.css";
import "@renderer/components/taskCheck.css";
import "./linkedTasks.css";
import { Task } from "@renderer/types";
import useToggleComplete from "@renderer/features/calendar/useToggleComplete";

// The tasks an event is a time block for, in the event popover. Ticking one
// completes the task straight away (not part of the event form's Save).
function LinkedTasks({ tasks }: { tasks: Task[] }): React.JSX.Element | null {
    const toggleComplete = useToggleComplete();
    if (!tasks.length) return null;

    return (
        <div className="field-row">
            <span className="field-label">{tasks.length === 1 ? "Task" : "Tasks"}</span>
            <ul className="linked-tasks">
                {tasks.map((t) => {
                    const done = t.status === "complete";
                    return (
                        <li key={t.id} className={`linked-task${done ? " done" : ""}`}>
                            <button
                                type="button"
                                className={`task-check-btn tint-hover${done ? " is-done" : ""}${t.status === "blocked" ? " is-blocked" : ""}${t.status === "cancelled" ? " is-cancelled" : ""}`}
                                aria-label={done ? `Mark ${t.title} incomplete` : `Mark ${t.title} complete`}
                                aria-pressed={done}
                                onClick={() => toggleComplete(t)}
                            />
                            <span className="linked-task-title">{t.title}</span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

export default LinkedTasks;
