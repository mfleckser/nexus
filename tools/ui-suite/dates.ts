/**
 * Dates for the tests, all relative to today. The app's clock starts at noon today
 * (fixtures.ts), so a run near midnight sees one day throughout.
 *
 * Give events a day of the shown week, `weekDay(0)` (Sunday) to `weekDay(6)`, so they're
 * on screen whatever day it is, and a time from 9:00 to 17:00, away from DST changes.
 */

// NEXUS_UI_TODAY=2027-03-13 runs the suite as if on that day.
const [year, month, day] = process.env.NEXUS_UI_TODAY?.split("-").map(Number) ?? [];
const now = new Date();

export const NOON = year
    ? new Date(year, month - 1, day, 12)
    : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);

/** Column of today in the week view, 0 (Sunday) to 6. */
export const TODAY = NOON.getDay();

/** "14:30" on a day of the shown week. Past 6 is next week, below 0 last week. */
export function weekDay(column: number, time = "00:00"): Date {
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(NOON.getFullYear(), NOON.getMonth(), NOON.getDate() - TODAY + column, hours, minutes);
}

/** "14:30" on the day `days` after today. */
export const fromToday = (days: number, time = "00:00"): Date => weekDay(TODAY + days, time);

/** The zone the app and the tests run in (playwright.config.ts sets it). */
export const TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const pad = (n: number) => String(n).padStart(2, "0");

/** Value of an <input type="date">. */
export const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Value of an <input type="datetime-local">. */
export const dateTimeInput = (d: Date) => `${dateInput(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
