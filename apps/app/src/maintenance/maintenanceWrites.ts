import { captureHandledException } from "@mobile/observability/client";

/**
 * #6406 Part 2: the signal that the server has paused writes for maintenance.
 *
 * While the write freeze is on, the API answers every write (and a short list
 * of GET routes that write) with HTTP 503 and the JSON body
 * `{ statusCode: 503, code: "MAINTENANCE_WRITES_PAUSED", message }`, plus a
 * `Retry-After` header. The API client turns that one answer, and nothing
 * else, into a `paused` event on this channel. The notice listens.
 *
 * There is no build-time flag and no client-side switch. Only a server that
 * sends the code can make the notice appear.
 *
 * The code is written once in the API (`apps/api/src/common/maintenance-gate.ts`)
 * and once here. It is not in `packages/contracts`. A test reads the API file
 * and fails if the two differ.
 */
export const MAINTENANCE_WRITES_PAUSED_CODE = "MAINTENANCE_WRITES_PAUSED";

/** The API's own default, used when the header is missing or unreadable. */
export const MAINTENANCE_DEFAULT_RETRY_AFTER_SECONDS = 60;
const MAINTENANCE_MAX_RETRY_AFTER_SECONDS = 3600;

export type MaintenanceWritesEvent =
  | { kind: "paused"; retryAfterSeconds: number }
  | { kind: "resumed"; retryAfterSeconds: number };

export type MaintenanceWritesListener = (event: MaintenanceWritesEvent) => void;

const listeners = new Set<MaintenanceWritesListener>();

/** Subscribe to pause and resume events. Returns an idempotent unsubscribe. */
export function subscribeMaintenanceWrites(
  listener: MaintenanceWritesListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(event: MaintenanceWritesEvent): void {
  // A copy, so a listener that unsubscribes cannot skip its neighbour. A throw
  // is contained (the request that raised the event must not fail because a
  // listener did) but still reaches diagnostics.
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (error) {
      captureHandledException(error, {
        feature: "maintenance-notice",
        step: "notify-listener",
      });
    }
  }
}

function clampSeconds(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 1) {
    return MAINTENANCE_DEFAULT_RETRY_AFTER_SECONDS;
  }
  return Math.min(Math.ceil(seconds), MAINTENANCE_MAX_RETRY_AFTER_SECONDS);
}

/** The server refused a write because writes are paused. */
export function signalMaintenanceWritesPaused(
  retryAfterSeconds?: number,
): void {
  emit({ kind: "paused", retryAfterSeconds: clampSeconds(retryAfterSeconds) });
}

/** A write succeeded, so writes are open again. */
export function signalMaintenanceWritesResumed(): void {
  emit({
    kind: "resumed",
    retryAfterSeconds: MAINTENANCE_DEFAULT_RETRY_AFTER_SECONDS,
  });
}

/**
 * `Retry-After` in whole seconds. Only a plain run of digits counts: the date
 * form, a sign, a fraction or text all fall back to the default, because the
 * API only ever sends seconds.
 */
export function parseRetryAfterSeconds(
  header: string | null | undefined,
): number {
  if (typeof header !== "string")
    return MAINTENANCE_DEFAULT_RETRY_AFTER_SECONDS;
  const trimmed = header.trim();
  if (!/^\d{1,7}$/.test(trimmed))
    return MAINTENANCE_DEFAULT_RETRY_AFTER_SECONDS;
  return clampSeconds(Number(trimmed));
}

/**
 * True only for HTTP 503 whose parsed JSON body is an object with `code`
 * exactly the maintenance code. A missing body, text, an HTML page, an array,
 * another code, a nested code or a code on another status all answer false.
 * Nothing else in the body is read, so a large body costs nothing here.
 */
export function isMaintenanceWritesPausedResponse(
  status: number,
  body: unknown,
): boolean {
  if (status !== 503) return false;
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return false;
  }
  return (
    (body as Record<string, unknown>).code === MAINTENANCE_WRITES_PAUSED_CODE
  );
}

/**
 * Called by every transport of the API client on a failed response. Signals
 * `paused` when the answer is the maintenance 503 and returns whether it did.
 * It never throws and never changes what the caller does next.
 */
export function reportMaintenancePauseIfAny(input: {
  status: number;
  body: unknown;
  retryAfter?: string | null;
}): boolean {
  if (!isMaintenanceWritesPausedResponse(input.status, input.body)) {
    return false;
  }
  signalMaintenanceWritesPaused(parseRetryAfterSeconds(input.retryAfter));
  return true;
}

/** Reads `Retry-After` from a fetch Response without trusting the mock or polyfill. */
export function readRetryAfterFromResponse(response: unknown): string | null {
  try {
    const headers = (response as { headers?: { get?: (n: string) => unknown } })
      .headers;
    const value = headers?.get?.("Retry-After");
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/**
 * For the direct `fetch` calls to our API that do not go through the API
 * client (sign-in, token handoff, a few account writes). Call it with the
 * response as soon as it arrives. It does nothing unless the status is exactly
 * 503, so every other answer costs one comparison.
 *
 * It reads a clone of the response in the background. The caller's body stays
 * unread and untouched, nothing here is awaited, and nothing can throw, so the
 * caller's result, error and timing do not change. A response whose body was
 * already read, a mock without `clone`, a body that is not JSON and a clone
 * that fails all end quietly with no signal.
 */
export function reportMaintenancePauseFromResponse(response: unknown): void {
  try {
    if ((response as { status?: unknown } | null)?.status !== 503) return;
    const source = response as Response;
    if (source.bodyUsed === true || typeof source.clone !== "function") return;
    const retryAfter = readRetryAfterFromResponse(source);
    const copy = source.clone();
    void copy
      .text()
      .then((text) => {
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return;
        }
        reportMaintenancePauseIfAny({ status: 503, body, retryAfter });
      })
      .catch(() => undefined);
  } catch {
    // A response that cannot be cloned is not worth a failure here.
  }
}
