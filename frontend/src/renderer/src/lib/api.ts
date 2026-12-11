import type { ApiMethod } from "../../../shared/ipc";

async function request<T>(method: ApiMethod, path: string, body?: unknown): Promise<T> {
    const result = await window.api.request(method, path, body);
    if (!result.ok) throw new Error(result.message);
    // The backend's JSON is trusted to match the declared shape.
    return result.data as T;
}

export const api = {
    get: <T>(path: string): Promise<T> => request<T>("get", path),
    post: <T>(path: string, body: unknown): Promise<T> => request<T>("post", path, body),
    put: <T>(path: string, body: unknown): Promise<T> => request<T>("put", path, body),
    delete: <T>(path: string): Promise<T> => request<T>("delete", path),
};

// JSON wire form of a row type: Date fields arrive as ISO strings.
export type Wire<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };

export const parseDate = (value: string): Date => new Date(value);
export const parseNullableDate = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);
