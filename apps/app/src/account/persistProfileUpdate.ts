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

const accountUpdateTails = new Map<string, Promise<void>>();

/**
 * Preserve member intent when the same account starts another save after a
 * session round-trip while its previous request is still in flight. Requests
 * for different accounts remain independent, but a later write for one account
 * cannot arrive at Mongo before its earlier write has settled.
 */
async function serializeAccountUpdate<T>(
  ownerScope: string,
  update: () => Promise<T>,
): Promise<T> {
  const predecessor = accountUpdateTails.get(ownerScope) ?? Promise.resolve();
  const result = predecessor.catch(() => undefined).then(update);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  accountUpdateTails.set(ownerScope, tail);

  try {
    return await result;
  } finally {
    if (accountUpdateTails.get(ownerScope) === tail) {
      accountUpdateTails.delete(ownerScope);
    }
  }
}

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
  const ownerScope = resolveMobileSessionAccountScope(requestIdentity);
  if (!ownerScope) {
    throw new Error("The profile update has no account owner.");
  }

  return serializeAccountUpdate(ownerScope, async () => {
    const client = await getSharedMobileApiClient(apiUrl);
    if (!client) {
      throw new Error("No mobile session store is available.");
    }

    const updated = await client.put<unknown>(
      "/user/profile",
      payload,
      undefined,
      {
        expectedSessionIdentity: requestIdentity,
      },
    );
    if (!isUserProfileResponse(updated)) {
      throw new Error("The profile update returned an invalid response.");
    }

    const responseId = updated._id.trim();
    if (
      !responseId ||
      (ownerScope !== responseId && ownerScope !== `jwt-sub:${responseId}`)
    ) {
      throw new Error("The profile update returned a different account.");
    }

    return updated;
  });
}
