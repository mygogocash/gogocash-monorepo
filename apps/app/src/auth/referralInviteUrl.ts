import { profileInviteUrl, webReferralPage } from "@mobile/design/webDesignParity";

export function buildReferralInviteUrl(frontendUrl: string, userId: string): string {
  const base = frontendUrl.replace(/\/+$/, "");
  return `${base}/?referral_id=${encodeURIComponent(userId.trim())}`;
}

/** Pretty invite link: the user's short referral code instead of a raw id. */
export function buildReferralCodeInviteUrl(frontendUrl: string, code: string): string {
  const base = frontendUrl.replace(/\/+$/, "");
  return `${base}/?ref=${encodeURIComponent(code.trim())}`;
}

export function formatInviteLinkDisplay(url: string, head = 22, tail = 14): string {
  if (url.length <= head + tail + 1) {
    return url;
  }

  return `${url.slice(0, head)}…${url.slice(-tail)}`;
}

export function resolveReferralInviteLink({
  frontendUrl,
  referralCode,
  userId,
  useFixtures,
}: {
  frontendUrl: string;
  /** The user's short referral code, once allocated (from /user/profile). */
  referralCode?: string | null;
  userId?: string | null;
  useFixtures: boolean;
}): { displayLink: string; inviteUrl: string; referralCode: string } {
  if (useFixtures) {
    return {
      displayLink: webReferralPage.earn.displayLink,
      inviteUrl: profileInviteUrl,
      referralCode: (profileInviteUrl.split("/").pop() ?? "").toUpperCase(),
    };
  }

  // Backend mode with no account id yet: there is no real link to share. The
  // demo link credits a fixture user, so it is never handed out here; callers
  // see an empty link (copyToClipboard("") reports failure) instead.
  if (!userId?.trim()) {
    return { displayLink: "", inviteUrl: "", referralCode: "" };
  }

  // Pretty link when the user has a code; legacy id link until then
  // (pre-backfill accounts). Both formats resolve server-side.
  const code = referralCode?.trim() ?? "";
  if (code) {
    const inviteUrl = buildReferralCodeInviteUrl(frontendUrl, code);
    return {
      displayLink: formatInviteLinkDisplay(inviteUrl),
      inviteUrl,
      referralCode: code.toUpperCase(),
    };
  }

  const inviteUrl = buildReferralInviteUrl(frontendUrl, userId);
  return {
    displayLink: formatInviteLinkDisplay(inviteUrl),
    inviteUrl,
    referralCode: userId.trim().toUpperCase(),
  };
}

export function isReferralResourceBlocking(
  status: "disabled" | "empty" | "error" | "loading" | "offline" | "ready",
): boolean {
  return status === "loading" || status === "error" || status === "offline" || status === "disabled";
}
