import type { Task } from "../types";
import { calendarDaysBetween } from "./time";

export type TaskGroup = "overdue" | "today" | "week" | "future" | "none";

// The main task list's group for a task, by calendar days until it's due; null hides
// it. Completed tasks leave Overdue and No Due Date but stay in the dated groups.
export function taskGroup(task: Pick<Task, "due_at" | "status">, now: Date): TaskGroup | null {
    if (task.due_at === null) return task.status === "complete" ? null : "none";
    const days = calendarDaysBetween(now, task.due_at);
    if (days < 0) return task.status === "complete" ? null : "overdue";
    if (days === 0) return "today";
    return days <= 7 ? "week" : "future";
}
