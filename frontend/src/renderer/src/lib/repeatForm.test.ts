import { describe, expect, it } from "vitest";
import { customFormFrom, customFormToRecurrence, defaultCustomForm, initialRepeatState } from "./repeatForm";
import { Recurrence } from "./rrule";

const local = (y: number, mo: number, d: number, h = 0, mi = 0): Date => new Date(y, mo - 1, d, h, mi);

// Wednesday 2026-09-30, 10:00 local.
const START = local(2026, 9, 30, 10);

describe("customFormFrom / customFormToRecurrence", () => {
    it("round-trips rules the form can show", () => {
        const recs: Recurrence[] = [
            { freq: "DAILY", interval: 3, byday: [], end: { type: "never" } },
            { freq: "WEEKLY", interval: 2, byday: ["MO", "FR"], end: { type: "count", n: 4 } },
            { freq: "MONTHLY", interval: 1, byday: [], end: { type: "until", date: local(2027, 3, 30) } },
        ];
        for (const rec of recs) expect(customFormToRecurrence(customFormFrom(rec, START), START)).toEqual(rec);
    });

    it("seeds the fields a rule doesn't set from the start", () => {
        expect(defaultCustomForm(START)).toEqual({
            freq: "WEEKLY",
            interval: "1",
            byday: ["WE"],
            endType: "never",
            until: "2026-10-30",
            count: "10",
        });
        // Switching a daily rule to weekly offers the start's weekday.
        expect(customFormFrom({ freq: "DAILY", interval: 1, byday: [], end: { type: "never" } }, START).byday).toEqual([
            "WE",
        ]);
    });

    it("rejects forms the backend would refuse", () => {
        const form = defaultCustomForm(START);
        expect(customFormToRecurrence({ ...form, interval: "0" }, START)).toBeNull();
        expect(customFormToRecurrence({ ...form, interval: "1.5" }, START)).toBeNull();
        expect(customFormToRecurrence({ ...form, byday: [] }, START)).toBeNull();
        expect(customFormToRecurrence({ ...form, endType: "count", count: "1001" }, START)).toBeNull();
        expect(customFormToRecurrence({ ...form, endType: "until", until: "" }, START)).toBeNull();
        expect(customFormToRecurrence({ ...form, endType: "until", until: "2076-10-01" }, START)).toBeNull();
        // Ends before the first Monday on or after the start: no occurrences.
        expect(
            customFormToRecurrence({ ...form, byday: ["MO"], endType: "until", until: "2026-10-04" }, START),
        ).toBeNull();
        expect(
            customFormToRecurrence({ ...form, byday: ["MO"], endType: "until", until: "2026-10-05" }, START)?.end,
        ).toEqual({ type: "until", date: local(2026, 10, 5) });
    });

    it("drops weekdays for other frequencies", () => {
        expect(customFormToRecurrence({ ...defaultCustomForm(START), freq: "MONTHLY" }, START)?.byday).toEqual([]);
    });

    it("keeps a rule's week start through edits of a weekly rule", () => {
        const rec: Recurrence = { freq: "WEEKLY", interval: 2, byday: ["TU"], end: { type: "never" }, wkst: "SU" };
        const form = customFormFrom(rec, START);
        expect(customFormToRecurrence({ ...form, byday: ["TU", "SA"] }, START)?.wkst).toBe("SU");
        expect(customFormToRecurrence({ ...form, freq: "DAILY" }, START)?.wkst).toBeUndefined();
    });
});

describe("initialRepeatState", () => {
    it("picks the matching preset, the custom form, or keeps an unknown rule", () => {
        expect(initialRepeatState(null, START)).toMatchObject({ mode: "none", unknown: false });
        expect(initialRepeatState("FREQ=WEEKLY;BYDAY=WE", START)).toMatchObject({ mode: "weekly", unknown: false });
        expect(initialRepeatState("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", START)).toMatchObject({
            mode: "custom",
            unknown: false,
            custom: { interval: "2", byday: ["MO"] },
        });
        expect(initialRepeatState("FREQ=HOURLY", START)).toMatchObject({ mode: "custom", unknown: true });
    });
});
