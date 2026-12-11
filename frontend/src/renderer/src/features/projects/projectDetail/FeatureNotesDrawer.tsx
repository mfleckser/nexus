import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import "./featureNotesDrawer.css";
import { Feature } from "@renderer/types";
import { useProjects } from "../useProjects";
import useNow from "@renderer/hooks/useNow";
import useReportError, { errorMessage } from "@renderer/hooks/useReportError";
import { formatDueDisplay, formatRelativeTime } from "@renderer/lib/time";
import useAutosave, { SaveStatus } from "@renderer/hooks/useAutosave";
import { discardedNotes, unsavedNotes } from "./notesDrafts";
import NotesEditor from "./NotesEditor";

const STATUS_LABELS: Record<SaveStatus, string | null> = {
    idle: null,
    saving: "Saving…",
    saved: "Saved",
    error: "Not saved",
};

type FeatureNotesDrawerProps = {
    // Key the drawer by feature id: it loads that feature's notes once, on mount.
    feature: Feature;
    onClose: () => void;
};

// Plain-text notes for one feature, in a drawer over the kanban board. Always editable;
// autosaves after typing pauses, on blur, and on close.
function FeatureNotesDrawer({ feature, onClose }: FeatureNotesDrawerProps): React.JSX.Element {
    const { loadFeatureNotes, updateFeatureNotes } = useProjects();
    const reportError = useReportError();
    const now = useNow(60000);
    const featureId = feature.id;

    const [loadError, setLoadError] = useState<string | null>(null);
    const panelRef = useRef<HTMLElement>(null);
    const { draft, status, load, edit, flush, markUnsaved } = useAutosave(
        (notes) => updateFeatureNotes(featureId, notes),
        {
            skip: () => discardedNotes.has(featureId),
            onError: (err, text, base) => {
                unsavedNotes.set(featureId, { text, base });
                reportError("Couldn't save notes", err);
            },
            onSaved: () => unsavedNotes.delete(featureId),
        },
    );

    const fetchNotes = useCallback(() => {
        loadFeatureNotes(featureId)
            .then((notes) => {
                const unsaved = unsavedNotes.get(featureId);
                load(notes, unsaved?.text);
                if (!unsaved || unsaved.text === notes) return;
                if (unsaved.base === notes) {
                    // Retry a save that failed in an earlier drawer.
                    void flush();
                } else {
                    // The notes changed on the server since: don't replace them unasked.
                    // The next edit or blur saves.
                    markUnsaved();
                    reportError(
                        "Restored unsaved notes",
                        "They've changed elsewhere since; saving replaces that version.",
                    );
                }
            })
            .catch((err) => setLoadError(errorMessage(err)));
    }, [featureId, loadFeatureNotes, load, flush, markUnsaved, reportError]);

    useEffect(fetchNotes, [fetchNotes]);

    // Escape closes the drawer, unless focus is in something else on the page (an
    // inline form, whose own Escape cancels it). Modals stop Escape before it
    // reaches window.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            const active = document.activeElement;
            if (active && active !== document.body && !panelRef.current?.contains(active)) return;
            onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    const updatedAt = feature.notes_updated_at;
    const statusLabel = STATUS_LABELS[status];

    return (
        <aside ref={panelRef} className="fn-drawer" aria-label={`${feature.name} notes`}>
            <div className="fn-header">
                <div className="fn-heading">
                    <h2 className="fn-title">{feature.name}</h2>
                    <div className="fn-meta">
                        {updatedAt ? (
                            <span title={formatDueDisplay(updatedAt)}>
                                Updated {formatRelativeTime(updatedAt, now)}
                            </span>
                        ) : (
                            <span>No edits yet</span>
                        )}
                        {statusLabel && (
                            <>
                                <span className="fn-sep">·</span>
                                <span className={`fn-status fn-status-${status}`} role="status">
                                    {statusLabel}
                                </span>
                            </>
                        )}
                    </div>
                </div>
                <button type="button" className="fn-close" aria-label="Close notes" onClick={onClose}>
                    <X size={16} />
                </button>
            </div>
            <div className="fn-body">
                <NotesEditor
                    draft={draft}
                    loadError={loadError}
                    onRetry={() => {
                        setLoadError(null);
                        fetchNotes();
                    }}
                    onChange={edit}
                    onBlur={() => void flush()}
                    label={`${feature.name} notes`}
                    placeholder="Write feature notes…"
                    autoFocus
                />
            </div>
        </aside>
    );
}

export default FeatureNotesDrawer;
