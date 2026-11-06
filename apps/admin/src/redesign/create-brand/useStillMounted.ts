import { useCallback, useEffect, useRef } from "react";

/**
 * Review L12: whether the page is still on screen, for work that lands after
 * an await (Create brand's writes), so a page the admin left never
 * navigates. Call the returned function only in handlers and async work.
 */
export function useStillMounted(): () => boolean {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current, []);
}
