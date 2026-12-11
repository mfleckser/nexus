import "./taskPin.css";
import { useRef, useState } from "react";
import { DueTask } from "@renderer/types";
import { useTasks } from "@renderer/features/tasks/useTasks";
import useTaskItem from "@renderer/features/calendar/useTaskItem";
import { formatTime, MINUTES_PER_DAY, shiftDays } from "@renderer/lib/time";
import useReportError from "@renderer/hooks/useReportError";
import { DayMarker } from "@renderer/lib/eventLayout";
import { clamp, clampedDayColumn, snapTo, useChipDrag } from "@renderer/features/calendar/drag";
import { PX_PER_MIN, TASK_PIN_HEIGHT, TASK_PIN_INSET, TASK_SNAP_MINUTES } from "@renderer/features/calendar/constants";
import { pressableProps } from "@renderer/lib/pressable";
import "@renderer/components/taskCheck.css";

type TaskPinProps = {
    // The task (due date non-null for anything on the calendar), its due day
    // and its place within that day.
    pin: DayMarker<DueTask>;
    // Day columns in the grid: 7 in week view, 1 in day view.
    dayCount: number;
};

function TaskPin({ pin, dayCount }: TaskPinProps): React.JSX.Element {
    const { item: task, dayIndex } = pin;
    const { updateTask } = useTasks();
    const reportError = useReportError();
    const pinRef = useRef<HTMLDivElement>(null);
    // Position in the grid (px) while dragged, at the width it had when
    // grabbed so it can't widen past the grid.
    const [dragPos, setDragPos] = useState<{ left: number; top: number; width: number } | null>(null);
    const { done, toggleComplete, featureName, popoverOpen, togglePopover, overlays } = useTaskItem(task, pinRef);

    const due = task.due_at;
    const cancelled = task.status === "cancelled";
    const blocked = task.status === "blocked";

    const drag = useChipDrag(pinRef, {
        onMove: (e, press) =>
            setDragPos({
                left: e.clientX - press.parent.left - press.grab.x,
                top: e.clientY - press.parent.top - press.grab.y,
                width: press.chip.width,
            }),
        onDrop: (e, press) => {
            setDragPos(null);
            const newDayIndex = clampedDayColumn(e.clientX, press.parent, dayCount);
            const rawMins = (e.clientY - press.parent.top - press.grab.y) / PX_PER_MIN;
            const mins = clamp(snapTo(rawMins, TASK_SNAP_MINUTES), 0, MINUTES_PER_DAY - TASK_SNAP_MINUTES);
            const newDue = shiftDays(due, newDayIndex - dayIndex);
            newDue.setHours(0, mins, 0, 0);
            if (newDue.getTime() === due.getTime()) return;
            updateTask(task.id, { due_at: newDue }).catch((err) => reportError("Couldn't move task", err));
        },
    });

    // Inset within its slot of the day column.
    const style: React.CSSProperties = dragPos
        ? { ...dragPos, height: TASK_PIN_HEIGHT }
        : {
              left: `calc(${((dayIndex + pin.left) * 100) / dayCount}% + ${TASK_PIN_INSET}px)`,
              top: pin.startMin * PX_PER_MIN,
              width: `calc(${(pin.width * 100) / dayCount}% - ${2 * TASK_PIN_INSET}px)`,
              height: TASK_PIN_HEIGHT,
          };

    return (
        <>
            <div
                ref={pinRef}
                className={`task-pin${done ? " done" : ""}${cancelled ? " cancelled" : ""}${blocked ? " blocked" : ""}${dragPos ? " dragging" : ""}`}
                style={style}
                title={featureName ? `${task.title} · ${featureName}` : task.title}
                {...pressableProps(togglePopover, drag.swallowsClick)}
                aria-expanded={popoverOpen}
                onMouseDown={drag.onMouseDown}
            >
                <div className="task-pin-body">
                    <button
                        type="button"
                        className={`task-check-btn tint-hover${done ? " is-done" : ""}${blocked ? " is-blocked" : ""}${cancelled ? " is-cancelled" : ""}`}
                        aria-label={done ? "Mark incomplete" : "Mark complete"}
                        aria-pressed={done}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleComplete();
                        }}
                    />
                    <span className="task-pin-title">
                        {task.title}
                        {featureName && <span className="task-pin-feature">{featureName}</span>}
                    </span>
                    <span className="task-pin-time">{formatTime(due)}</span>
                </div>
            </div>
            {overlays}
        </>
    );
}

export default TaskPin;
