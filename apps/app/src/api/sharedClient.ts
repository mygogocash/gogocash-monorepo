import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import {
  clearMobileAppSession,
  summarizeTeardownCauses,
} from "@mobile/auth/session";
import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";
import { createMobileApiClient } from "./client";
import { readClientBuildHeader } from "./clientBuildHeader";

/**
 * Module-level memo over createMobileApiClient, keyed by baseUrl.
 *
 * Token freshness needs no rebuild and no session subscription: the client
 * re-reads sessionStore.getSession() on every request, so login/logout are
 * picked up automatically. Resolves null when no session store is available
 * on this platform (callers surface that as SESSION_STORE_UNAVAILABLE).
 *
 * Every platform uses the backend JWT persisted in the session store. Firebase
 * ID tokens are limited to explicit login/link exchanges so a lingering
 * provider credential can never override another customer's app session.
 */
type SharedClient = ReturnType<typeof createMobileApiClient>;

let cached: { baseUrl: string; client: SharedClient } | null = null;

/**
 * Whether a 401 should destroy the locally stored session.
 *
 * Only in `backend` mode. A fixtures (or disabled) build signs in with a demo
 * token no backend will ever accept, so any session-bound request that still
 * reaches a real API returns 401 — and acting on it deleted the reviewer's
 * session moments after every page load, bouncing them to /login and making
 * every authenticated screen impossible to review in a browser.
 *
 * The distinction is about MEANING, not convenience. A backend-mode 401 says
 * "this credential is no longer valid", which is exactly what the teardown
 * exists to act on. A fixtures-mode 401 says "the real backend does not know
 * this fixture identity" — which was never in question and implies nothing
 * about the local session.
 *
 * Exported so a test can pin the backend path as unchanged.
 */
export function shouldInvalidateSessionOnUnauthorized(
  accountDataSource: AccountDataSource = getMobileEnv().accountDataSource,
): boolean {
  return accountDataSource === "backend";
}

async function invalidateSharedMobileSession(
  failedToken: string,
): Promise<void> {
  if (!shouldInvalidateSessionOnUnauthorized()) {
    return;
  }
  try {
    await clearMobileAppSession({ expectedAccessToken: failedToken });
  } catch (error) {
    try {
      const { captureHandledException } =
        await import("@mobile/observability/client");
      const causes = summarizeTeardownCauses(error);
      captureHandledException(error, {
        feature: "auth-session",
        step: "unauthorized-teardown",
        ...(causes ? { causes } : {}),
      });
    } catch {
      // Diagnostics must never replace the original teardown failure returned
      // to the API client; that error controls the SESSION_TEARDOWN_FAILED path.
    }
    throw error;
  }
}

export async function getSharedMobileApiClient(
  baseUrl: string,
): Promise<SharedClient | null> {
  if (cached && cached.baseUrl === baseUrl) {
    return cached.client;
  }

  const sessionStore = await getSharedSessionStore();
  if (!sessionStore) {
    return null;
  }

  cached = {
    baseUrl,
    client: createMobileApiClient({
      baseUrl,
      // #3096 — the app build on every request, so tracking taps record it.
      getClientBuildHeader: readClientBuildHeader,
      getConsentId: getOrCreateConsentId,
      invalidateSession: invalidateSharedMobileSession,
      sessionStore,
    }),
  };
  return cached.client;
}

export function resetSharedMobileApiClientForTests(): void {
  cached = null;
}
