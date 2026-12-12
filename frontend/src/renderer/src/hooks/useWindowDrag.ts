import { useEffect, useEffectEvent } from "react";

// While `active`, every mousemove / the mouseup anywhere in the window (over
// another element, outside the grid or the window) goes to onMove / onEnd.
export default function useWindowDrag(
    active: boolean,
    onMove: (e: MouseEvent) => void,
    onEnd: (e: MouseEvent) => void,
): void {
    const move = useEffectEvent(onMove);
    const end = useEffectEvent(onEnd);

    useEffect(() => {
        if (!active) return;
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", end);
        return () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", end);
        };
    }, [active]);
}
