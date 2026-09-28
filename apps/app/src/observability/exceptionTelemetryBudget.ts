/**
 * Client-side budget for PostHog exception telemetry.
 *
 * `emitExceptionTelemetry` had no budget, so a single member in a bad state
 * emitted unbounded `$exception` occurrences: the legal re-acceptance gate
 * re-arms on a 60s interval plus AppState, and catalog loaders refresh from a
 * `finally`. `apiTelemetryBudget` already solved this for `api_request_failed`;
 * this is the equivalent for the exception path.
 *
 * PostHog is the only exception sink, so a damped occurrence is not recorded
 * anywhere else: suppressed duplicates are counted only by this budget and
 * reported as `suppressed_count` on the next emit for the same key. The first
 * occurrence of every key always emits, so no failure goes dark. Once a key
 * reaches `EXCEPTION_PER_KEY_SESSION_CAP`, later duplicates in that session are
 * dropped and never reported.
 */

export const EXCEPTION_DEDUPE_WINDOW_MS = 60_000;

/**
 * Per key, NOT per session. A catalog loader stuck in a refresh loop must not
 * be able to spend the budget that a first-ever withdraw defect needs, so an
 * unseen key is never starved by a noisy one.
 *
 * The value sits far above the alert manifest's `error_blast_radius_occurrences`
 * threshold (fires at >= 10/day): a single looping member still trips that alert
 * roughly four times over. The `error_blast_radius_users` branch — the one that
 * detects a fleet-wide outage — is untouched, because every distinct user's
 * first occurrence of a key always emits.
 */
export const EXCEPTION_PER_KEY_SESSION_CAP = 40;

/** Ceiling on Map growth if a key ever turns out to be higher-cardinality than intended. */
export const EXCEPTION_KEY_CAPACITY = 64;

/** Tokens are joined into a grouping key, so free-form text must never reach it. */
const SAFE_EXCEPTION_KEY_TOKEN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

type ExceptionBucket = {
  lastEmittedAtMs: number;
  suppressedSinceEmit: number;
  emitted: number;
};

const buckets = new Map<string, ExceptionBucket>();

function safeToken(value: unknown): string {
  return typeof value === "string" && SAFE_EXCEPTION_KEY_TOKEN.test(value)
    ? value
    : "";
}

/**
 * Never keys on `error.message`: messages interpolate ids, amounts and provider
 * text, which would give every occurrence its own bucket and defeat the budget.
 *
 * `scope` is part of the key because several call sites (for example
 * `commerce.checkout.open` and `commerce.banner.open`) pass only `{ scope }`
 * with a generic Error; without it, unrelated failures would share one bucket
 * and damp each other. Like every other token it must pass
 * `SAFE_EXCEPTION_KEY_TOKEN`, so free text never reaches the key.
 */
export function exceptionIdentityKey(
  error: Error,
  context?: Record<string, unknown>,
  routeGroup?: string,
): string {
  return [
    safeToken(context?.$exception_fingerprint) || safeToken(error.name) || "Error",
    safeToken(context?.feature),
    safeToken(context?.step),
    safeToken(routeGroup),
    typeof context?.status === "number" ? String(context.status) : "",
    safeToken(context?.code),
    safeToken(context?.scope),
  ].join("|");
}

export type ExceptionBudgetDecision =
  | { emit: true; suppressedCount: number }
  | { emit: false };

export function decideExceptionEmit(args: {
  key: string;
  nowMs?: number;
}): ExceptionBudgetDecision {
  const nowMs = args.nowMs ?? Date.now();
  const bucket = buckets.get(args.key);

  // Unseen key with the Map full: emit and do not insert. Fails open, so a
  // cardinality surprise degrades into "no budget" rather than "no telemetry".
  if (!bucket && buckets.size >= EXCEPTION_KEY_CAPACITY) {
    return { emit: true, suppressedCount: 0 };
  }

  if (bucket && bucket.emitted >= EXCEPTION_PER_KEY_SESSION_CAP) {
    bucket.suppressedSinceEmit += 1;
    return { emit: false };
  }

  if (
    bucket &&
    bucket.lastEmittedAtMs > 0 &&
    nowMs - bucket.lastEmittedAtMs < EXCEPTION_DEDUPE_WINDOW_MS
  ) {
    bucket.suppressedSinceEmit += 1;
    return { emit: false };
  }

  const suppressedCount = bucket?.suppressedSinceEmit ?? 0;
  buckets.set(args.key, {
    lastEmittedAtMs: nowMs,
    suppressedSinceEmit: 0,
    emitted: (bucket?.emitted ?? 0) + 1,
  });
  return { emit: true, suppressedCount };
}

export function resetExceptionTelemetryBudgetForTests(): void {
  buckets.clear();
}
