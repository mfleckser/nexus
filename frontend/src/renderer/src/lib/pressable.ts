import type { KeyboardEvent } from "react";

// Props that make a non-button element act as a button: a click, or Enter /
// Space while it (not a child) has focus, calls `activate`. `swallowsClick`
// can drop a click that isn't meant as one (the release of a drag).
export function pressableProps(activate: () => void, swallowsClick?: () => boolean) {
    return {
        role: "button",
        tabIndex: 0,
        onClick: () => {
            if (!swallowsClick?.()) activate();
        },
        onKeyDown: (e: KeyboardEvent) => {
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            activate();
        },
    } as const;
}
