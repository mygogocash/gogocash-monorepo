import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  clearMobileAppSession,
  summarizeTeardownCauses,
} from "@mobile/auth/session";
import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";
import { createMobileApiClient } from "./client";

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

async function invalidateSharedMobileSession(
  failedToken: string,
): Promise<void> {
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
