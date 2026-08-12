import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import type { ProfileUpdatePayload } from "./profileUpdatePayload";

/**
 * Persist Personal Information edits through `PUT /user/profile`.
 *
 * Mirrors `persistVerifiedBirthdate`: throws on any failure (no session store,
 * network, non-2xx) so the caller must surface it. Until this existed the Save
 * button ran validation and then displayed "Personal information updated
 * successfully!" without contacting the API at all — nothing was ever stored,
 * and the member had no way to tell.
 */
export async function persistProfileUpdate(
  apiUrl: string,
  payload: ProfileUpdatePayload,
  requestIdentity?: MobileSessionIdentity,
): Promise<void> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  await client.put(
    "/user/profile",
    payload,
    undefined,
    requestIdentity ? { expectedSessionIdentity: requestIdentity } : undefined,
  );
}
