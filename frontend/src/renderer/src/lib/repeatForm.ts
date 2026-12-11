// State of the event form's Repeat picker: a preset, or a custom rule edited
// as strings. Converts to and from the Recurrence subset in rrule.ts.

import {
    firstOccurrenceDay,
    matchPreset,
    MAX_COUNT,
    maxUntilDate,
    parseRrule,
    presetRecurrence,
    Recurrence,
    RecurrenceFreq,
    RepeatPreset,
    weekdayOf,
    Weekday,
} from "@nexus/shared";
import { parseDateInput, toDateInput } from "./time";

export type RepeatMode = RepeatPreset | "custom";

// Editable (string-valued) mirror of a Recurrence for the custom sub-form.
export type CustomRepeatForm = {
    freq: RecurrenceFreq;
    interval: string;
    byday: Weekday[];
    endType: "never" | "until" | "count";
    until: string; // YYYY-MM-DD
    count: string;
    // Not editable; carried over from the rule (see Recurrence).
    wkst?: Weekday;
};

export function customFormFrom(rec: Recurrence, start: Date): CustomRepeatForm {
    return {
        freq: rec.freq,
        interval: String(rec.interval),
        byday: rec.byday.length ? rec.byday : [weekdayOf(start)],
        endType: rec.end.type,
        until: toDateInput(
            rec.end.type === "until"
                ? rec.end.date
                : new Date(start.getFullYear(), start.getMonth() + 1, start.getDate()),
        ),
        count: rec.end.type === "count" ? String(rec.end.n) : "10",
        wkst: rec.wkst,
    };
}

// null = the form doesn't describe a valid rule yet (Save is disabled).
export function customFormToRecurrence(form: CustomRepeatForm, start: Date): Recurrence | null {
    const interval = Number(form.interval);
    if (!Number.isInteger(interval) || interval < 1) return null;
    if (form.freq === "WEEKLY" && !form.byday.length) return null;
    const rec: Recurrence = {
        freq: form.freq,
        interval,
        byday: form.freq === "WEEKLY" ? form.byday : [],
        end: { type: "never" },
    };
    if (form.freq === "WEEKLY" && form.wkst) rec.wkst = form.wkst;
    if (form.endType === "until") {
        // Backend 400s on UNTIL > 50y and on rules with no occurrences at all.
        const date = parseDateInput(form.until);
        const first = firstOccurrenceDay(rec, start);
        if (!date || !first || date < first || date > maxUntilDate(start)) return null;
        rec.end = { type: "until", date };
    } else if (form.endType === "count") {
        const n = Number(form.count);
        if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) return null;
        rec.end = { type: "count", n };
    }
    return rec;
}

export const defaultCustomForm = (start: Date): CustomRepeatForm =>
    customFormFrom(presetRecurrence("weekly", start)!, start);

// The picker for an event's existing rule. `unknown`: the rule is outside
// the picker's subset (shown as "Custom rule" and kept as-is).
export function initialRepeatState(
    rrule: string | null | undefined,
    start: Date,
): { mode: RepeatMode; custom: CustomRepeatForm; unknown: boolean } {
    if (!rrule) return { mode: "none", custom: defaultCustomForm(start), unknown: false };
    const rec = parseRrule(rrule, start);
    if (!rec) return { mode: "custom", custom: defaultCustomForm(start), unknown: true };
    return { mode: matchPreset(rec, start) ?? "custom", custom: customFormFrom(rec, start), unknown: false };
}
