// CORS origin allow-list helpers.
//
// The base allow-list lives in apiBaseCorsOrigins below. Deploy environments can
// add extra exact origins via the CORS_EXTRA_ORIGINS env var (comma-separated): e.g. the
// Railway preview hosts (*.up.railway.app) during migration testing and the
// production custom domains — WITHOUT a code change per environment.
//
// This stays a strict EXACT-match allow-list: no wildcards, no suffix/substring
// matching. Empty CORS_EXTRA_ORIGINS reproduces the prior behavior exactly.

import { isProductionDeployment } from 'src/customer-billing/revenuecat-deployment-environment';

/**
 * Browser request headers explicitly accepted by the API preflight.
 *
 * X-Play-Integrity-Token / -Nonce / -Error are deliberately ABSENT: only the
 * native Android app sends them (a browser has no Play Integrity token), and
 * native requests are not subject to CORS. A web build that attached them would
 * fail preflight and break web withdrawals — which is why the app attaches them
 * on Android only. Do not add them here to "fix" such a failure.
 */
export const API_CORS_ALLOWED_HEADERS = [
  'Authorization',
  'Content-Type',
  'Idempotency-Key',
  'X-PostHog-Distinct-Id',
  'X-PostHog-Anonymous-Id',
  'X-App-Locale',
  'X-PDPA-Consent-ID',
  // #3096 — `<platform>/<version>` app build, stored on tracking taps. Listed
  // here before any web build sends it, so preflight never blocks a mint.
  'X-GoGoCash-Client',
] as const;

/** Stable Railway preview browser origins; these must not depend on optional env wiring. */
export const API_PREVIEW_CORS_ORIGINS = [
  'https://preview.gogocash.co',
  'https://admin-preview.gogocash.co',
] as const;

/**
 * Local development origins. Included only outside production; see
 * apiBaseCorsOrigins.
 */
export const API_LOCAL_DEV_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  // Expo web dev server (apps/mobile)
  'http://localhost:8081',
  'http://localhost:19006',
] as const;

/**
 * The API's base CORS allow-list, in its established order. The AI-test
 * environment is retired, so its four origins are absent in every environment.
 * The localhost origins are included only outside production, so a production
 * credentialed allow-list never trusts them.
 */
export function apiBaseCorsOrigins(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return [
    // Dev (nested env)
    // Staging (nested env)
    'https://app.staging.gogocash.co',
    'https://admin.staging.gogocash.co',
    // Staging (legacy hyphenated hostnames: keep until fully migrated)
    'https://app-staging.gogocash.co',
    'https://admin-staging.gogocash.co',
    'https://staging.gogocash.co',
    'https://gogocash-staging-637d5.web.app',
    'https://gogocash-web--gogocash-app-staging.us-central1.hosted.app',
    // Railway preview custom domains
    ...API_PREVIEW_CORS_ORIGINS,
    // Local dev (non-production only)
    ...(isProductionDeployment(env) ? [] : API_LOCAL_DEV_CORS_ORIGINS),
    // Production
    'https://app.gogocash.co',
    'https://admin.gogocash.co',
    // Path B readiness: Expo on apex (+ www before edge 301); safe no-op for Path A
    'https://gogocash.co',
    'https://www.gogocash.co',
  ];
}

/** Parse a comma-separated origins env value into trimmed, non-empty exact origins. */
export function parseExtraOrigins(raw: string | undefined | null): string[] {
  return (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/** Build the exact-match allow-set from a base list plus extra origins from env. */
export function buildCorsAllowSet(
  base: readonly string[],
  extraEnv: string | undefined | null,
): Set<string> {
  return new Set<string>([...base, ...parseExtraOrigins(extraEnv)]);
}

/**
 * Exact-match origin check for the CORS `origin` callback.
 * A missing origin (server-to-server requests, curl, same-origin) is allowed,
 * matching the prior behavior; any present origin must match exactly.
 */
export function isCorsOriginAllowed(
  allowSet: ReadonlySet<string>,
  origin: string | undefined,
): boolean {
  if (!origin) return true;
  return allowSet.has(origin);
}
