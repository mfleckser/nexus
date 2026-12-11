import { useCallback, useEffect, useRef, useState } from "react";
import useLatest from "@renderer/hooks/useLatest";

const AUTOSAVE_DELAY = 800;

export type SaveStatus = "idle" | "saving" | "saved" | "error";

type AutosaveOptions = {
    // Checked before each flush: true drops pending edits instead of saving them.
    skip?: () => boolean;
    // A save failed. `text` is the editor's latest text, `base` the server's.
    onError?: (err: unknown, text: string, base: string) => void;
    // Everything typed so far is saved.
    onSaved?: () => void;
};

// An autosaving text editor. `draft` is null until `load` hands it the server's text;
// after that the editor owns it and saves never write back into it. Edits save after
// typing pauses and on `flush`. One request at a time, so an older text can't land
// after a newer one; a flush made mid-save is picked up when that save finishes.
// Saves keep running after unmount, which flushes pending edits.
export default function useAutosave(save: (text: string) => Promise<void>, options: AutosaveOptions = {}) {
    const [draft, setDraft] = useState<string | null>(null);
    const [status, setStatus] = useState<SaveStatus>("idle");
    const draftRef = useRef<string | null>(null);
    // The text the server has: from the load, then each successful save.
    const savedRef = useRef<string | null>(null);
    const savingRef = useRef(false);
    const timerRef = useRef<number | null>(null);
    const latest = useLatest({ save, ...options });

    const flush = useCallback(async () => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (savingRef.current || latest.current.skip?.()) return;
        savingRef.current = true;
        try {
            let text = draftRef.current;
            while (text !== null && text !== savedRef.current) {
                setStatus("saving");
                try {
                    await latest.current.save(text);
                } catch (err) {
                    setStatus("error");
                    latest.current.onError?.(err, draftRef.current ?? text, savedRef.current ?? "");
                    return;
                }
                savedRef.current = text;
                if (draftRef.current === text) {
                    setStatus("saved");
                    latest.current.onSaved?.();
                }
                // Newer text with an autosave pending is left to that timer; otherwise
                // (typed, then flushed mid-save) save it now.
                if (timerRef.current !== null) return;
                text = draftRef.current;
            }
        } finally {
            savingRef.current = false;
        }
    }, [latest]);

    useEffect(() => () => void flush(), [flush]);

    // `saved` is the server's text; the editor starts from `text` (e.g. restored edits).
    const load = useCallback((saved: string, text: string = saved) => {
        savedRef.current = saved;
        draftRef.current = text;
        setDraft(text);
    }, []);

    const edit = useCallback(
        (text: string) => {
            setDraft(text);
            draftRef.current = text;
            setStatus((prev) => (prev === "saved" ? "idle" : prev));
            if (timerRef.current !== null) clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                void flush();
            }, AUTOSAVE_DELAY);
        },
        [flush],
    );

    // Shows the draft as not saved without trying to save it.
    const markUnsaved = useCallback(() => setStatus("error"), []);

    return { draft, status, load, edit, flush, markUnsaved };
}
