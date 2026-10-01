/**
 * Stable, low-cardinality naming for client exceptions.
 *
 * Production web ships without public source maps (#1373), so an exception with
 * no explicit `$exception_fingerprint` groups on a minified frame. That puts
 * unrelated causes — offline, 401, parse failure, client-unavailable — in one
 * PostHog issue that can never be resolved and reopens on every release.
 *
 * Naming stays here. Expected-outcome filtering for Error Tracking lives in
 * `isExpectedClientException` so poll/loader call sites share one rule.
 */

import { ApiError } from "@mobile/api/client";
import { isMaintenanceError } from "@mobile/api/maintenanceError";

export type ClientErrorClass =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "session"
  | "keychain_unavailable"
  | "maintenance"
  | "client"
  | "unknown";

/**
 * iOS rejects a keychain read with `errSecInteractionNotAllowed`, which
 * `expo-secure-store` surfaces as `KeyChainException: User interaction is not
 * allowed`, when the device is locked or a `requireAuthentication` prompt
 * cannot appear. Any session read on a locked device hits this, so the poll in
 * `LegalReacceptanceGate` reproduces it on every tick.
 *
 * The rejection is not an `ApiError`, so it matched no class and fell to
 * `unknown`. Match the exact native message — not the broader
 * `KeyChainException` name — so a real keychain defect stays independently
 * tracked.
 */
function isKeychainUnavailableError(error: unknown): boolean {
  if (error === null || typeof error !== "object") {
    return false;
  }
  const message = (error as { message?: unknown }).message;
  return (
    typeof message === "string" &&
    message.toLowerCase().includes("user interaction is not allowed")
  );
}

/**
 * Server classes keep their status (`server:503`) because a 500 and a 503 are
 * different incidents. Client classes collapse: their status is already implied
 * by the class, and splitting them would multiply issues without adding meaning.
 *
 * #3041 — a maintenance refusal is checked before the status ladder. It is a
 * planned window, not a 503 or 504 incident, whichever 5xx carried it.
 */
export function classifyClientError(error: unknown): string {
  if (isKeychainUnavailableError(error)) {
    return "keychain_unavailable";
  }
  if (!(error instanceof ApiError)) {
    return "unknown";
  }

  const { code, status } = error;

  if (code === "SESSION_CHANGED" || code === "NO_SESSION") return "session";
  if (isMaintenanceError(error)) return "maintenance";
  if (status === 0) return "network";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "rate_limited";
  if (status >= 500) return `server:${status}`;
  if (status >= 400) return "client";
  return "unknown";
}

/**
 * Handled transport / session outcomes that must stay OUT of PostHog Error
 * Tracking on automatic poll and list-loader paths (#1783 extended).
 *
 * Offline (status 0), expired session (401 / NO_SESSION / SESSION_CHANGED),
 * client timeouts, a keychain read blocked on a locked device and, #3041, a
 * maintenance refusal (the request itself, or the session refresh behind it)
 * are already handled: the gate degrades and the API still enforces current
 * Terms.
 * Reporting them as `$exception` auto-files unresolved issues titled
 * "Network request failed" / "Missing token" / "User interaction is not
 * allowed" with no stack to fix.
 *
 * Keep 403/429/5xx/parse on the exception path — those name server or client
 * defects that stay independently fingerprintable.
 */
export function isExpectedClientException(error: unknown): boolean {
  const failureClass = classifyClientError(error);
  return (
    failureClass === "network" ||
    failureClass === "unauthorized" ||
    failureClass === "session" ||
    failureClass === "timeout" ||
    failureClass === "keychain_unavailable" ||
    failureClass === "maintenance"
  );
}
