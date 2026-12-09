import { trimTrailingChar } from "@/lib/securityPrimitives";

/**
 * Direct-to-API transport mode (Phase 0 of the Expo migration).
 *
 * Today the browser calls the same-origin BFF at `/api/backend/*`, which
 * attaches the Nest JWT server-side. Expo has no server runtime, so that path
 * cannot survive the migration. Direct mode instead calls the API origin and
 * attaches a short-lived access token held in memory by `lib/adminSession`.
 *
 * The prototype remains documented here, but it is intentionally unavailable:
 * `/admin/login` returns a legacy 7/30-day bearer and does not create the
 * NextAuth session enforced by proxy/AuthGuard. An environment flag must not
 * activate that internally inconsistent credential path.
 *
 * `NEXT_PUBLIC_*` is correct here: this is a boolean routing switch, not a
 * secret. No credential is ever placed in a public variable.
 */

/**
 * Read as a loose record rather than a one-property shape: `process.env` is an
 * index-signature type, and a single-optional-property interface has no
 * structural overlap with it under TS7 (TS2559).
 */
export type AdminDirectApiEnv = Record<string, string | undefined>;

/**
 * Fail closed until a dedicated short-token web exchange and route integration
 * exist. Keep the argument so callers/tests cannot accidentally bypass this by
 * supplying a hand-built environment object.
 */
export function isAdminDirectApiEnabled(
  _env: AdminDirectApiEnv = process.env,
): boolean {
  return false;
}

/**
 * Base URL for admin API calls.
 *
 * The dormant direct prototype would need the absolute API origin in a browser.
 * Until its auth contract is complete, browser calls always resolve to the BFF;
 * server-side calls continue to use the absolute API URL.
 */
export function resolveAdminTransportBaseURL(options: {
  realApiUrl: string | undefined;
  isBrowser: boolean;
  directApi: boolean;
  bffBaseUrl: string;
  mockBaseUrl: string;
}): string {
  const realApi = options.realApiUrl
    ? trimTrailingChar(options.realApiUrl.trim(), "/")
    : "";
  if (!realApi) return options.isBrowser ? options.mockBaseUrl : "";
  if (!options.isBrowser) return realApi;
  // Browser direct mode is not a supported transport yet. Even a caller that
  // passes `directApi: true` stays on the authenticated same-origin BFF.
  return options.bffBaseUrl;
}
