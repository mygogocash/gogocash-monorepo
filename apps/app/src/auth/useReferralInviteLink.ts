import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveReferralInviteLink } from "@mobile/auth/referralInviteUrl";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

/**
 * The signed-in member's own invite link — the one attribution credits.
 *
 * The short referral code rides on the profile document once allocated
 * (backfill / registration). Until then the link falls back to the legacy id
 * form; both resolve server-side, so sharing never breaks either way. Only
 * fixtures mode gets the demo link. Every surface that copies or shares an
 * invite link reads it here, so /referral and the profile hub cannot disagree.
 */
export function useReferralInviteLink() {
  const session = useMobileSessionSnapshot();
  const mobileEnv = getMobileEnv();
  const profileResource = useCustomerAccountResource({
    fixtureData: null,
    resourceId: "profile",
  });
  const profile =
    profileResource.status === "ready" &&
    typeof profileResource.data === "object" &&
    profileResource.data !== null
      ? (profileResource.data as { _id?: unknown; referral_code?: unknown })
      : null;
  const profileReferralCode =
    typeof profile?.referral_code === "string" ? profile.referral_code : "";
  // A session that carries only the access token still has a real account:
  // the profile's own id keeps the member on their real link rather than none.
  const sessionUserId =
    typeof session?._id === "string" && session._id.trim() ? session._id : null;
  const profileUserId = typeof profile?._id === "string" ? profile._id : null;
  const userId = sessionUserId ?? profileUserId;
  const useFixtures = mobileEnv.accountDataSource === "fixtures";
  // Backend mode with no account id yet: there is no real link to share.
  // gogocash-v2 makes resolveReferralInviteLink answer an empty link here;
  // production's still answers the demo link, so the design-mix pages that
  // read this hook guard it themselves and never hand out the mock link.
  if (!useFixtures && !userId?.trim()) {
    return { displayLink: "", inviteUrl: "", referralCode: "" };
  }
  return resolveReferralInviteLink({
    frontendUrl: mobileEnv.frontendUrl,
    referralCode: profileReferralCode,
    userId,
    useFixtures,
  });
}
