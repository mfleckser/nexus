import "@renderer/components/button.css";
import "./popover.css";
import "@renderer/components/taskCheck.css";
import "@renderer/components/form.css";
import "./taskPopover.css";
import { RefObject, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Task, TaskStatus } from "@renderer/types";
import { useTasks } from "@renderer/features/tasks/useTasks";
import { useProjects } from "@renderer/features/projects/useProjects";
import { useEvents } from "@renderer/features/calendar/useEvents";
import TaskForm from "@renderer/components/TaskForm";
import ConfirmDelete from "@renderer/components/ConfirmDelete";
import { formatDueDisplay } from "@renderer/lib/time";
import { timeBlockSummary } from "@renderer/lib/timeBlocks";
import useDismiss from "@renderer/hooks/useDismiss";
import usePopoverPosition, { PopoverAnchor } from "@renderer/hooks/usePopoverPosition";
import useReportError from "@renderer/hooks/useReportError";

const STATUS_LABELS: Record<TaskStatus, string> = {
    todo: "To do",
    active: "In progress",
    blocked: "Blocked",
    complete: "Complete",
    cancelled: "Cancelled",
};

type TaskPopoverProps = {
    task: Task;
    // null when the task has no feature or it isn't loaded.
    featureName: string | null;
    anchor: PopoverAnchor;
    // Presses inside this element don't count as outside clicks (the pin
    // toggles the popover itself).
    ignoreRef?: RefObject<HTMLElement | null>;
    onToggleComplete: () => void;
    // Opens the block-time popover in this one's place.
    onBlockTime: () => void;
    onClose: () => void;
};

function TaskPopover({
    task,
    featureName,
    anchor,
    ignoreRef,
    onToggleComplete,
    onBlockTime,
    onClose,
}: TaskPopoverProps): React.JSX.Element {
    const { updateTask, deleteTask } = useTasks();
    const { projects } = useProjects();
    const { events } = useEvents();
    const rootRef = useRef<HTMLDivElement>(null);
    const [editing, setEditing] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const { left, top } = usePopoverPosition(rootRef, anchor);
    const reportError = useReportError();

    const done = task.status === "complete";
    const blocked = task.status === "blocked";
    const cancelled = task.status === "cancelled";
    const project = task.project_id ? projects.find((p) => p.id === task.project_id) : undefined;
    const timeBlock = timeBlockSummary(task, events);
    const canBlockTime = !timeBlock && task.status !== "complete" && task.status !== "cancelled";

    useDismiss(rootRef, onClose, { ignoreRef });

    return (
        <div
            ref={rootRef}
            className={`popover task-popover themed-scroll${done ? " done" : ""}`}
            style={{ left, top }}
            role="dialog"
            aria-label={task.title}
        >
            {editing ? (
                <TaskForm
                    submitLabel="Save"
                    task={task}
                    onSubmit={(values) => {
                        updateTask(task.id, values).catch((err) => reportError("Couldn't save task", err));
                        setEditing(false);
                    }}
                    onCancel={() => setEditing(false)}
                />
            ) : (
                <>
                    <div className="tp-header">
                        <button
                            type="button"
                            className={`task-check-btn${done ? " is-done" : ""}${blocked ? " is-blocked" : ""}${cancelled ? " is-cancelled" : ""}`}
                            aria-label={done ? "Mark incomplete" : "Mark complete"}
                            onClick={onToggleComplete}
                        />
                        <span className="tp-title">{task.title}</span>
                    </div>
                    <div className="tp-meta">
                        <span>{formatDueDisplay(task.due_at)}</span>
                        <span className={`tp-status tp-status-${task.status}`}>
                            {STATUS_LABELS[task.status] ?? task.status}
                        </span>
                    </div>
                    {project && (
                        <div className="tp-context">
                            <Link className="tp-project" to={`/projects/${project.id}`} title="Open project board">
                                {project.title}
                            </Link>
                            {featureName && <span className="tp-feature">{featureName}</span>}
                        </div>
                    )}
                    {(timeBlock || canBlockTime) && (
                        <div className="tp-time-block">
                            <span className="field-label field-label-sm">Time block</span>
                            {timeBlock ? (
                                <span>{timeBlock}</span>
                            ) : (
                                <button type="button" className="tp-block-time" onClick={onBlockTime}>
                                    + Block time
                                </button>
                            )}
                        </div>
                    )}
                    <p className={`tp-description${task.description ? "" : " muted"}`}>
                        {task.description || "No description"}
                    </p>
                    <div className="tp-actions">
                        <button
                            type="button"
                            className="btn btn-sm btn-danger-outline"
                            onClick={() => setConfirmDelete(true)}
                        >
                            Delete
                        </button>
                        <button type="button" className="btn btn-sm btn-secondary" onClick={() => setEditing(true)}>
                            Edit
                        </button>
                    </div>
                </>
            )}
            {confirmDelete && (
                <ConfirmDelete
                    onClose={() => setConfirmDelete(false)}
                    onDelete={() => {
                        setConfirmDelete(false);
                        onClose();
                        deleteTask(task.id).catch((err) => reportError("Couldn't delete task", err));
                    }}
                    itemName="task"
                />
            )}
        </div>
    );
}

export default TaskPopover;
