import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Ellipsis, NotebookText } from "lucide-react";
import ConfirmDelete from "@renderer/components/ConfirmDelete";
import useDismiss from "@renderer/hooks/useDismiss";
import FeatureNameForm from "./FeatureNameForm";
import "./featureLabel.css";

type FeatureLabelProps = {
    name: string;
    // null for the synthetic "General" row — it has no menu.
    featureId: string | null;
    onEdit?: (name: string) => void;
    onDelete?: () => void;
    // Shows the notes indicator (next to the name) when true.
    hasNotes?: boolean;
    // This feature's notes drawer is open.
    notesOpen?: boolean;
    // Opens this feature's notes drawer (the indicator toggles it).
    onOpenNotes?: () => void;
    onCloseNotes?: () => void;
    // Called before paint when the rename form opens or closes (it changes the height),
    // not on mount.
    onLayoutChange?: () => void;
};

function FeatureLabel({
    name,
    featureId,
    onEdit,
    onDelete,
    hasNotes = false,
    notesOpen = false,
    onOpenNotes,
    onCloseNotes,
    onLayoutChange,
}: FeatureLabelProps): React.JSX.Element {
    const [menuOpen, setMenuOpen] = useState(false);
    const [editing, setEditing] = useState(false);
    const [showConfirmDelete, setShowConfirmDelete] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useDismiss(menuRef, () => setMenuOpen(false), { enabled: menuOpen });

    // Skips mount: the board measures once itself after its rows mount.
    const layoutChanged = useEffectEvent(() => onLayoutChange?.());
    const mountedRef = useRef(false);
    useLayoutEffect(() => {
        if (mountedRef.current) layoutChanged();
        mountedRef.current = true;
    }, [editing]);

    if (editing) {
        return (
            <FeatureNameForm
                initial={name}
                submitLabel="Save"
                className="kb-feature-edit-form"
                onSubmit={(next) => {
                    onEdit?.(next);
                    setEditing(false);
                }}
                onCancel={() => setEditing(false)}
            />
        );
    }

    return (
        <div className="kb-feature-header">
            <span className="kb-feature-name">
                {name}
                {featureId !== null && (hasNotes || notesOpen) && (
                    <button
                        type="button"
                        className={`kb-feature-notes-btn${notesOpen ? " open" : ""}`}
                        aria-label={notesOpen ? "Close notes" : "Open notes"}
                        aria-pressed={notesOpen}
                        title="Notes"
                        onClick={notesOpen ? onCloseNotes : onOpenNotes}
                    >
                        <NotebookText size={13} />
                    </button>
                )}
            </span>
            {featureId !== null && (
                <div className="kb-feature-menu-container" ref={menuRef}>
                    <button
                        type="button"
                        className={`kb-feature-menu-btn${menuOpen ? " open" : ""}`}
                        aria-label="Feature actions"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={() => setMenuOpen((prev) => !prev)}
                    >
                        <Ellipsis size={15} />
                    </button>
                    {menuOpen && (
                        <div className="kb-feature-menu">
                            <button
                                type="button"
                                onClick={() => {
                                    setMenuOpen(false);
                                    onOpenNotes?.();
                                }}
                            >
                                Notes
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setMenuOpen(false);
                                    setEditing(true);
                                }}
                            >
                                Edit
                            </button>
                            <button
                                type="button"
                                className="kb-feature-menu-danger"
                                onClick={() => {
                                    setMenuOpen(false);
                                    setShowConfirmDelete(true);
                                }}
                            >
                                Delete
                            </button>
                        </div>
                    )}
                </div>
            )}
            {showConfirmDelete && (
                <ConfirmDelete
                    onClose={() => setShowConfirmDelete(false)}
                    onDelete={() => {
                        onDelete?.();
                        setShowConfirmDelete(false);
                    }}
                    itemName="feature"
                />
            )}
        </div>
    );
}

export default FeatureLabel;
