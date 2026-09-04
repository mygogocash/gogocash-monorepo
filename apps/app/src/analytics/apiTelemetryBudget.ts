/**
 * PH-0.2 — client-side budget for API friction telemetry.
 *
 * Stops ingestion storms when a broken endpoint (or auth gap) retries in a
 * loop: identical failures are deduped for 60s, and each event type has a
 * hard per-session cap. Suppressed duplicates ride along as `suppressed_count`
 * on the next emit for that key.
 */

export const API_TELEMETRY_DEDUPE_WINDOW_MS = 60_000;
export const API_REQUEST_FAILED_SESSION_CAP = 20;
export const API_SLOW_RESPONSE_SESSION_CAP = 10;

type DedupeBucket = {
  lastEmittedAtMs: number;
  suppressedSinceEmit: number;
};

let failedEmitted = 0;
let slowEmitted = 0;
const failedBuckets = new Map<string, DedupeBucket>();
const slowBuckets = new Map<string, DedupeBucket>();

export function classifyApiErrorClass(statusCode: number): string {
  if (statusCode === 0) return "network";
  if (statusCode === 401 || statusCode === 403) return "auth";
  if (statusCode === 404) return "not_found";
  if (statusCode === 429) return "rate_limit";
  if (statusCode === 408 || statusCode === 504) return "timeout";
  if (statusCode >= 500) return "server";
  if (statusCode >= 400) return "client";
  return "unknown";
}

function failedKey(endpointGroup: string, statusCode: number, errorClass: string) {
  return `${endpointGroup}|${statusCode}|${errorClass}`;
}

export type ApiFailedBudgetDecision =
  | { emit: true; errorClass: string; suppressedCount: number }
  | { emit: false; errorClass: string };

export type ApiSlowBudgetDecision =
  | { emit: true; suppressedCount: number }
  | { emit: false };

export function decideApiRequestFailedEmit(args: {
  endpointGroup: string;
  statusCode: number;
  nowMs?: number;
}): ApiFailedBudgetDecision {
  const errorClass = classifyApiErrorClass(args.statusCode);
  // Mirror $exception hygiene: expired/missing session 401/403 is expected
  // client auth noise, not API friction. Emitting it burns the session budget
  // and inflates Error and Release Quality with prefetch fan-out.
  if (errorClass === "auth") {
    return { emit: false, errorClass };
  }

  const nowMs = args.nowMs ?? Date.now();
  const key = failedKey(args.endpointGroup, args.statusCode, errorClass);
  const bucket = failedBuckets.get(key);

  if (failedEmitted >= API_REQUEST_FAILED_SESSION_CAP) {
    if (bucket) {
      bucket.suppressedSinceEmit += 1;
    } else {
      failedBuckets.set(key, { lastEmittedAtMs: 0, suppressedSinceEmit: 1 });
    }
    return { emit: false, errorClass };
  }

  if (
    bucket &&
    bucket.lastEmittedAtMs > 0 &&
    nowMs - bucket.lastEmittedAtMs < API_TELEMETRY_DEDUPE_WINDOW_MS
  ) {
    bucket.suppressedSinceEmit += 1;
    return { emit: false, errorClass };
  }

  const suppressedCount = bucket?.suppressedSinceEmit ?? 0;
  failedBuckets.set(key, { lastEmittedAtMs: nowMs, suppressedSinceEmit: 0 });
  failedEmitted += 1;
  return { emit: true, errorClass, suppressedCount };
}

export function decideApiSlowResponseEmit(args: {
  endpointGroup: string;
  nowMs?: number;
}): ApiSlowBudgetDecision {
  const nowMs = args.nowMs ?? Date.now();
  const key = args.endpointGroup;
  const bucket = slowBuckets.get(key);

  if (slowEmitted >= API_SLOW_RESPONSE_SESSION_CAP) {
    if (bucket) {
      bucket.suppressedSinceEmit += 1;
    } else {
      slowBuckets.set(key, { lastEmittedAtMs: 0, suppressedSinceEmit: 1 });
    }
    return { emit: false };
  }

  if (
    bucket &&
    bucket.lastEmittedAtMs > 0 &&
    nowMs - bucket.lastEmittedAtMs < API_TELEMETRY_DEDUPE_WINDOW_MS
  ) {
    bucket.suppressedSinceEmit += 1;
    return { emit: false };
  }

  const suppressedCount = bucket?.suppressedSinceEmit ?? 0;
  slowBuckets.set(key, { lastEmittedAtMs: nowMs, suppressedSinceEmit: 0 });
  slowEmitted += 1;
  return { emit: true, suppressedCount };
}

export function resetApiTelemetryBudgetForTests(): void {
  failedEmitted = 0;
  slowEmitted = 0;
  failedBuckets.clear();
  slowBuckets.clear();
}
