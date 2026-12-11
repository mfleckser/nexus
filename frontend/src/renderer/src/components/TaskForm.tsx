import "./taskForm.css";
import { useState } from "react";
import { Task } from "@renderer/types";
import { toDatetimeLocal } from "@renderer/lib/time";

type TaskFormProps = {
    submitLabel: string;
    // When editing: the form starts from this task's values.
    task?: Task;
    onSubmit: (values: Pick<Task, "title" | "description" | "due_at">) => void;
    onCancel: () => void;
};

function TaskForm({ submitLabel, task, onSubmit, onCancel }: TaskFormProps): React.JSX.Element {
    const [title, setTitle] = useState(task?.title ?? "");
    const [description, setDescription] = useState(task?.description ?? "");
    const [dueAt, setDueAt] = useState(toDatetimeLocal(task?.due_at ?? null));

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = title.trim();
        if (!trimmed) return;
        onSubmit({
            title: trimmed,
            description: description.trim() || null,
            // An offset-less datetime-local value parses as local time.
            due_at: dueAt ? new Date(dueAt) : null,
        });
    };

    return (
        <form
            className="task-form"
            onSubmit={handleSubmit}
            onKeyDown={(e) => {
                // Escape cancels, like the popovers; it stops here so a popover
                // hosting the form stays open.
                if (e.key !== "Escape") return;
                e.stopPropagation();
                onCancel();
            }}
        >
            <input
                className="task-form-input"
                type="text"
                placeholder="Task title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
                required
            />
            <textarea
                className="task-form-input task-form-textarea"
                placeholder="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
            />
            <label className="task-form-field">
                <span className="task-form-label">Due</span>
                <input
                    className="task-form-input task-form-datetime"
                    type="datetime-local"
                    value={dueAt}
                    onChange={(e) => setDueAt(e.target.value)}
                />
            </label>
            <div className="task-form-actions">
                <button type="button" className="task-form-btn task-form-btn-secondary" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" className="task-form-btn task-form-btn-primary" disabled={!title.trim()}>
                    {submitLabel}
                </button>
            </div>
        </form>
    );
}

export default TaskForm;
