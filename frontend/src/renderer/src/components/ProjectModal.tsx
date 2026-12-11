import { useState } from "react";
import "./button.css";
import "./form.css";
import "./projectModal.css";
import Modal from "@renderer/components/Modal";
import { PROJECT_STATUSES, ProjectStatus, ProjectType } from "@renderer/types";

const PROJECT_TYPES: ProjectType[] = ["coding", "learning", "fitness", "other"];

// "" = no type / no status (stored as null).
type ProjectFormValues = {
    title: string;
    description: string;
    type: ProjectType | "";
    status: ProjectStatus | "";
    show_tasks_in_main_view: boolean;
};

// A row of pill buttons, `selected` highlighted.
function Options<T extends string>({
    values,
    selected,
    onPick,
}: {
    values: readonly T[];
    selected: string;
    onPick: (value: T) => void;
}): React.JSX.Element {
    return (
        <div className="pm-options">
            {values.map((v) => (
                <button
                    key={v}
                    type="button"
                    className={`pill pm-option${selected === v ? " pill-selected" : ""}`}
                    aria-pressed={selected === v}
                    onClick={() => onPick(v)}
                >
                    {v}
                </button>
            ))}
        </div>
    );
}

type ProjectModalProps = {
    heading: string;
    submitLabel: string;
    onClose: () => void;
    onSave: (values: ProjectFormValues) => void;
    initial?: ProjectFormValues;
};

function ProjectModal({ heading, submitLabel, onClose, onSave, initial }: ProjectModalProps): React.JSX.Element {
    const [title, setTitle] = useState(initial?.title ?? "");
    const [description, setDescription] = useState(initial?.description ?? "");
    const [type, setType] = useState<ProjectType | "">(initial?.type ?? "");
    const [status, setStatus] = useState<ProjectStatus | "">(initial?.status ?? "");
    const [showTasks, setShowTasks] = useState(initial?.show_tasks_in_main_view ?? true);
    function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        const trimmed = title.trim();
        if (!trimmed) return;
        onSave({ title: trimmed, description, type, status, show_tasks_in_main_view: showTasks });
        onClose();
    }

    return (
        <Modal onClose={onClose} title={heading}>
            <form className="pm-form" onSubmit={handleSubmit}>
                <label className="pm-field">
                    <span className="field-label">Title</span>
                    <input
                        className="field-input pm-input"
                        type="text"
                        placeholder="Project title"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                    />
                </label>

                <label className="pm-field">
                    <span className="field-label">Description</span>
                    <textarea
                        className="field-input pm-input pm-textarea"
                        placeholder="What is this project about?"
                        rows={3}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                    />
                </label>

                <div className="pm-field">
                    <span className="field-label">
                        Type<span className="pm-optional">optional</span>
                    </span>
                    <Options values={PROJECT_TYPES} selected={type} onPick={(t) => setType(type === t ? "" : t)} />
                </div>

                {initial && (
                    <>
                        <div className="pm-field">
                            <span className="field-label">Status</span>
                            <Options values={PROJECT_STATUSES} selected={status} onPick={setStatus} />
                        </div>
                        <div className="pm-field pm-field-row">
                            <span className="field-label">Show tasks in main view</span>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={showTasks}
                                className={`pm-switch${showTasks ? " pm-switch-on" : ""}`}
                                onClick={() => setShowTasks((prev) => !prev)}
                            >
                                <span className="pm-switch-thumb" />
                            </button>
                        </div>
                    </>
                )}

                <div className="pm-actions">
                    <button type="button" className="btn btn-lg btn-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="btn btn-lg btn-primary" disabled={!title.trim()}>
                        {submitLabel}
                    </button>
                </div>
            </form>
        </Modal>
    );
}

export default ProjectModal;
