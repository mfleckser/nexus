import { useRef, useState } from "react";
import { Ellipsis } from "lucide-react";
import useDismiss from "@renderer/hooks/useDismiss";
import "./actionsMenu.css";

type Action = { label: string; onSelect: () => void; danger?: boolean };

type ActionsMenuProps = {
    // The ⋯ button's aria-label.
    label: string;
    actions: Action[];
    // Extra class on the container.
    className?: string;
    // The ⋯ button's class. The default is a small row button that stays hidden
    // until the menu opens or the row's CSS reveals it on hover.
    buttonClassName?: string;
    iconSize?: number;
};

// A "⋯" button with a dropdown of actions. Picking one closes the menu first.
function ActionsMenu({
    label,
    actions,
    className,
    buttonClassName = "actions-menu-btn",
    iconSize = 15,
}: ActionsMenuProps): React.JSX.Element {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    useDismiss(ref, () => setOpen(false), { enabled: open });

    return (
        <div className={`actions-menu${className ? ` ${className}` : ""}`} ref={ref}>
            <button
                type="button"
                className={`${buttonClassName}${open ? " open" : ""}`}
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen((prev) => !prev)}
            >
                <Ellipsis size={iconSize} />
            </button>
            {open && (
                <div className="actions-menu-list">
                    {actions.map((action) => (
                        <button
                            key={action.label}
                            type="button"
                            className={`actions-menu-item${action.danger ? " danger" : ""}`}
                            onClick={() => {
                                setOpen(false);
                                action.onSelect();
                            }}
                        >
                            {action.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

export default ActionsMenu;
