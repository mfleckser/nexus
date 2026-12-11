import "./notesEditor.css";

type NotesEditorProps = {
    // null until the notes load.
    draft: string | null;
    // Set when loading failed.
    loadError: string | null;
    onRetry: () => void;
    onChange: (text: string) => void;
    onBlur?: () => void;
    label: string;
    placeholder: string;
    // Focus the editor when the text arrives.
    autoFocus?: boolean;
};

// The body of a notes panel: the editor once the text is loaded, else a loading or
// load-error message.
function NotesEditor({
    draft,
    loadError,
    onRetry,
    onChange,
    onBlur,
    label,
    placeholder,
    autoFocus,
}: NotesEditorProps): React.JSX.Element {
    if (draft !== null) {
        return (
            <textarea
                className="notes-editor themed-scroll"
                placeholder={placeholder}
                aria-label={label}
                value={draft}
                autoFocus={autoFocus}
                onChange={(e) => onChange(e.target.value)}
                onBlur={onBlur}
            />
        );
    }
    if (loadError) {
        return (
            <div className="notes-loading notes-error" role="alert">
                <span>Couldn&apos;t load notes: {loadError}</span>
                <button type="button" className="notes-retry" onClick={onRetry}>
                    Retry
                </button>
            </div>
        );
    }
    return <div className="notes-loading">Loading notes…</div>;
}

export default NotesEditor;
