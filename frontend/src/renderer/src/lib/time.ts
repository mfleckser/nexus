export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

// All day arithmetic below builds dates from local y/m/d/h/m fields rather
// than adding multiples of 86400000 ms, so it stays on local midnight (and on
// the same wall-clock time) across DST transitions, when a day is 23 or 25 h.

export const MINUTES_PER_DAY = 24 * 60;

export const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// Midnight `n` calendar days after d's day.
export const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// Same wall-clock time, `n` calendar days later.
export const shiftDays = (d: Date, n: number): Date =>
    new Date(
        d.getFullYear(),
        d.getMonth(),
        d.getDate() + n,
        d.getHours(),
        d.getMinutes(),
        d.getSeconds(),
        d.getMilliseconds(),
    );

// Midnight of the Sunday on or before d.
export const startOfWeek = (d: Date): Date => addDays(d, -d.getDay());

// Whole calendar days from a's day to b's day (negative if b is earlier).
export const calendarDaysBetween = (a: Date, b: Date): number =>
    Math.round(
        (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) /
            86400000,
    );

export const addMinutes = (d: Date, minutes: number): Date => new Date(d.getTime() + minutes * 60000);

// Whole minutes from a to b (negative if b is earlier).
export const minutesBetween = (a: Date, b: Date): number => Math.round((b.getTime() - a.getTime()) / 60000);

// Wall-clock minutes since local midnight.
export const minutesIntoDay = (d: Date): number => d.getHours() * 60 + d.getMinutes();

// `minutes` of wall-clock time into d's day (may roll into the next day).
export const atMinutes = (day: Date, minutes: number): Date =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);

// "9:05 AM"
export const formatTime = (d: Date): string => {
    const h = d.getHours();
    const m = d.getMinutes();
    const hh = h % 12 || 12;
    const mm = m.toString().padStart(2, "0");
    return `${hh}:${mm} ${h >= 12 ? "PM" : "AM"}`;
};

export const pad = (n: number): string => String(n).padStart(2, "0");

// Weekday labels, Sunday first (Date.getDay() order and the calendar's week start).
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Values for <input type="date"> / <input type="time">, in local time.
export const toDateInput = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toTimeInput = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Value for an <input type="datetime-local">, in local time.
export const toDatetimeLocal = (d: Date | null): string => (d ? `${toDateInput(d)}T${toTimeInput(d)}` : "");

// Local instant from date ("YYYY-MM-DD") and time ("HH:MM") input values;
// null while either is empty or out of range (e.g. mid-edit).
export function parseDateTimeInputs(dateStr: string, timeStr: string): Date | null {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    const tm = /^(\d{2}):(\d{2})$/.exec(timeStr);
    if (!dm || !tm) return null;
    const [y, mo, d, h, mi] = [Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2])];
    const result = new Date(y, mo, d, h, mi);
    // Reject overflow (Feb 30 → Mar 2, 25:00 → next day).
    if (result.getFullYear() !== y || result.getMonth() !== mo || result.getDate() !== d || h > 23 || mi > 59) {
        return null;
    }
    return result;
}

// Local midnight of a date input's value ("YYYY-MM-DD"); null as above.
export const parseDateInput = (dateStr: string): Date | null => parseDateTimeInputs(dateStr, "00:00");

// "Nov 3, 2026"
export const formatDateDisplay = (d: Date): string =>
    d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

// How long ago `d` was, relative to `now`: "just now", "5 min ago", "3 hours ago",
// "yesterday", "4 days ago", then the date ("Nov 3, 2026") from a week on.
export function formatRelativeTime(d: Date, now: Date): string {
    const minutes = Math.floor((now.getTime() - d.getTime()) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 24 * 60) {
        const hours = Math.floor(minutes / 60);
        return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
    }
    const days = calendarDaysBetween(d, now);
    if (days <= 1) return "yesterday";
    if (days < 7) return `${days} days ago`;
    return formatDateDisplay(d);
}

export function formatDueDisplay(d: Date | null): string {
    if (!d) return "No due date";
    return d.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

// Header label for the days first..last (inclusive): "Sep 2026", or for a span
// across months "Sep – Oct 2026", or across years "Dec 2026 – Jan 2027".
export function formatMonthSpan(first: Date, last: Date): string {
    const [fm, fy, lm, ly] = [first.getMonth(), first.getFullYear(), last.getMonth(), last.getFullYear()];
    if (fy !== ly) return `${MONTH_NAMES[fm]} ${fy} – ${MONTH_NAMES[lm]} ${ly}`;
    if (fm !== lm) return `${MONTH_NAMES[fm]} – ${MONTH_NAMES[lm]} ${fy}`;
    return `${MONTH_NAMES[fm]} ${fy}`;
}
