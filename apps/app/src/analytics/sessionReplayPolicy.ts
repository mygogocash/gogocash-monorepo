/**
 * Pure PH-4.1 session-replay policy — no SDK, no React, no DOM.
 *
 * Web-only recording is gated by dual consent (product_analytics AND
 * session_replay) + a deny-by-default route allowlist + deterministic
 * sampling off the analytics bus session id. Any route not explicitly
 * reviewed and allowlisted is blocked — this is the opposite of a blocklist:
 * new screens ship privacy-safe by default and must be opted in.
 *
 * Sample rate defaults to 0 (Phase 0 pause) and can only be raised via
 * `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE`, clamped to [0, 0.1] — see
 * docs/posthog-phase4-replay.md for the enablement checklist. A privacy
 * failure at runtime can call `forceReplaySamplingOff()` to kill recording
 * for the remainder of the process regardless of configured rate.
 *
 * Callers drive this with expo-router's `usePathname()` (not
 * `location.pathname`, which lags web nav).
 */

/**
 * Reviewed, privacy-safe route groups: public discovery/shopping/legal
 * surfaces with no PII, financial data, or identity-verification flows.
 * Everything else (auth, account/profile, wallet, billing, checkout,
 * missing-order, withdrawal, KYC, phone/age verification, support) is
 * blocked by omission.
 */
export const SESSION_REPLAY_ALLOWLIST_PREFIXES = [
  "/",
  "/discover",
  "/brand",
  "/category",
  "/shops",
  "/shop",
  "/quest",
  "/golink",
  "/privacy-notice",
  "/term-of-use",
  "/terms-of-service",
  "/language",
  "/gototrack",
] as const;

const MIN_SAMPLE_RATE = 0;
const MAX_REVIEWED_SAMPLE_RATE = 0.1;

function clampSampleRate(rawValue: string | undefined): number {
  const parsed = Number(rawValue ?? "0");
  if (!Number.isFinite(parsed)) return MIN_SAMPLE_RATE;
  return Math.min(MAX_REVIEWED_SAMPLE_RATE, Math.max(MIN_SAMPLE_RATE, parsed));
}

/**
 * Deterministic client-side sample rate. Defaults to 0 (Phase 0 pause);
 * raise only via `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE`, clamped to
 * [0, 0.1] so a bad env value can never exceed the reviewed ceiling.
 */
export const SESSION_REPLAY_SAMPLE_RATE = clampSampleRate(
  process.env.EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE,
);

let replaySamplingForcedOff = false;

/**
 * Privacy-failure kill switch: forces the effective sample rate to 0 for
 * the remainder of the process, regardless of configured rate. Callers
 * (e.g. a masking/config assertion failing at runtime) should invoke this
 * before any further `shouldRecordSessionReplay` checks.
 */
export function forceReplaySamplingOff(): void {
  replaySamplingForcedOff = true;
}

/** Effective sample rate after the kill switch is applied. Test-only reset below. */
export function getEffectiveSessionReplaySampleRate(): number {
  return replaySamplingForcedOff ? 0 : SESSION_REPLAY_SAMPLE_RATE;
}

/** @internal test-only — resets the kill switch between test cases. */
export function _resetReplaySamplingForcedOffForTesting(): void {
  replaySamplingForcedOff = false;
}

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split("?")[0] ?? "";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

function matchesPrefix(path: string, prefix: string): boolean {
  if (prefix === "/") return path === "/";
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Deny-by-default allowlist check. Only reviewed, privacy-safe route
 * groups return true; unknown/new routes are blocked until explicitly
 * added to `SESSION_REPLAY_ALLOWLIST_PREFIXES`.
 */
export function isSessionReplayAllowedPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  if (!path) return false;
  return SESSION_REPLAY_ALLOWLIST_PREFIXES.some((prefix) => matchesPrefix(path, prefix));
}

/** Inverse of the allowlist — kept for call-site readability. */
export function isSessionReplayBlockedPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  if (!path) return false;
  return !isSessionReplayAllowedPath(path);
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
 * Defaults to the kill-switch-aware effective rate, not the raw constant.
 */
export function isSessionInReplaySample(
  sessionId: string,
  sampleRate: number = getEffectiveSessionReplaySampleRate(),
): boolean {
  if (sampleRate <= 0) return false;
  if (sampleRate >= 1) return true;
  const buckets = Math.round(1 / sampleRate);
  if (buckets <= 1) return true;
  return fnv1a32(sessionId) % buckets === 0;
}

export type SessionReplayGateInput = {
  /** PDPA product_analytics purpose — required alongside session_replay. */
  productAnalyticsConsent: boolean;
  sessionReplayConsent: boolean;
  pathname: string;
  sessionId: string;
};

/**
 * Single decision for the React gate:
 * product_analytics consent ∧ session_replay consent ∧ allowlisted route ∧ sample.
 */
export function shouldRecordSessionReplay(input: SessionReplayGateInput): boolean {
  if (!input.productAnalyticsConsent) return false;
  if (!input.sessionReplayConsent) return false;
  if (!input.pathname) return false;
  if (!isSessionReplayAllowedPath(input.pathname)) return false;
  if (!isSessionInReplaySample(input.sessionId)) return false;
  return true;
}
