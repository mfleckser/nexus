import { useState } from "react";
import "@renderer/components/button.css";
import "@renderer/components/form.css";
import "./featureNameForm.css";

type FeatureNameFormProps = {
    initial?: string;
    submitLabel: string;
    placeholder?: string;
    // Layout class: a row under the board (add) or a column in the row label (rename).
    className: string;
    // Gets the trimmed name; never blank.
    onSubmit: (name: string) => void;
    onCancel: () => void;
};

// Name input for adding or renaming a feature. Escape cancels.
function FeatureNameForm({
    initial = "",
    submitLabel,
    placeholder,
    className,
    onSubmit,
    onCancel,
}: FeatureNameFormProps): React.JSX.Element {
    const [name, setName] = useState(initial);

    return (
        <form
            className={className}
            onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) onSubmit(name.trim());
            }}
        >
            <input
                type="text"
                className="field-input kb-feature-input"
                placeholder={placeholder}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    // Cancelling unmounts the input, so by the time window listeners run
                    // focus is on <body> and the notes drawer would close on it too.
                    e.stopPropagation();
                    onCancel();
                }}
                autoFocus
            />
            <div className="kb-feature-form-actions">
                <button type="submit" className="btn btn-sm btn-primary" disabled={!name.trim()}>
                    {submitLabel}
                </button>
                <button type="button" className="btn btn-sm btn-secondary" onClick={onCancel}>
                    Cancel
                </button>
            </div>
        </form>
    );
}

export default FeatureNameForm;
