import { parseSnapshot, serializeSnapshot, type Snapshot } from "../lib/snapshot";

const KEY = "nexus.snapshot";

export function loadSnapshot(): Snapshot | null {
    try {
        return parseSnapshot(localStorage.getItem(KEY));
    } catch {
        return null;
    }
}

// Best effort: a failed save only costs the offline copy.
export function saveSnapshot(snapshot: Snapshot): void {
    try {
        localStorage.setItem(KEY, serializeSnapshot(snapshot));
    } catch {
        // Storage full or blocked.
    }
}
