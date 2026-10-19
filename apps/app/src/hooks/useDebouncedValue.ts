import { useEffect, useState } from "react";

/** How long typing must pause before search hits the network. */
export const SEARCH_DEBOUNCE_MS = 250;

/**
 * `value` once it has held still for `delayMs`. The first value is returned at
 * once; later changes arrive after the pause, and a change back cancels a
 * pending update.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [debounced, delayMs, value]);
  return debounced;
}
