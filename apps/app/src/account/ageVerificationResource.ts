import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";

/**
 * Persist a completed age verification as the user doc's `birthdate`.
 *
 * No new endpoint or field is needed: `birthdate` is already in the API's
 * SELF_EDITABLE_PROFILE_FIELDS allowlist, so PUT /user/profile stores it today. Throws on any
 * failure (missing session store, network, non-2xx) — the caller MUST surface that to the user
 * instead of silently pretending the verification was saved.
 */
export async function persistVerifiedBirthdate(
  apiUrl: string,
  storedBirthdate: string,
  requestIdentity?: MobileSessionIdentity,
): Promise<void> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  await client.put(
    "/user/profile",
    { birthdate: storedBirthdate },
    undefined,
    requestIdentity
      ? { expectedSessionIdentity: requestIdentity }
      : undefined,
  );
}
