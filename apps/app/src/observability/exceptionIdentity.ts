/**
 * Stable, low-cardinality naming for client exceptions.
 *
 * Production web ships without public source maps (#1373), so an exception with
 * no explicit `$exception_fingerprint` groups on a minified frame. That puts
 * unrelated causes — offline, 401, parse failure, client-unavailable — in one
 * PostHog issue that can never be resolved and reopens on every release.
 *
 * This module only NAMES failures. It never decides whether to report one.
 */

import { ApiError } from "@mobile/api/client";

export type ClientErrorClass =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "session"
  | "client"
  | "unknown";

/**
 * Server classes keep their status (`server:503`) because a 500 and a 503 are
 * different incidents. Client classes collapse: their status is already implied
 * by the class, and splitting them would multiply issues without adding meaning.
 */
export function classifyClientError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return "unknown";
  }

  const { code, status } = error;

  if (code === "SESSION_CHANGED" || code === "NO_SESSION") return "session";
  if (status === 0) return "network";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "rate_limited";
  if (status >= 500) return `server:${status}`;
  if (status >= 400) return "client";
  return "unknown";
}
