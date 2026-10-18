import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The shortest time the native spinner stays up. A refetch that answers at once
 * (cached or test data) would otherwise flash it; on iOS, ending a refresh in
 * the same moment it began can also leave the spinner stuck or the list offset.
 */
export const PULL_TO_REFRESH_MIN_MS = 400;

/**
 * Pull to refresh for one page: `onRefresh` re-reads the page's own data (never
 * the whole app) and `refreshing` keeps the native spinner up until that data
 * settles. A pull while one is running is ignored, and a failed read is logged
 * rather than thrown: the page's own error state already shows what failed, and
 * native calls this with no one to catch it.
 *
 * Feed both to a `RefreshControl` on the page's own vertical ScrollView. Pages
 * inside `AccountPageShell` pass `onRefresh` to the shell instead, which uses
 * this hook for its scroller.
 */
export function usePullToRefresh(
  refetch: () => Promise<unknown> | unknown,
  minimumMs: number = PULL_TO_REFRESH_MIN_MS,
): { onRefresh: () => Promise<void>; refreshing: boolean } {
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  // The page hands a fresh closure every render (resource `retry` functions are
  // not stable); the pull always runs the latest one without re-creating onRefresh.
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const onRefresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    const startedAt = Date.now();
    try {
      await refetchRef.current();
    } catch (error) {
      console.warn("[usePullToRefresh] refresh failed", error);
    } finally {
      const remaining = minimumMs - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      }
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [minimumMs]);

  return { onRefresh, refreshing };
}
