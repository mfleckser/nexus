import "./button.css";
import "./modal.css";
import Modal from "./Modal";

type ConfirmDeleteProps = {
    onClose: () => void;
    onDelete: () => void;
    itemName: string;
    /** Extra consequences of the delete, shown under the standard warning. */
    details?: string;
};

export default function ConfirmDelete({ onClose, onDelete, itemName, details }: ConfirmDeleteProps) {
    return (
        <Modal onClose={onClose} title={`Delete ${itemName}?`}>
            <div className="modal-subtext">This {itemName} will be permanently removed. This can&apos;t be undone.</div>
            {details && <div className="modal-subtext">{details}</div>}
            <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={onClose}>
                    Cancel
                </button>
                <button type="button" className="btn btn-danger" onClick={onDelete}>
                    Delete
                </button>
            </div>
        </Modal>
    );
}
