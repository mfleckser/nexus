import { createNexusClient, Transport } from "@nexus/shared";
import type { ApiMethod } from "../../../shared/ipc";

// Requests go through the main process (window.api), which adds the backend
// origin, token and client name. The shared client speaks uppercase methods;
// the IPC channel uses lowercase, and main checks them.
const ipcTransport: Transport = ({ method, path, body }) =>
    window.api.request(method.toLowerCase() as ApiMethod, path, body);

export const api = createNexusClient(ipcTransport);

// JSON wire form of a value: Date fields travel as ISO strings.
type WireValue<V> = V extends Date ? string : V;
type Wire<T> = { [K in keyof T]: WireValue<T[K]> };

export function toWire<T extends object>(data: T): Wire<T> {
    return Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]),
    ) as Wire<T>;
}

export const parseDate = (value: string): Date => new Date(value);
export const parseNullableDate = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);
