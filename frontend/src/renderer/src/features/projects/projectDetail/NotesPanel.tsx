import { useCallback, useEffect, useState } from "react";
import "./notesPanel.css";
import { useProjects } from "../useProjects";
import useAutosave from "@renderer/hooks/useAutosave";
import useReportError, { errorMessage } from "@renderer/hooks/useReportError";
import NotesEditor from "./NotesEditor";

type NotesPanelProps = {
    // Key the panel by project id: it loads that project's notes once, on mount.
    projectId: string;
    // Closed panels stay mounted (hidden), so the notes load with the page and
    // reopening shows the editor's own text, not a stale copy.
    open: boolean;
};

// Plain-text project notes in a sidebar. Autosaves after typing pauses and on close.
function NotesPanel({ projectId, open }: NotesPanelProps): React.JSX.Element {
    const { loadProjectNotes, updateProject } = useProjects();
    const reportError = useReportError();
    const [loadError, setLoadError] = useState<string | null>(null);
    const { draft, load, edit, flush } = useAutosave((notes) => updateProject(projectId, { notes }), {
        onError: (err) => reportError("Couldn't save notes", err),
    });

    const fetchNotes = useCallback(() => {
        loadProjectNotes(projectId)
            .then((notes) => load(notes))
            .catch((err) => setLoadError(errorMessage(err)));
    }, [projectId, loadProjectNotes, load]);

    useEffect(fetchNotes, [fetchNotes]);

    useEffect(() => {
        if (!open) void flush();
    }, [open, flush]);

    return (
        <aside className="np-container" hidden={!open}>
            <div className="np-header">
                <span className="np-title">Notes</span>
            </div>
            <div className="np-panel">
                <NotesEditor
                    draft={draft}
                    loadError={loadError}
                    onRetry={() => {
                        setLoadError(null);
                        fetchNotes();
                    }}
                    onChange={edit}
                    label="Project notes"
                    placeholder="Write project notes…"
                />
            </div>
        </aside>
    );
}

export default NotesPanel;
