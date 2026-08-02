import { resolveStoredAgeVerification } from "@mobile/account/ageVerification";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { isUserProfileResponse } from "@mobile/api/profileTypes";

export type StoredAgeVerificationState = {
  /** True while the profile read is still in flight — the screen should not prompt yet. */
  readonly isLoading: boolean;
  /** The verified birth date (DD-MM-YYYY) when the stored value clears the gate, else null. */
  readonly verifiedBirthdate: string | null;
};

/**
 * Read the persisted age verification off GET /user/profile.
 *
 * FAIL SAFE by construction: every non-"ready" resource status (error, empty, offline, disabled,
 * fixtures) leaves `data` without a usable profile doc, so `verifiedBirthdate` stays null and the
 * screen asks again. A failed profile read must never be read as "already verified".
 */
export function useStoredAgeVerification(): StoredAgeVerificationState {
  const resource = useCustomerAccountResource({
    // No fixture birthdate: a fixtures/demo build has no persisted verification to honour.
    fixtureData: {},
    resourceId: "profile",
  });

  const storedBirthdate = isUserProfileResponse(resource.data)
    ? resource.data.birthdate
    : undefined;
  const stored = resolveStoredAgeVerification(storedBirthdate);

  return {
    isLoading: resource.status === "loading" || resource.status === "offline",
    verifiedBirthdate: stored.status === "verified" ? stored.birthdate : null,
  };
}
