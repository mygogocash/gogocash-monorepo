import { useEffect, useState } from "react";

/** A search box's text once typing has paused, so each key is not a request. */
const SEARCH_DEBOUNCE_MS = 300;

export function useDebounced(value: string, ms = SEARCH_DEBOUNCE_MS): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
