import { Task } from "@renderer/types";
import { useTasks } from "@renderer/features/tasks/useTasks";
import useReportError from "@renderer/hooks/useReportError";

// Ticks a task complete, or back to todo when it already is.
export default function useToggleComplete(): (task: Task) => void {
    const { updateTask } = useTasks();
    const reportError = useReportError();
    return (task) => {
        updateTask(task.id, { status: task.status === "complete" ? "todo" : "complete" }).catch((err) =>
            reportError("Couldn't update task", err),
        );
    };
}
