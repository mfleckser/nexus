import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import "./kanbanBoard.css";
import TaskForm from "@renderer/components/TaskForm";
import { useTasks } from "../../tasks/useTasks";
import { Feature, Project, Task, TaskStatus } from "@renderer/types";
import TaskCard from "./TaskCard";
import TaskDetailModal from "./TaskDetailModal";
import FeatureLabel from "./FeatureLabel";
import FeatureNameForm from "./FeatureNameForm";
import FeatureNotesDrawer from "./FeatureNotesDrawer";
import { discardedNotes, unsavedNotes } from "./notesDrafts";
import { useProjects } from "../useProjects";
import { useLoadTaskFeatures } from "../useTaskFeatures";
import useReportError from "@renderer/hooks/useReportError";
import useDragAutoScroll from "@renderer/hooks/useDragAutoScroll";
import { TASK_STATUS_LABELS, compareCompleted } from "@renderer/lib/kanban";
import { featureNameFor } from "@renderer/lib/taskFeatures";
import { measureFitCounts, sameCounts } from "./kanbanMeasure";

const STATUSES: { key: TaskStatus; label: string }[] = (["todo", "active", "blocked", "complete"] as const).map(
    (key) => ({ key, label: TASK_STATUS_LABELS[key] }),
);

// Stable fallback while a project's features load, so effects keyed on them don't rerun.
const NO_FEATURES: Feature[] = [];

// "general" is the synthetic row for tasks with no feature_id; it always sorts first.
const GENERAL_ROW = "general";

// Status columns keep a readable width; the board scrolls sideways when narrow. The
// column holding the inline edit form widens so the due-date input fits in full.
const COLUMN_MIN_PX = 180;
const EDIT_COLUMN_MIN_PX = 264;

function gridColumns(editingStatus: TaskStatus | null): string {
    const cols = STATUSES.map((s) => `minmax(${s.key === editingStatus ? EDIT_COLUMN_MIN_PX : COLUMN_MIN_PX}px, 1fr)`);
    return `200px ${cols.join(" ")}`;
}

// Completed cards shown in a collapsed row when no other column there has cards to
// size against.
const DEFAULT_COMPLETE_COUNT = 3;

type DropTarget = { status: TaskStatus; feature_id: string | null };

// Board statuses only: a status with no column (cancelled) shows under To Do.
const statusOf = (t: Task): TaskStatus => (STATUSES.some((s) => s.key === t.status) ? t.status : "todo");

type Row = { key: string; name: string; featureId: string | null; hasNotes: boolean };

type CompleteCellArgs = {
    // The row's completed tasks.
    completed: Task[];
    // The row has other cards to size against; else DEFAULT_COMPLETE_COUNT show.
    sized: boolean;
    // Measured count of cards that fit (measureFitCounts).
    fit: number | undefined;
    expanded: boolean;
    editingTaskId: string | null;
    setExpanded: (expanded: boolean) => void;
};

// A row's Complete column: most recent first, cut to what fits unless expanded, with
// its show more/less toggle and the invisible layer that measures the fit.
function completeCell({ completed, sized, fit, expanded, editingTaskId, setExpanded }: CompleteCellArgs) {
    const sorted = completed.toSorted(compareCompleted);
    const collapsedCount = sized ? (fit ?? 1) : DEFAULT_COMPLETE_COUNT;
    let shown = expanded ? sorted : sorted.slice(0, collapsedCount);
    // Keep a task being edited on screen even if it'd be cut.
    const editing = sorted.find((t) => t.id === editingTaskId);
    if (editing && !shown.includes(editing)) shown = [...shown, editing];
    const hiddenCount = sorted.length - shown.length;
    const toggle =
        hiddenCount > 0 || (expanded && sorted.length > collapsedCount) ? (
            <button type="button" className="kb-add-task-btn kb-show-more" onClick={() => setExpanded(hiddenCount > 0)}>
                {hiddenCount > 0 ? `Show ${hiddenCount} more` : "Show less"}
            </button>
        ) : null;
    // Invisible copies of every completed card at the cell's width, measured to pick
    // collapsedCount.
    const measureLayer =
        sized && sorted.length > 0 ? (
            <div className="kb-complete-measure" aria-hidden>
                {sorted.map((t) => (
                    <TaskCard key={t.id} task={t} compact />
                ))}
                <button type="button" className="kb-add-task-btn kb-show-more">
                    Show {sorted.length} more
                </button>
            </div>
        ) : null;
    return { shown, toggle, measureLayer };
}

function KanbanBoard({ project }: { project: Project }): React.JSX.Element {
    const [formRow, setFormRow] = useState<string | null>(null);
    const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
    const [viewingTaskId, setViewingTaskId] = useState<string | null>(null);
    // The feature whose notes drawer is open; one at a time.
    const [notesFeatureId, setNotesFeatureId] = useState<string | null>(null);

    const [showFeatureInput, setShowFeatureInput] = useState(false);

    const { featuresByProjectId, addFeature, renameFeature, deleteFeature } = useProjects();
    const { tasks, addTask, updateTask, refreshTasks } = useTasks();
    const reportError = useReportError();
    const projectTasks = tasks.filter((t) => t.project_id === project.id);
    const features = featuresByProjectId[project.id] ?? NO_FEATURES;
    const notesFeature = features.find((f) => f.id === notesFeatureId);
    const closeNotes = useCallback(() => setNotesFeatureId(null), []);

    // Also reloads them when a task arrives in a feature created elsewhere (an agent).
    useLoadTaskFeatures(project.id);

    const rows: Row[] = [
        { key: GENERAL_ROW, name: "General", featureId: null, hasNotes: false },
        ...features.map((f) => ({ key: f.id, name: f.name, featureId: f.id, hasNotes: f.has_notes })),
    ];

    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

    // dragover fires continuously; only re-render when the hovered cell changes.
    const hoverCell = (status: TaskStatus, feature_id: string | null) => {
        setDropTarget((prev) =>
            prev?.status === status && prev.feature_id === feature_id ? prev : { status, feature_id },
        );
    };

    // Dragging near the board's edges scrolls it. Content moving under a still pointer
    // may not fire dragover promptly, so re-pick the hovered cell after each scroll step.
    const boardRef = useRef<HTMLDivElement>(null);
    useDragAutoScroll(boardRef, draggingId !== null, (x, y) => {
        const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>(".kb-cell");
        const { row, status } = cell?.dataset ?? {};
        if (row && status) hoverCell(status as TaskStatus, row === GENERAL_ROW ? null : row);
        else setDropTarget(null);
    });

    const editingTask = projectTasks.find((t) => t.id === editingTaskId);
    const viewingTask = projectTasks.find((t) => t.id === viewingTaskId);
    const editingStatus = editingTask ? statusOf(editingTask) : null;

    // Opening the form widens its column, which can push the form past the board's
    // visible edge; bring it into view.
    const editWrapperRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        editWrapperRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [editingTaskId]);

    // Rows whose Complete column shows every completed task. In memory only.
    const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
    const setRowExpanded = (rowKey: string, expanded: boolean) => {
        setExpandedRows((prev) => {
            const next = new Set(prev);
            if (expanded) next.add(rowKey);
            else next.delete(rowKey);
            return next;
        });
    };

    // Collapsed completed-card counts, measured before paint whenever the cards, column
    // widths or a row's label cell can change, and whenever the board resizes.
    const gridRef = useRef<HTMLDivElement>(null);
    const [fitCounts, setFitCounts] = useState<Record<string, number>>({});
    const remeasure = useCallback(() => {
        if (!gridRef.current) return;
        const next = measureFitCounts(gridRef.current);
        setFitCounts((prev) => (sameCounts(prev, next) ? prev : next));
    }, []);
    useLayoutEffect(remeasure, [remeasure, tasks, features, editingTaskId, formRow]);
    useEffect(() => {
        if (!gridRef.current) return;
        const observer = new ResizeObserver(remeasure);
        observer.observe(gridRef.current);
        return () => observer.disconnect();
    }, [remeasure]);

    const handleDrop = () => {
        setDraggingId(null);
        setDropTarget(null);
        const draggedTask = projectTasks.find((t) => t.id === draggingId);
        if (!draggedTask || !dropTarget) return;
        if (draggedTask.status !== dropTarget.status || draggedTask.feature_id !== dropTarget.feature_id) {
            updateTask(draggedTask.id, dropTarget).catch((err) => reportError("Couldn't move task", err));
        }
    };

    return (
        <div className="kanban-container">
            <div className="kanban-header">
                <span className="kanban-title">Tasks</span>
            </div>
            <div ref={boardRef} className="kb-board themed-scroll">
                <div ref={gridRef} className="kb-grid" style={{ gridTemplateColumns: gridColumns(editingStatus) }}>
                    <div className="kb-corner" />
                    {STATUSES.map((s) => (
                        <div key={s.key} className={`kb-status-header kb-status-${s.key}`}>
                            {s.label}
                        </div>
                    ))}

                    {rows.map((row) => {
                        const rowTasks = projectTasks.filter((t) => t.feature_id === row.featureId);
                        return (
                            <Fragment key={row.key}>
                                <div className="kb-feature-label" data-row={row.key}>
                                    <FeatureLabel
                                        name={row.name}
                                        featureId={row.featureId}
                                        onLayoutChange={remeasure}
                                        hasNotes={row.hasNotes}
                                        notesOpen={row.featureId !== null && row.featureId === notesFeatureId}
                                        onOpenNotes={() => setNotesFeatureId(row.featureId)}
                                        onCloseNotes={closeNotes}
                                        onEdit={(name) => {
                                            if (!row.featureId || name === row.name) return;
                                            renameFeature(row.featureId, name).catch((err) =>
                                                reportError("Couldn't rename feature", err),
                                            );
                                        }}
                                        onDelete={() => {
                                            const id = row.featureId;
                                            if (!id) return;
                                            // Drop its notes edits rather than saving them to a
                                            // deleted feature; a failed delete re-enables saving.
                                            discardedNotes.add(id);
                                            unsavedNotes.delete(id);
                                            if (notesFeatureId === id) closeNotes();
                                            // Its tasks move to General server-side (feature_id set null).
                                            deleteFeature(id).then(
                                                () =>
                                                    refreshTasks().catch((err) =>
                                                        reportError("Couldn't refresh tasks", err),
                                                    ),
                                                (err) => {
                                                    discardedNotes.delete(id);
                                                    reportError("Couldn't delete feature", err);
                                                },
                                            );
                                        }}
                                    />
                                    {formRow === row.key ? (
                                        <div className="kb-task-form-wrapper">
                                            <TaskForm
                                                submitLabel="Add"
                                                onSubmit={(values) => {
                                                    addTask({
                                                        ...values,
                                                        project_id: project.id,
                                                        feature_id: row.featureId,
                                                    }).catch((err) => reportError("Couldn't add task", err));
                                                    setFormRow(null);
                                                }}
                                                onCancel={() => setFormRow(null)}
                                            />
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            className="kb-add-task-btn"
                                            onClick={() => setFormRow(row.key)}
                                        >
                                            + Add task
                                        </button>
                                    )}
                                </div>
                                {STATUSES.map((s) => {
                                    const isComplete = s.key === "complete";
                                    const cellTasks = rowTasks.filter((t) => statusOf(t) === s.key);
                                    const complete = isComplete
                                        ? completeCell({
                                              completed: cellTasks,
                                              sized: rowTasks.length > cellTasks.length,
                                              fit: fitCounts[row.key],
                                              expanded: expandedRows.has(row.key),
                                              editingTaskId,
                                              setExpanded: (expanded) => setRowExpanded(row.key, expanded),
                                          })
                                        : null;
                                    return (
                                        <div
                                            key={s.key}
                                            data-row={row.key}
                                            data-status={s.key}
                                            className={`kb-cell${isComplete ? " kb-cell-complete" : ""}${dropTarget?.feature_id === row.featureId && dropTarget.status === s.key ? " kb-cell-dragover" : ""}`}
                                            onDragOver={(e) => {
                                                e.preventDefault();
                                                hoverCell(s.key, row.featureId);
                                            }}
                                            onDragLeave={(e) => {
                                                // Ignore moves onto the cell's own children.
                                                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                                                setDropTarget(null);
                                            }}
                                            onDrop={handleDrop}
                                        >
                                            {(complete?.shown ?? cellTasks).map((t) =>
                                                editingTaskId === t.id ? (
                                                    <div
                                                        key={t.id}
                                                        ref={editWrapperRef}
                                                        className="kb-task-edit-wrapper"
                                                    >
                                                        <TaskForm
                                                            submitLabel="Save"
                                                            task={t}
                                                            onSubmit={(values) => {
                                                                updateTask(t.id, values).catch((err) =>
                                                                    reportError("Couldn't save task", err),
                                                                );
                                                                setEditingTaskId(null);
                                                            }}
                                                            onCancel={() => setEditingTaskId(null)}
                                                        />
                                                    </div>
                                                ) : (
                                                    <TaskCard
                                                        key={t.id}
                                                        task={t}
                                                        compact={isComplete}
                                                        dragging={draggingId === t.id}
                                                        onDragStart={() => setDraggingId(t.id)}
                                                        onDragEnd={() => {
                                                            setDraggingId(null);
                                                            setDropTarget(null);
                                                        }}
                                                        onEdit={() => setEditingTaskId(t.id)}
                                                        onOpen={() => setViewingTaskId(t.id)}
                                                    />
                                                ),
                                            )}
                                            {complete?.toggle}
                                            {complete?.measureLayer}
                                        </div>
                                    );
                                })}
                            </Fragment>
                        );
                    })}
                </div>
                {showFeatureInput ? (
                    <FeatureNameForm
                        submitLabel="Add"
                        placeholder="Feature name"
                        className="kb-feature-form"
                        onSubmit={(name) => {
                            addFeature(project.id, name).catch((err) => reportError("Couldn't add feature", err));
                            setShowFeatureInput(false);
                        }}
                        onCancel={() => setShowFeatureInput(false)}
                    />
                ) : (
                    <button type="button" className="kb-add-feature-btn" onClick={() => setShowFeatureInput(true)}>
                        + Add feature
                    </button>
                )}
            </div>
            {notesFeature && <FeatureNotesDrawer key={notesFeature.id} feature={notesFeature} onClose={closeNotes} />}
            {viewingTask && (
                <TaskDetailModal
                    task={viewingTask}
                    featureName={viewingTask.feature_id ? featureNameFor(viewingTask, featuresByProjectId) : "General"}
                    onEdit={() => {
                        setViewingTaskId(null);
                        setEditingTaskId(viewingTask.id);
                    }}
                    onClose={() => setViewingTaskId(null)}
                />
            )}
        </div>
    );
}

export default KanbanBoard;
