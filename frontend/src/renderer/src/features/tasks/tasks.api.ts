import type { Task as ApiTask } from "@nexus/shared";
import { Task } from "@renderer/types";
import { api, parseDate, parseNullableDate, toWire } from "@renderer/lib/api";

// Fields a PUT may change (event_id: the task's time block on the calendar).
export type TaskUpdate = Partial<
    Pick<Task, "title" | "description" | "due_at" | "status" | "project_id" | "feature_id" | "event_id">
>;

// A POST's fields.
export type NewTask = Pick<Task, "title" | "description" | "due_at"> & Partial<Pick<Task, "project_id" | "feature_id">>;

function parseTask(t: ApiTask): Task {
    const { created_via, ...rest } = t;
    return {
        ...rest,
        created_at: parseDate(t.created_at),
        updated_at: parseDate(t.updated_at),
        due_at: parseNullableDate(t.due_at),
        completed_at: parseNullableDate(t.completed_at),
    };
}

export async function getTasks(): Promise<Task[]> {
    const raw = await api.listTasks();
    return raw.map(parseTask);
}

// Resolves to the created row.
export async function addTask(data: NewTask): Promise<Task> {
    return parseTask(await api.createTask(toWire(data)));
}

// Resolves to the updated row.
export async function updateTask(id: string, data: TaskUpdate): Promise<Task> {
    return parseTask(await api.updateTask(id, toWire(data)));
}

export function deleteTask(id: string): Promise<unknown> {
    return api.deleteTask(id);
}
