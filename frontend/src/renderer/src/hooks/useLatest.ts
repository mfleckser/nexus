import { RefObject, useLayoutEffect, useRef } from "react";

// The latest value, for reads inside stable callbacks and unmount cleanups.
export default function useLatest<T>(value: T): RefObject<T> {
    const ref = useRef(value);
    useLayoutEffect(() => {
        ref.current = value;
    });
    return ref;
}
