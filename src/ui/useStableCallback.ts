import { useRef } from 'react';

/**
 * Returns a function whose identity never changes, while a call to it always
 * runs the latest `callback` closure.
 *
 * Why this exists: the note, video and caption rows are wrapped in
 * `React.memo`, but their handlers come from this view and used to be created
 * fresh on every render (inline arrows, plain closures). A new prop identity
 * defeats memo, so one row expanding — or the playhead crossing into the next
 * note — re-rendered every row in the list. A stable wrapper keeps the prop
 * identity across renders (memo can bail out) without freezing the closure:
 * state read inside `callback` is still the current state of the latest render.
 *
 * The one-shot assignment in render is deliberate: it is the same pattern as
 * React's own `useEvent` proposal and it works under the test harness, whose
 * `useCallback` does not memoize.
 */
export function useStableCallback<T extends (...args: never[]) => unknown>(callback: T): T {
    const callbackRef = useRef(callback);
    callbackRef.current = callback;

    const stableRef = useRef<T | null>(null);
    if (stableRef.current === null) {
        stableRef.current = ((...args: Parameters<T>) => callbackRef.current(...args)) as T;
    }
    return stableRef.current;
}
