import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import {
  isUserProfileResponse,
  type UserProfileResponse,
} from "@mobile/api/profileTypes";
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
  requestIdentity: MobileSessionIdentity,
): Promise<UserProfileResponse> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  const updated = await client.put<unknown>("/user/profile", payload, undefined, {
    expectedSessionIdentity: requestIdentity,
  });
  if (!isUserProfileResponse(updated)) {
    throw new Error("The profile update returned an invalid response.");
  }

  const ownerScope = resolveMobileSessionAccountScope(requestIdentity);
  const responseId = updated._id.trim();
  if (
    !ownerScope ||
    !responseId ||
    (ownerScope !== responseId && ownerScope !== `jwt-sub:${responseId}`)
  ) {
    throw new Error("The profile update returned a different account.");
  }

  return updated;
}
