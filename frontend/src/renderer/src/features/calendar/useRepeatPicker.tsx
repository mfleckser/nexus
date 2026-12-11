import { useId, useState } from "react";
import {
    buildRrule,
    describeRecurrence,
    MAX_COUNT,
    maxUntilDate,
    presetLabel,
    presetRecurrence,
    RecurrenceFreq,
    RepeatPreset,
    Weekday,
    WEEKDAYS,
    weekdayShort,
} from "@renderer/lib/rrule";
import {
    CustomRepeatForm,
    customFormFrom,
    customFormToRecurrence,
    defaultCustomForm,
    initialRepeatState,
    RepeatMode,
} from "@renderer/lib/repeatForm";
import { toDateInput } from "@renderer/lib/time";

const REPEAT_PRESETS: RepeatPreset[] = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"];
const FREQ_UNITS: Record<RecurrenceFreq, string> = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" };

// The event form's Repeat row. `initialRrule` (an existing event's rule) is
// emitted unchanged until the user touches the controls; labels and presets
// follow `start`, the form's current start. `rrule` is null for "Does not
// repeat" and undefined while the custom form is invalid.
export default function useRepeatPicker(
    initialRrule: string | null | undefined,
    initialStart: Date,
    start: Date,
): { rrule: string | null | undefined; field: React.JSX.Element } {
    const id = useId();
    const [initialRepeat] = useState(() => initialRepeatState(initialRrule, initialStart));
    const [repeatMode, setRepeatMode] = useState<RepeatMode>(initialRepeat.mode);
    const [customRepeat, setCustomRepeat] = useState<CustomRepeatForm>(initialRepeat.custom);
    const [repeatTouched, setRepeatTouched] = useState(false);
    const showUnknownRule = initialRepeat.unknown && !repeatTouched;
    const customRecurrence = repeatMode === "custom" ? customFormToRecurrence(customRepeat, start) : null;

    function computeRrule(): string | null | undefined {
        if (initialRrule && !repeatTouched) return initialRrule;
        if (repeatMode === "custom") return customRecurrence ? buildRrule(customRecurrence) : undefined;
        const rec = presetRecurrence(repeatMode, start);
        return rec ? buildRrule(rec) : null;
    }

    function onRepeatModeChange(mode: RepeatMode) {
        setRepeatTouched(true);
        if (mode === "custom" && repeatMode !== "custom") {
            // Seed the custom form from what was selected, so "Custom" starts from it.
            const rec = presetRecurrence(repeatMode, start);
            setCustomRepeat(rec ? customFormFrom(rec, start) : defaultCustomForm(start));
        }
        setRepeatMode(mode);
    }

    function updateCustomRepeat(patch: Partial<CustomRepeatForm>) {
        setRepeatTouched(true);
        setCustomRepeat((prev) => ({ ...prev, ...patch }));
    }

    function toggleWeekday(day: Weekday) {
        const has = customRepeat.byday.includes(day);
        if (has && customRepeat.byday.length === 1) return; // weekly needs at least one day
        updateCustomRepeat({
            byday: has ? customRepeat.byday.filter((d) => d !== day) : [...customRepeat.byday, day],
        });
    }

    const field = (
        <div className="field-row">
            <label className="field-label" htmlFor={`${id}-repeat`}>
                Repeat
            </label>
            <div className="select-wrap">
                <select
                    id={`${id}-repeat`}
                    className="select"
                    value={repeatMode}
                    onChange={(e) => onRepeatModeChange(e.target.value as RepeatMode)}
                >
                    {REPEAT_PRESETS.map((p) => (
                        <option key={p} value={p}>
                            {presetLabel(p, start)}
                        </option>
                    ))}
                    <option value="custom">
                        {repeatMode !== "custom"
                            ? "Custom…"
                            : showUnknownRule
                              ? "Custom rule"
                              : customRecurrence
                                ? describeRecurrence(customRecurrence, start)
                                : "Custom…"}
                    </option>
                </select>
            </div>
            {repeatMode === "custom" &&
                (showUnknownRule ? (
                    <div className="nep-repeat-custom">
                        <p className="nep-repeat-note">
                            This event uses a rule the picker can&apos;t edit. It&apos;s kept as-is unless you change
                            it.
                        </p>
                        <code className="nep-repeat-rule">{initialRrule}</code>
                        <button
                            type="button"
                            className="pill nep-chip nep-repeat-edit"
                            onClick={() => setRepeatTouched(true)}
                        >
                            Replace rule
                        </button>
                    </div>
                ) : (
                    <div className="nep-repeat-custom">
                        <div className="nep-repeat-line">
                            <span className="nep-repeat-text">Every</span>
                            <input
                                className="field-input nep-input nep-input-narrow"
                                type="number"
                                min={1}
                                aria-label="Repeat interval"
                                value={customRepeat.interval}
                                onChange={(e) => updateCustomRepeat({ interval: e.target.value })}
                            />
                            <div className="select-wrap nep-select-grow">
                                <select
                                    className="select"
                                    aria-label="Repeat unit"
                                    value={customRepeat.freq}
                                    onChange={(e) => updateCustomRepeat({ freq: e.target.value as RecurrenceFreq })}
                                >
                                    {(Object.keys(FREQ_UNITS) as RecurrenceFreq[]).map((f) => (
                                        <option key={f} value={f}>
                                            {FREQ_UNITS[f]}
                                            {customRepeat.interval === "1" ? "" : "s"}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {customRepeat.freq === "WEEKLY" && (
                            <div className="nep-weekdays">
                                {WEEKDAYS.map((day) => (
                                    <button
                                        key={day}
                                        type="button"
                                        title={weekdayShort(day)}
                                        className={`pill nep-chip nep-weekday${customRepeat.byday.includes(day) ? " pill-selected" : ""}`}
                                        aria-pressed={customRepeat.byday.includes(day)}
                                        onClick={() => toggleWeekday(day)}
                                    >
                                        {weekdayShort(day).slice(0, 2)}
                                    </button>
                                ))}
                            </div>
                        )}

                        <div className="nep-repeat-line">
                            <span className="nep-repeat-text">Ends</span>
                            <div className="nep-chips">
                                {(["never", "until", "count"] as const).map((t) => (
                                    <button
                                        key={t}
                                        type="button"
                                        className={`pill nep-chip${customRepeat.endType === t ? " pill-selected" : ""}`}
                                        aria-pressed={customRepeat.endType === t}
                                        onClick={() => updateCustomRepeat({ endType: t })}
                                    >
                                        {t === "never" ? "Never" : t === "until" ? "On date" : "After"}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {customRepeat.endType === "until" && (
                            <input
                                className="field-input nep-input"
                                type="date"
                                aria-label="End date"
                                min={toDateInput(start)}
                                max={toDateInput(maxUntilDate(start))}
                                value={customRepeat.until}
                                onChange={(e) => updateCustomRepeat({ until: e.target.value })}
                            />
                        )}
                        {customRepeat.endType === "count" && (
                            <div className="nep-repeat-line">
                                <input
                                    className="field-input nep-input nep-input-narrow"
                                    type="number"
                                    min={1}
                                    max={MAX_COUNT}
                                    aria-label="Occurrence count"
                                    value={customRepeat.count}
                                    onChange={(e) => updateCustomRepeat({ count: e.target.value })}
                                />
                                <span className="nep-repeat-text">
                                    occurrence{customRepeat.count === "1" ? "" : "s"}
                                </span>
                            </div>
                        )}
                    </div>
                ))}
        </div>
    );

    return { rrule: computeRrule(), field };
}
