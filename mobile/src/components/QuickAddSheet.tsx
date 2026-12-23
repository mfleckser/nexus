import type { EventCreate, TaskCreate } from "@nexus/shared";
import { addDays, calendarDaysBetween, startOfDay } from "@nexus/shared";
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { dayLabel, formatTime } from "../lib/format";
import {
    atMinutes,
    DEFAULT_TASK_DUE_MINUTES,
    defaultEventStart,
    deviceTimeZone,
    DURATIONS,
    eventCreateBody,
    stepMinutes,
    taskCreateBody,
} from "../lib/quickAdd";
import "./quickAddSheet.css";

type Kind = "task" | "event";

type Props = {
    canWrite: boolean;
    now: Date;
    onClose: () => void;
    onAddTask: (body: TaskCreate) => Promise<boolean>;
    onAddEvent: (body: EventCreate) => Promise<boolean>;
};

// Bottom sheet for adding a task (title + due day/time) or a one-off event
// (title + day + start/duration or all day).
export default function QuickAddSheet({ canWrite, now, onClose, onAddTask, onAddEvent }: Props) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleRef = useRef<HTMLInputElement>(null);
    const [kind, setKind] = useState<Kind>("task");
    const [title, setTitle] = useState("");
    const [day, setDay] = useState(() => startOfDay(now));
    const [dueMinutes, setDueMinutes] = useState(DEFAULT_TASK_DUE_MINUTES);
    const [allDay, setAllDay] = useState(false);
    const [startMinutes, setStartMinutes] = useState(() => defaultEventStart(now));
    const [duration, setDuration] = useState<number>(60);
    const [saving, setSaving] = useState(false);

    const canSubmit = canWrite && !saving && title.trim().length > 0;
    const dayOffset = calendarDaysBetween(now, day);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!canSubmit) return;
        setSaving(true);
        const ok =
            kind === "task"
                ? await onAddTask(taskCreateBody(title, day, dueMinutes))
                : await onAddEvent(
                      eventCreateBody({
                          title,
                          day,
                          allDay,
                          startMinutes,
                          durationMinutes: duration,
                          timeZone: deviceTimeZone(),
                      }),
                  );
        setSaving(false);
        if (ok) onClose();
    };

    // Focused here rather than with autoFocus, which runs before the dialog is
    // shown; still inside the tap that opened it, or iOS won't bring up the keyboard.
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        titleRef.current?.focus();
        return () => dialog?.close();
    }, []);

    // iOS lays the keyboard over the page instead of shrinking it, so fit the
    // dialog to the part that's still visible to keep the sheet above it.
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        const viewport = window.visualViewport;
        if (!dialog || !viewport) return;
        const fit = () => {
            dialog.style.top = `${viewport.offsetTop}px`;
            dialog.style.height = `${viewport.height}px`;
        };
        fit();
        viewport.addEventListener("resize", fit);
        viewport.addEventListener("scroll", fit);
        return () => {
            viewport.removeEventListener("resize", fit);
            viewport.removeEventListener("scroll", fit);
        };
    }, []);

    return (
        <dialog
            ref={dialogRef}
            className="quick-add"
            aria-label="Quick add"
            onCancel={(e) => {
                e.preventDefault();
                onClose();
            }}
            // A tap on the dialog itself is one outside the sheet.
            onClick={(e) => e.target === e.currentTarget && onClose()}
        >
            <form className="quick-add-sheet" onSubmit={submit}>
                <div className="quick-add-segment" role="tablist">
                    {(["task", "event"] as const).map((k) => (
                        <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>
                            {k === "task" ? "Task" : "Event"}
                        </button>
                    ))}
                </div>

                <input
                    ref={titleRef}
                    className="quick-add-title"
                    placeholder={kind === "task" ? "Task title" : "Event title"}
                    aria-label={kind === "task" ? "Task title" : "Event title"}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    autoComplete="off"
                    enterKeyHint="done"
                />

                <Field label="Day">
                    <Stepper
                        label={dayLabel(day, now)}
                        onPrev={() => setDay((d) => addDays(d, -1))}
                        onNext={() => setDay((d) => addDays(d, 1))}
                        prevDisabled={dayOffset <= 0}
                    />
                </Field>

                {kind === "task" ? (
                    <Field label="Due">
                        <Stepper
                            label={formatTime(atMinutes(day, dueMinutes))}
                            onPrev={() => setDueMinutes((m) => stepMinutes(m, -1))}
                            onNext={() => setDueMinutes((m) => stepMinutes(m, 1))}
                        />
                    </Field>
                ) : (
                    <>
                        <Field label="All day">
                            <input
                                type="checkbox"
                                role="switch"
                                className="quick-add-switch"
                                aria-label="All day"
                                checked={allDay}
                                onChange={(e) => setAllDay(e.target.checked)}
                            />
                        </Field>
                        {!allDay && (
                            <>
                                <Field label="Start">
                                    <Stepper
                                        label={formatTime(atMinutes(day, startMinutes))}
                                        onPrev={() => setStartMinutes((m) => stepMinutes(m, -1))}
                                        onNext={() => setStartMinutes((m) => stepMinutes(m, 1))}
                                    />
                                </Field>
                                <Field label="Length">
                                    <div className="quick-add-chips" role="radiogroup" aria-label="Length">
                                        {DURATIONS.map((d) => (
                                            <button
                                                key={d}
                                                type="button"
                                                role="radio"
                                                aria-checked={duration === d}
                                                onClick={() => setDuration(d)}
                                            >
                                                {d < 60 ? `${d}m` : `${d / 60}h`}
                                            </button>
                                        ))}
                                    </div>
                                </Field>
                            </>
                        )}
                    </>
                )}

                {!canWrite && <p className="quick-add-offline">Offline: adding is off until Nexus is back.</p>}

                <div className="quick-add-actions">
                    <button type="button" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="primary" disabled={!canSubmit}>
                        {saving ? "Adding…" : "Add"}
                    </button>
                </div>
            </form>
        </dialog>
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="quick-add-field">
            <span className="quick-add-label">{label}</span>
            {children}
        </div>
    );
}

type StepperProps = { label: string; onPrev: () => void; onNext: () => void; prevDisabled?: boolean };

function Stepper({ label, onPrev, onNext, prevDisabled = false }: StepperProps) {
    return (
        <div className="quick-add-stepper">
            <button type="button" onClick={onPrev} disabled={prevDisabled} aria-label="Earlier">
                ‹
            </button>
            <span>{label}</span>
            <button type="button" onClick={onNext} aria-label="Later">
                ›
            </button>
        </div>
    );
}
