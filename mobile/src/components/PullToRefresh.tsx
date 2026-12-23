import { useEffect, useRef, useState, type ReactNode } from "react";
import "./pullToRefresh.css";

// How far the spinner has to be pulled down to refresh, and the furthest it
// goes, in px. The spinner moves at half the finger's speed.
const TRIGGER = 56;
const MAX_PULL = 96;

type Props = { refreshing: boolean; onRefresh: () => void; children: ReactNode };

// Scroll area that refreshes when dragged down from its top. A web app on the
// home screen has no built-in pull-to-refresh.
export default function PullToRefresh({ refreshing, onRefresh, children }: Props) {
    const scroller = useRef<HTMLDivElement>(null);
    // Current pull while a finger drags the spinner out, else null.
    const [pull, setPull] = useState<number | null>(null);

    // Native listeners: React's touchmove is passive, so it couldn't stop the
    // scroll area from bouncing along with the pull.
    useEffect(() => {
        const el = scroller.current;
        if (!el || refreshing) return;
        // Where the touch began, or null when this touch can't be a pull.
        let origin: { x: number; y: number } | null = null;
        let distance: number | null = null;

        const onStart = (e: TouchEvent) => {
            const touch = e.touches[0];
            origin = e.touches.length === 1 && el.scrollTop <= 0 ? { x: touch.clientX, y: touch.clientY } : null;
            distance = null;
            setPull(null);
        };
        const onMove = (e: TouchEvent) => {
            if (!origin) return;
            const dx = e.touches[0].clientX - origin.x;
            const dy = e.touches[0].clientY - origin.y;
            // The first move decides: anything but downward is a normal scroll.
            if (distance === null && (dy <= Math.abs(dx) || !e.cancelable)) {
                origin = null;
                return;
            }
            e.preventDefault();
            distance = Math.min(Math.max(dy / 2, 0), MAX_PULL);
            setPull(distance);
        };
        const onEnd = () => {
            if (distance !== null && distance >= TRIGGER) onRefresh();
            onCancel();
        };
        const onCancel = () => {
            origin = null;
            distance = null;
            setPull(null);
        };

        el.addEventListener("touchstart", onStart, { passive: true });
        el.addEventListener("touchmove", onMove, { passive: false });
        el.addEventListener("touchend", onEnd);
        el.addEventListener("touchcancel", onCancel);
        return () => {
            el.removeEventListener("touchstart", onStart);
            el.removeEventListener("touchmove", onMove);
            el.removeEventListener("touchend", onEnd);
            el.removeEventListener("touchcancel", onCancel);
        };
    }, [refreshing, onRefresh]);

    const height = refreshing ? TRIGGER : (pull ?? 0);
    return (
        <div className="pull-scroller" ref={scroller}>
            <div className={pull === null ? "pull-indicator settling" : "pull-indicator"} style={{ height }}>
                {height > 0 && (
                    <div
                        className={refreshing ? "spinner" : "spinner paused"}
                        style={{ opacity: Math.min(height / TRIGGER, 1) }}
                    />
                )}
            </div>
            {children}
        </div>
    );
}
