import { readAnalyticsConsentGrantedSync } from "@mobile/pdpa/cookieConsentStorage";

/**
 * Propagates the device's PostHog distinct id to our own API so server-emitted
 * events can land on the same person as the device's client-side events.
 *
 * Why this exists as a standalone registry rather than a direct SDK call from
 * `api/client.ts`: the API client is on every request path including the money
 * path, and must not take an import edge on the PostHog SDK (init order, bundle
 * weight, and the PH-4.2 money-path isolation posture). The PostHog client
 * pushes a provider in when it initializes and clears it on teardown; the API
 * client only ever reads this module.
 *
 * `apps/api/src/analytics/analytics-context.ts` already reads both headers and
 * `common/cors-origins.ts` already allows them — before this, nothing populated
 * them, so a pre-login server event (signup_started, login_failed,
 * consent_banner_shown) created a *separate* person from the device's own
 * anonymous events, and no later identify() could stitch the two halves.
 *
 * Both headers carry the same value on purpose. PostHog's distinct id IS the
 * anonymous id until identify() runs, and once it has run the server prefers
 * `userId` anyway (see `getAnalyticsDistinctId`), so sending both keeps the
 * server's existing precedence chain working without it having to guess which
 * phase the client is in.
 */

export type AnalyticsDistinctIdProvider = () => string | undefined;

let provider: AnalyticsDistinctIdProvider | null = null;

/**
 * Registered by `createPostHogClient.{web,native}.ts` on init. Pass `null` on
 * teardown — a stale provider pointing at a shut-down client would either throw
 * per request or, worse, keep emitting the previous account's id after logout.
 */
export function setAnalyticsDistinctIdProvider(
  next: AnalyticsDistinctIdProvider | null,
): void {
  provider = next;
}

/** Test-only — prevents provider state leaking between isolated suites. */
export function _resetAnalyticsIdentityProviderForTesting(): void {
  provider = null;
}

/**
 * Headers to merge into an API request, or `{}` when the identifier must not
 * leave the device. Fails closed on every branch: no provider, no consent, no
 * id, or a throwing provider all yield no headers, because a request that
 * succeeds without analytics stitching is strictly better than one that fails
 * or that leaks an identifier for someone who opted out.
 */
export function analyticsIdentityHeaders(): Record<string, string> {
  if (!provider) return {};

  // Mirrors the client-side capture gate in analytics/bus.ts: no
  // product_analytics consent means no analytics identifier goes anywhere,
  // including to our own backend.
  if (!readAnalyticsConsentGrantedSync()) return {};

  let distinctId: string | undefined;
  try {
    distinctId = provider();
  } catch {
    return {};
  }

  if (typeof distinctId !== "string" || distinctId.length === 0) return {};

  return {
    "X-PostHog-Distinct-Id": distinctId,
    "X-PostHog-Anonymous-Id": distinctId,
  };
}
