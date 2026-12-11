import { describe, expect, it } from "vitest";
import { taskGroup } from "./taskGroups";
import type { TaskStatus } from "../types";

describe("taskGroup", () => {
    // Local time, mid-afternoon.
    const now = new Date(2026, 11, 11, 15, 0);
    const task = (due: Date | null, status: TaskStatus = "todo") => ({ due_at: due, status });
    const day = (offset: number, hour = 12) => new Date(2026, 11, 11 + offset, hour);

    it("groups by calendar days, not hours", () => {
        expect(taskGroup(task(day(0, 9)), now)).toBe("today");
        expect(taskGroup(task(day(0, 23)), now)).toBe("today");
        expect(taskGroup(task(day(-1, 23)), now)).toBe("overdue");
        expect(taskGroup(task(day(1, 0)), now)).toBe("week");
    });

    it("splits the week from the future at 7 days", () => {
        expect(taskGroup(task(day(7)), now)).toBe("week");
        expect(taskGroup(task(day(8)), now)).toBe("future");
    });

    it("puts undated tasks in No Due Date", () => {
        expect(taskGroup(task(null), now)).toBe("none");
        expect(taskGroup(task(null, "blocked"), now)).toBe("none");
    });

    it("hides completed tasks only when overdue or undated", () => {
        expect(taskGroup(task(day(-2), "complete"), now)).toBeNull();
        expect(taskGroup(task(null, "complete"), now)).toBeNull();
        expect(taskGroup(task(day(0), "complete"), now)).toBe("today");
        expect(taskGroup(task(day(3), "complete"), now)).toBe("week");
        expect(taskGroup(task(day(30), "complete"), now)).toBe("future");
    });

    it("keeps cancelled tasks where their dates put them", () => {
        expect(taskGroup(task(day(-2), "cancelled"), now)).toBe("overdue");
        expect(taskGroup(task(null, "cancelled"), now)).toBe("none");
    });
});
