import { useRef, useState } from "react";
import useWindowDrag from "@renderer/hooks/useWindowDrag";
import { dayColumnAt } from "@renderer/lib/allDay";
import { DRAG_THRESHOLD } from "@renderer/features/calendar/constants";

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// `minutes` rounded to the nearest multiple of `step`.
export const snapTo = (minutes: number, step: number): number => step * Math.round(minutes / step);

// Whether the pointer is far enough from the press for a drag, not a click.
export const pastDragThreshold = (press: { x: number; y: number }, e: MouseEvent): boolean =>
    Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_THRESHOLD;

// Day column under clientX in a row of `days` columns spanning `rect`, clamped to the row.
export const clampedDayColumn = (clientX: number, rect: DOMRect, days: number): number =>
    clamp(dayColumnAt(clientX, rect, days), 0, days - 1);

// A press on a chip, in client px: the pointer, the rect of the grid or row
// the chip is positioned in (its offsetParent), the chip's own rect, and
// where in the chip it was grabbed. `kind` is what onMouseDown was given.
export type ChipPress<K> = {
    x: number;
    y: number;
    parent: DOMRect;
    chip: DOMRect;
    grab: { x: number; y: number };
    kind?: K;
};

type ChipDragHandlers<K> = {
    // Every pointer move once the press is a drag, from the one that passes DRAG_THRESHOLD.
    onMove: (e: MouseEvent, press: ChipPress<K>) => void;
    // The release of a press that went past the threshold. Any other press is
    // a click and gets neither callback.
    onDrop: (e: MouseEvent, press: ChipPress<K>) => void;
};

type ChipDrag<K> = {
    // Takes the press (left button, chip mounted) and returns whether it did.
    onMouseDown: (e: React.MouseEvent, kind?: K) => boolean;
    // Past the threshold, until the release.
    dragging: boolean;
    // True (once) for the click that follows a drag's release, which mustn't
    // also activate the chip.
    swallowsClick: () => boolean;
};

// Press-and-drag of the chip in `ref`; `kind` tells apart several drags of
// one chip (move vs. resize).
export function useChipDrag<K extends string = never>(
    ref: React.RefObject<HTMLElement | null>,
    { onMove, onDrop }: ChipDragHandlers<K>,
): ChipDrag<K> {
    const pressRef = useRef<(ChipPress<K> & { moved: boolean }) | null>(null);
    const suppressClickRef = useRef(false);
    const [pressed, setPressed] = useState(false);
    const [dragging, setDragging] = useState(false);

    function onMouseDown(e: React.MouseEvent, kind?: K): boolean {
        const chip = ref.current;
        const parent = chip?.offsetParent;
        if (e.button !== 0 || !chip || !parent) return false;
        const rect = chip.getBoundingClientRect();
        suppressClickRef.current = false;
        pressRef.current = {
            x: e.clientX,
            y: e.clientY,
            parent: parent.getBoundingClientRect(),
            chip: rect,
            grab: { x: e.clientX - rect.left, y: e.clientY - rect.top },
            kind,
            moved: false,
        };
        setPressed(true);
        return true;
    }

    useWindowDrag(
        pressed,
        (e) => {
            const press = pressRef.current;
            if (!press || (!press.moved && !pastDragThreshold(press, e))) return;
            press.moved = true;
            setDragging(true);
            onMove(e, press);
        },
        (e) => {
            const press = pressRef.current;
            pressRef.current = null;
            setPressed(false);
            setDragging(false);
            if (!press || !(press.moved || pastDragThreshold(press, e))) return;
            suppressClickRef.current = true;
            onDrop(e, press);
        },
    );

    function swallowsClick(): boolean {
        const swallow = suppressClickRef.current;
        suppressClickRef.current = false;
        return swallow;
    }

    return { onMouseDown, dragging, swallowsClick };
}
