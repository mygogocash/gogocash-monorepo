import { useEffect, useState } from "react";

/** A search box's text once typing has paused, so each key is not a request. */
const SEARCH_DEBOUNCE_MS = 300;

export function useDebounced(value: string, ms = SEARCH_DEBOUNCE_MS): string {
  return useDebouncedState(value, ms)[0];
}

/**
 * `useDebounced`, plus a setter that settles the text at once. Clear filters
 * uses it to empty the search together with the other filters, not a typing
 * pause later, so no read goes out with the old search (review L1 on #5134).
 */
export function useDebouncedState(
  value: string,
  ms = SEARCH_DEBOUNCE_MS,
): [string, (settled: string) => void] {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return [debounced, setDebounced];
}
