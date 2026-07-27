/**
 * Pure D8 session-replay policy — no SDK, no React, no DOM.
 *
 * Web-only recording is gated by consent + route blocklist + deterministic 10%
 * sampling off the analytics bus session id. Callers drive this with
 * expo-router's `usePathname()` (not `location.pathname`, which lags web nav).
 */

export const SESSION_REPLAY_BLOCKLIST_PREFIXES = [
  "/withdraw",
  "/method",
  "/profile/info",
  "/link-mycashback",
] as const;

/** Deterministic client-side sample rate (10%). */
export const SESSION_REPLAY_SAMPLE_RATE = 0.1;

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split("?")[0] ?? "";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

/**
 * Prefix-matched money/KYC routes where replay must never run.
 * `/methodology` does not match `/method` — requires an exact prefix boundary.
 */
export function isSessionReplayBlockedPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  if (!path) return false;
  return SESSION_REPLAY_BLOCKLIST_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/** FNV-1a 32-bit — stable across JS runtimes, no crypto dependency. */
function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic sample membership for a bus session id.
 * `sampleRate` 0.1 → one of ten FNV buckets (bucket 0).
 */
export function isSessionInReplaySample(
  sessionId: string,
  sampleRate: number = SESSION_REPLAY_SAMPLE_RATE,
): boolean {
  if (sampleRate <= 0) return false;
  if (sampleRate >= 1) return true;
  const buckets = Math.round(1 / sampleRate);
  if (buckets <= 1) return true;
  return fnv1a32(sessionId) % buckets === 0;
}

export type SessionReplayGateInput = {
  sessionReplayConsent: boolean;
  pathname: string;
  sessionId: string;
};

/** Single decision for the React gate: consent ∧ !blocklist ∧ sample. */
export function shouldRecordSessionReplay(
  input: SessionReplayGateInput,
): boolean {
  if (!input.sessionReplayConsent) return false;
  if (!input.pathname) return false;
  if (isSessionReplayBlockedPath(input.pathname)) return false;
  if (!isSessionInReplaySample(input.sessionId)) return false;
  return true;
}
