import { createContext, useCallback, useContext, useEffect, useMemo, ReactNode } from "react";
import * as tasksApi from "@renderer/features/tasks/tasks.api";
import { Task } from "@renderer/types";
import useNow from "@renderer/hooks/useNow";
import useReportError from "@renderer/hooks/useReportError";
import useSyncedList from "@renderer/hooks/useSyncedList";

type TasksContextValue = {
    tasks: Task[];
    addTask: (data: tasksApi.NewTask) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    updateTask: (id: string, data: tasksApi.TaskUpdate) => Promise<void>;
    deleteTask: (id: string) => Promise<void>;
    // Refetch now, e.g. after an event delete cleared tasks' event_id server-side.
    refreshTasks: () => Promise<void>;
};

const TasksContext = createContext<TasksContextValue | null>(null);

// Mirrors the backend's completed_at stamping so an optimistic status change sorts
// right away (the Complete column orders by it); the saved row replaces it.
function completionStamp(task: Task, data: tasksApi.TaskUpdate): Partial<Task> {
    if (data.status === undefined || data.status === task.status) return {};
    return { completed_at: data.status === "complete" ? new Date() : null };
}

export function TasksProvider({ children }: { children: ReactNode }) {
    const { rows: tasks, refresh, add, update, remove } = useSyncedList(tasksApi.getTasks);
    const now = useNow(15000);
    const reportError = useReportError();

    useEffect(() => {
        refresh().catch((err) => reportError("Couldn't refresh tasks", err));
    }, [now, refresh, reportError]);

    const addTask = useCallback(
        async (data: tasksApi.NewTask) => {
            await add(() => tasksApi.addTask(data));
        },
        [add],
    );

    const updateTask = useCallback(
        (id: string, data: tasksApi.TaskUpdate) =>
            update(
                id,
                () => tasksApi.updateTask(id, data),
                (t) => ({ ...t, ...data, ...completionStamp(t, data) }),
            ),
        [update],
    );

    const deleteTask = useCallback((id: string) => remove(id, () => tasksApi.deleteTask(id)), [remove]);

    const value = useMemo(
        () => ({ tasks, addTask, updateTask, deleteTask, refreshTasks: refresh }),
        [tasks, addTask, updateTask, deleteTask, refresh],
    );

    return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- provider and hook share the private context; HMR reloads this file fully
export function useTasks(): TasksContextValue {
    const ctx = useContext(TasksContext);
    if (!ctx) throw new Error("useTasks must be used within TasksProvider");
    return ctx;
}
