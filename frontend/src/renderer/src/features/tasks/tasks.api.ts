import { Task } from "@renderer/types";
import { api, parseDate, parseNullableDate, Wire } from "@renderer/lib/api";

// Fields a PUT may change (event_id: the task's time block on the calendar).
export type TaskUpdate = Partial<
    Pick<Task, "title" | "description" | "due_at" | "status" | "project_id" | "feature_id" | "event_id">
>;

// A POST's fields.
export type NewTask = Pick<Task, "title" | "description" | "due_at"> & Partial<Pick<Task, "project_id" | "feature_id">>;

function parseTask(t: Wire<Task>): Task {
    return {
        ...t,
        created_at: parseDate(t.created_at),
        updated_at: parseDate(t.updated_at),
        due_at: parseNullableDate(t.due_at),
        completed_at: parseNullableDate(t.completed_at),
    };
}

async function getTasks(): Promise<Task[]> {
    const raw = await api.get<Wire<Task>[]>("/tasks");
    return raw.map(parseTask);
}

// Resolves to the created row.
async function addTask(data: NewTask): Promise<Task> {
    return parseTask(await api.post<Wire<Task>>("/tasks", data));
}

// Resolves to the updated row.
async function updateTask(id: string, data: TaskUpdate): Promise<Task> {
    return parseTask(await api.put<Wire<Task>>(`/tasks/${id}`, data));
}

function deleteTask(id: string): Promise<unknown> {
    return api.delete(`/tasks/${id}`);
}

export { getTasks, addTask, updateTask, deleteTask };
