import type { UserProfileResponse } from "@mobile/api/profileTypes";
import {
  mobileSessionMatchesIdentity,
  type MobileSession,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";

/** Merge avatar_url from GET /user/profile into the persisted session. */
export async function syncProfileSessionFields(
  profile: UserProfileResponse,
  requestIdentity: MobileSessionIdentity,
): Promise<void> {
  const sessionStore = await getSharedSessionStore();
  if (!sessionStore) {
    return;
  }

  const session = await sessionStore.getSession();
  const updateIfMatching = sessionStore.updateSessionIfAccessTokenMatches;
  if (
    !session ||
    !mobileSessionMatchesIdentity(session, requestIdentity) ||
    !updateIfMatching
  ) {
    return;
  }

  const sessionUserId =
    typeof session._id === "string" ? session._id.trim() : "";
  if (
    (requestIdentity.accountId &&
      requestIdentity.accountId !== profile._id.trim()) ||
    (sessionUserId && sessionUserId !== profile._id.trim())
  ) {
    return;
  }

  const expectedAccessToken =
    typeof session.access_token === "string" ? session.access_token : "";
  if (!expectedAccessToken) {
    return;
  }

  const updates: MobileSession = {};
  let changed = false;

  const avatarUrl =
    typeof profile.avatar_url === "string" ? profile.avatar_url.trim() : "";
  if (avatarUrl && session.avatar_url !== avatarUrl) {
    updates.avatar_url = avatarUrl;
    changed = true;
  }

  const username = profile.username?.trim();
  if (username && session.username !== username) {
    updates.username = username;
    changed = true;
  }

  const wallet =
    typeof profile.wallet === "number" && Number.isFinite(profile.wallet)
      ? String(profile.wallet)
      : typeof profile.wallet === "string" && profile.wallet.trim()
        ? profile.wallet.trim()
        : "";
  if (wallet && session.wallet !== wallet) {
    updates.wallet = wallet;
    changed = true;
  }

  const membershipTier =
    typeof profile.membership_tier === "string"
      ? profile.membership_tier.trim()
      : "";
  if (membershipTier && session.membership_tier !== membershipTier) {
    updates.membership_tier = membershipTier;
    changed = true;
  }

  if (!changed) {
    return;
  }

  await updateIfMatching(expectedAccessToken, updates);
}
