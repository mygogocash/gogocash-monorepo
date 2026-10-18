import { useEffect, useRef } from "react";

/** The slice of a React Query result the resume refetch reads. */
export type LiveResumeQuery = {
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
};

/**
 * Whether a resume-triggered refetch may run now. The first resume always may;
 * later ones wait `minimumAgeMs` after the previous resume attempt, so focus
 * thrashing cannot turn into an unbounded request loop. Any non-finite or
 * backwards clock reading refuses.
 */
export function liveResumeRefetchAllowed(
  lastResumeAttemptAt: number,
  now: number,
  minimumAgeMs: number,
): boolean {
  if (lastResumeAttemptAt === 0) {
    return Number.isFinite(now) && now >= 0;
  }
  return (
    Number.isFinite(lastResumeAttemptAt) &&
    lastResumeAttemptAt > 0 &&
    Number.isFinite(now) &&
    now >= lastResumeAttemptAt &&
    now - lastResumeAttemptAt >= minimumAgeMs
  );
}

/**
 * A focused query already fetches on first mount. On a later hidden → visible
 * transition (`live` false → true), refresh immediately even when the cached
 * value is fresh or the previous request failed. The cooldown applies only
 * between resume-triggered attempts. Toggling `live` also resets React
 * Query's interval from the resume point.
 *
 * Shared by the Quest live rank and the Activity tab's Messages summaries
 * (in-app support chat plan §6.1).
 */
export function useRefetchOnLiveResume(
  query: LiveResumeQuery,
  live: boolean,
  minimumAgeMs = 1_000,
): void {
  const wasLiveRef = useRef(false);
  const lastResumeAttemptAtRef = useRef(0);

  useEffect(() => {
    const resumed = live && !wasLiveRef.current;
    wasLiveRef.current = live;
    const now = Date.now();
    if (
      resumed &&
      liveResumeRefetchAllowed(lastResumeAttemptAtRef.current, now, minimumAgeMs) &&
      !query.isFetching
    ) {
      lastResumeAttemptAtRef.current = now;
      void query.refetch();
    }
  }, [live, minimumAgeMs, query.isFetching, query.refetch]);
}
